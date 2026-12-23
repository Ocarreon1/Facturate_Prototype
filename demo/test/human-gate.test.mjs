// Pruebas de la PUERTA HUMANA unificada (human_gate): login, bot_check y manual_field.
// Sin red: sesiones/Anthropic falsos. Verifica que human_gate es un op válido como pausa parcial,
// que el ejecutor PAUSA en needs_human (gateType/message/value) sin dar el clic final, que
// runRecipeReal adjunta liveUrl de la MISMA sesión, que resumeHuman reanuda esa sesión, y que
// el descubrimiento convierte login/bot_check/manual_field en un step human_gate (no wall).
import test from "node:test";
import assert from "node:assert/strict";
import { validateRecipe, recipeCompleteness, isHumanGateStep, gateTypeOf, isCaptchaStep, HUMAN_GATE_TYPES, defaultGateMessage } from "../core/engine.mjs";
import { compileSteps, runPhaseInSession, runRecipeReal } from "../core/executor-real.mjs";
import { Orchestrator } from "../core/orchestrator.mjs";
import { discoverAndProposeRecipe, normalizeHumanGateAction, detectHumanGate } from "../core/real-adapters.mjs";

// ── receta parcial con una puerta humana ─────────────────────────────────────
const partialGate = (gate = {}) => ({
  id: "g.test", version: 1, status: "draft", name: "G",
  match: { hosts: ["g.test"], brands: [], issuerRfcs: [] },
  entryUrl: "https://g.test/x", allowedHosts: ["g.test"],
  fields: [{ key: "rfc", portalLabel: "RFC", sources: [{ from: "profile", field: "rfc" }], required: true }],
  steps: [{ op: "goto", url: "https://g.test/x" }, gate],
  signals: [], gates: {},
  evidence: { cleanRehearsals: 0, mismatches: 0, approvals: [] },
});

test("engine: human_gate es op válido (login/bot_check/manual_field) y pausa parcial solo como draft", () => {
  for (const [type, extra] of [["login", {}], ["bot_check", {}], ["manual_field", { value: "XAXX010101000" }]]) {
    const r = partialGate({ op: "human_gate", type, message: "Haz esto en la sesión en vivo", ...extra });
    assert.equal(validateRecipe(r).ok, true, type + ": " + validateRecipe(r).errors.join("; "));
    assert.equal(recipeCompleteness(r).partial, true);
    assert.equal(isHumanGateStep(r.steps[1]), true);
    assert.equal(gateTypeOf(r.steps[1]), type);
    assert.equal(validateRecipe({ ...r, status: "trusted" }).ok, false, type + ": parcial nunca trusted");
  }
});

test("engine: human_gate sin type/message se rechaza; manual_field sin value es valido", () => {
  assert.equal(validateRecipe(partialGate({ op: "human_gate" })).ok, false);
  assert.equal(validateRecipe(partialGate({ op: "human_gate", type: "login" })).ok, false);
  assert.equal(validateRecipe(partialGate({ op: "human_gate", type: "manual_field", message: "x" })).ok, true);
  assert.equal(validateRecipe(partialGate({ op: "human_gate", type: "nope", message: "x" })).ok, false);
});

test("engine: human_captcha/captcha siguen siendo alias de type=captcha", () => {
  assert.deepEqual(HUMAN_GATE_TYPES, ["captcha", "login", "bot_check", "manual_field"]);
  const c = partialGate({ op: "human_captcha" });
  assert.equal(validateRecipe(c).ok, true);
  assert.equal(gateTypeOf(c.steps[1]), "captcha");
  assert.equal(isCaptchaStep(c.steps[1]), true);
  assert.equal(isCaptchaStep({ op: "human_gate", type: "login" }), false);
  assert.equal(isCaptchaStep({ op: "human_gate", type: "captcha" }), true);
  assert.equal(defaultGateMessage("login").length > 0, true);
});

// ── compilación ──────────────────────────────────────────────────────────────
test("compileSteps: human_gate compila con type/message/value; manual_field interpola el valor", () => {
  const recipe = partialGate({ op: "human_gate", type: "manual_field", message: "Escribe el RFC", value: "{{rfc}}" });
  const steps = compileSteps(recipe, { rfc: "XAXX010101000", profile: {} });
  const g = steps.find(s => s.op === "human_gate");
  assert.ok(g);
  assert.equal(g.type, "manual_field");
  assert.equal(g.message, "Escribe el RFC");
  assert.equal(g.value, "XAXX010101000");
});

test("compileSteps: un human_captcha sigue compilando como human_captcha (sin regresión)", () => {
  const steps = compileSteps(partialGate({ op: "human_captcha" }), { profile: {} });
  assert.ok(steps.some(s => s.op === "human_captcha"));
});

// ── ejecutor: pausa needs_human ──────────────────────────────────────────────
function fakeSession(initialText = "Facturación electrónica") {
  const state = { url: "https://g.test/x", text: initialText, fields: {}, clicks: 0, navigations: [] };
  return {
    state, _lastUrl: state.url,
    async evaluate(expr) {
      if (expr.includes("found: true")) return { found: true, type: "text", tag: "input" };
      if (expr.includes("document.body?document.body.innerText")) return state.text;
      if (expr.includes("location.href")) return state.url;
      if (expr.includes("document.readyState")) return "complete";
      if (expr.includes('return e.tagName+":"+(e.type||"")')) return "INPUT:text";
      if (expr.includes("e.click(); return true")) { state.clicks++; return true; }
      return true;
    },
    async navigate(url) { state.url = url; state.navigations.push(url); this._lastUrl = url; },
    async typeValue(selector, value) { state.fields[selector] = String(value); return String(value); },
  };
}

const gateRecipe = (gate) => ({
  id: "g.test", version: 1, status: "draft", name: "G",
  match: { hosts: ["g.test"], brands: [], issuerRfcs: [] },
  entryUrl: "https://g.test/x", allowedHosts: ["g.test"],
  fields: [{ key: "rfc", portalLabel: "RFC", sources: [{ from: "profile", field: "rfc" }], required: true }],
  steps: [
    { op: "fill", selector: "#rfc", value: "{{rfc}}" },
    gate,
    { op: "final", selector: "#emitir" },
    { op: "result", timeoutMs: 5 },
  ],
  signals: [{ id: "s0", kind: "success", match: "factura generada" }],
  gates: {}, evidence: {},
});

test("executor: human_gate (login/bot_check/manual_field) pausa en needs_human sin dar el clic final", async () => {
  const cases = [
    { type: "login", message: "Inicia sesión con tu cuenta", value: null },
    { type: "bot_check", message: "Pasa la verificación de Cloudflare", value: null },
    { type: "manual_field", message: "Escribe el código de seguridad", value: "A1B2C3" },
  ];
  for (const c of cases) {
    const session = fakeSession();
    const gate = { op: "human_gate", type: c.type, message: c.message };
    if (c.value != null) gate.value = c.value;
    const out = await runPhaseInSession({ session, recipe: gateRecipe(gate), values: { rfc: "X", profile: {} }, mode: "rehearse" });
    assert.equal(out.status, "needs_human", c.type);
    assert.equal(out.gateType, c.type);
    assert.equal(out.gateMessage, c.message);
    assert.equal(out.finalAttempted, false);
    assert.equal(out.stepIndex, 1);
    if (c.type === "manual_field") assert.equal(out.gateValue, c.value);
    assert.equal(session.state.fields["#rfc"], "X");
  }
});

test("executor: reanudar en el índice siguiente continúa sin recargar (misma sesión)", async () => {
  const recipe = gateRecipe({ op: "human_gate", type: "login", message: "Inicia sesión" });
  const session = fakeSession();
  const a = await runPhaseInSession({ session, recipe, values: { rfc: "X", profile: {} }, mode: "rehearse" });
  assert.equal(a.status, "needs_human");
  const navs = session.state.navigations.length;
  const b = await runPhaseInSession({ session, recipe, values: { rfc: "X", profile: {} }, mode: "rehearse", startIndex: a.stepIndex + 1 });
  assert.equal(session.state.navigations.length, navs, "no recarga la página");
  assert.equal(b.status, "ready");
  assert.equal(b.finalAttempted, false, "en ensayo no se da el clic final");
});

test("runRecipeReal: needs_human lleva liveUrl de la MISMA sesión", async () => {
  const session = {
    id: null,
    async start() { this.id = "s1"; return "s1"; },
    async attach() { this.sessionId = "s1"; },
    async liveURL() { return { liveUrl: "https://live.browserless.io/x", expiresAt: "2026-12-18T00:00:00.000Z" }; },
    _lastUrl: "https://g.test/x",
    async navigate(url) { this._lastUrl = url; },
    async evaluate(expr) {
      if (expr.includes("found: true")) return { found: true, type: "text", tag: "input" };
      if (expr.includes('return e.tagName+":"+(e.type||"")')) return "INPUT:text";
      if (expr.includes("location.href")) return this._lastUrl;
      if (expr.includes("document.body?document.body.innerText")) return "hola";
      if (expr.includes("document.readyState")) return "complete";
      return true;
    },
    async typeValue(sel, v) { return String(v); },
  };
  const { outcome } = await runRecipeReal({ recipe: gateRecipe({ op: "human_gate", type: "login", message: "Inicia sesión" }), values: { rfc: "X", profile: {} }, mode: "rehearse", session, ticket: { purchaseDate: "2026-12-01" } });
  assert.equal(outcome.status, "needs_human");
  assert.equal(outcome.gateType, "login");
  assert.equal(outcome.liveUrl, "https://live.browserless.io/x");
});


// ── orquestador: resumeHuman reanuda la MISMA sesión ─────────────────────────
const orchRecipe = () => ({
  id: "g.test", version: 1, status: "draft", name: "G",
  match: { hosts: ["g.test"], brands: [], issuerRfcs: [] },
  entryUrl: "https://g.test/x", allowedHosts: ["g.test"],
  fields: [{ key: "rfc", portalLabel: "RFC", sources: [{ from: "profile", field: "rfc" }], required: true }],
  steps: [
    { op: "fill", selector: "#rfc", value: "{{rfc}}" },
    { op: "human_gate", type: "login", message: "Inicia sesión" },
    { op: "final", selector: "#emitir" },
    { op: "result", timeoutMs: 5 },
  ],
  signals: [{ id: "s0", kind: "success", match: "factura generada" }],
  gates: {}, evidence: { cleanRehearsals: 0, mismatches: 0, approvals: [], lastVerifiedAt: null, successCount: 0, failureCount: 0 },
});

test("orchestrator: resumeHuman reanuda la MISMA sesión en el paso siguiente (cualquier puerta)", async () => {
  const o = new Orchestrator({ env: { BROWSERLESS_TOKEN: "x" } });
  o.store.put(orchRecipe());
  const job = {
    id: "j1", state: "needs_human", mode: "rehearse",
    ticket: { merchant: "X", purchaseDate: "2026-12-01" },
    profile: { rfc: "XAXX010101000" },
    recipeId: "g.test",
    pausedStepIndex: 1,
    session: { fake: true, async evaluate() { return "https://g.test/x"; } },
    keys: null,
  };
  o.jobs.set(job.id, job);
  let phaseStart = null;
  o._runPhase = async (j, { startIndex, mode } = {}) => { phaseStart = startIndex; return mode === "submit" ? { status: "submitted", finalAttempted: true, mismatches: [], log: [], url: "https://g.test/x", message: "ok" } : { status: "ready", finalAttempted: false, mismatches: [], log: [], url: "https://g.test/x" }; };
  o._closeSession = async () => {};
  const out = await o.resumeHuman("j1", { by: "persona" });
  assert.equal(phaseStart, 2, "reanuda en el paso siguiente a la puerta");
  assert.equal(out.state, "pending_verification");
});

test("orchestrator: resumeCaptcha (alias) delega en resumeHuman", async () => {
  const o = new Orchestrator({ env: { BROWSERLESS_TOKEN: "x" } });
  const rec = orchRecipe();
  rec.steps = [{ op: "fill", selector: "#rfc", value: "{{rfc}}" }, { op: "human_captcha" }, { op: "final", selector: "#e" }, { op: "result", timeoutMs: 5 }];
  o.store.put(rec);
  const job = { id: "j2", state: "needs_captcha", mode: "rehearse", ticket: { merchant: "X", purchaseDate: "2026-12-01" }, profile: { rfc: "X" }, recipeId: "g.test", pausedStepIndex: 1, session: { fake: true }, keys: null };
  o.jobs.set(job.id, job);
  let phaseStart = null;
  o._runPhase = async (j, { startIndex, mode } = {}) => { phaseStart = startIndex; return mode === "submit" ? { status: "submitted", finalAttempted: true, mismatches: [], log: [], url: "https://g.test/x", message: "ok" } : { status: "ready", finalAttempted: false, mismatches: [], log: [], url: "https://g.test/x" }; };
  o._closeSession = async () => {};
  const out = await o.resumeCaptcha("j2", { by: "persona" });
  assert.equal(phaseStart, 2);
  assert.equal(out.state, "pending_verification");
});

// ── clasificación / normalización ────────────────────────────────────────────
test("detectHumanGate: clasifica login, bot_check y manual_field (no muros duros)", () => {
  assert.equal(detectHumanGate({ state: { text: "Iniciar sesión / contraseña" } })?.type, "login");
  assert.equal(detectHumanGate({ state: { text: "Verifying you are human", frames: [] } })?.type, "bot_check");
  assert.equal(detectHumanGate({ reason: "el campo no se llena (readonly)" })?.type, "manual_field");
  assert.equal(detectHumanGate({ reason: "HTTP 403 error del portal" }), null);
});

test("normalizeHumanGateAction: human_gate conserva type/message/value; captcha sigue normalizándose", () => {
  const n = normalizeHumanGateAction({ op: "human_gate", type: "manual_field", message: "Escribe el RFC", value: "{{rfc}}" });
  assert.equal(n.op, "human_gate");
  assert.equal(n.type, "manual_field");
  assert.equal(n.message, "Escribe el RFC");
  assert.equal(n.value, "{{rfc}}");
  assert.equal(normalizeHumanGateAction({ op: "captcha" }).op, "human_captcha");
});


// ── descubrimiento: login / bot_check / manual_field → human_gate (no wall) ──
function withFakeAnthropic(decisions) {
  const realFetch = globalThis.fetch;
  let i = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes("api.anthropic.com")) {
      const d = decisions[Math.min(i++, decisions.length - 1)];
      return new Response(JSON.stringify({ model: "claude-sonnet-5-5", content: [{ type: "text", text: JSON.stringify(d) }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("fetch no esperado: " + url);
  };
  return () => { globalThis.fetch = realFetch; };
}

const portalPage = (over = {}) => ({
  url: "https://g.test/factura", text: "Facturación · Folio", inputs: 2,
  links: [], buttons: [{ text: "ACCEDER" }], clickables: [], frames: [],
  fieldHints: [{ hint: "#folio", ph: "Folio" }], ...over,
});

test("descubrimiento: un login se convierte en human_gate type=login (receta parcial, no wall)", async () => {
  const restore = withFakeAnthropic([
    { decision: "continue", actions: [{ op: "fill", selector: "#folio", text: "", value: "{{folio}}", url: "" }], reason: "pedir folio", recipe: null },
    { decision: "continue", actions: [{ op: "human_gate", type: "login", message: "Inicia sesión con tu cuenta del portal", value: "", selector: "#user", text: "", url: "" }], reason: "pide login", recipe: null },
  ]);
  const nav = { state: async () => portalPage() };
  const runSession = async () => portalPage();
  try {
    const disc = await discoverAndProposeRecipe({ nav, runSession, entryUrl: "https://g.test/factura", ticket: { merchant: "X", folio: "123" }, profile: {}, env: { ANTHROPIC_API_KEY: "x" } });
    assert.ok(disc.recipe, JSON.stringify(disc));
    assert.equal(disc.wall, undefined);
    const gate = disc.recipe.steps.find(s => s.op === "human_gate");
    assert.ok(gate, disc.recipe.steps.map(s => s.op).join(","));
    assert.equal(gate.type, "login");
    assert.equal(gate.message, "Inicia sesión con tu cuenta del portal");
    assert.ok(!disc.recipe.steps.some(s => s.op === "final"), "receta parcial: sin final");
    assert.equal(validateRecipe(disc.recipe).ok, true, validateRecipe(disc.recipe).errors.join("; "));
  } finally { restore(); }
});

test("descubrimiento: un campo que no se puede llenar → human_gate type=manual_field con value", async () => {
  const restore = withFakeAnthropic([
    { decision: "continue", actions: [{ op: "fill", selector: "#folio", text: "", value: "{{folio}}", url: "" }], reason: "pedir folio", recipe: null },
    { decision: "continue", actions: [{ op: "human_gate", type: "manual_field", message: "Escribe el RFC en el campo", value: "{{rfc}}", selector: "#rfc", text: "", url: "" }], reason: "campo ilegible", recipe: null },
  ]);
  const nav = { state: async () => portalPage() };
  const runSession = async () => portalPage();
  try {
    const disc = await discoverAndProposeRecipe({ nav, runSession, entryUrl: "https://g.test/factura", ticket: { merchant: "X", folio: "123" }, profile: { rfc: "XAXX010101000" }, env: { ANTHROPIC_API_KEY: "x" } });
    assert.ok(disc.recipe, JSON.stringify(disc));
    const gate = disc.recipe.steps.find(s => s.op === "human_gate");
    assert.ok(gate, disc.recipe.steps.map(s => s.op).join(","));
    assert.equal(gate.type, "manual_field");
    assert.equal(gate.value, "{{rfc}}");
    assert.equal(validateRecipe(disc.recipe).ok, true, validateRecipe(disc.recipe).errors.join("; "));
  } finally { restore(); }
});

test("descubrimiento: verificación anti-bot → human_gate type=bot_check (no wall)", async () => {
  const botPage = portalPage({ url: "https://g.test/verify", text: "Verifying you are human · Folio", inputs: 1, frames: ["https://challenges.cloudflare.com/turnstile/v0/api.js"] });
  const restore = withFakeAnthropic([
    { decision: "continue", actions: [{ op: "fill", selector: "#folio", text: "", value: "{{folio}}", url: "" }], reason: "folio", recipe: null },
    { decision: "wall", actions: [], reason: "hay un reto anti-bot", recipe: null },
    { decision: "continue", actions: [{ op: "human_gate", type: "bot_check", message: "Pasa la verificación", value: "", selector: "", text: "", url: "" }], reason: "bot", recipe: null },
  ]);
  const nav = { state: async () => botPage };
  const runSession = async () => botPage;
  try {
    const disc = await discoverAndProposeRecipe({ nav, runSession, entryUrl: "https://g.test/verify", ticket: { merchant: "X", folio: "1" }, profile: {}, env: { ANTHROPIC_API_KEY: "x" } });
    assert.ok(disc.recipe, JSON.stringify(disc));
    assert.equal(disc.wall, undefined);
    const gate = disc.recipe.steps.find(s => s.op === "human_gate");
    assert.ok(gate, disc.recipe.steps.map(s => s.op).join(","));
    assert.equal(gate.type, "bot_check");
  } finally { restore(); }
});

