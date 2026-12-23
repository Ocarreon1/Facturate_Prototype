// Sesión: arregla el bucle central del explorador (3 bugs de la traza Render).
//   F1) relajar la guardia cross-domain: un goto/click a OTRO host de facturación se permite y se
//       registra; los dead-end/recurso (.pdf/help/survey) se siguen rechazando.
//   F2) verificar cada acción antes de seguir: un fill que NO registra produce un pushback explícito
//       ("did NOT register") y el loop para en no_progress (sin reintento ciego).
//   F3) la receta se puede re-ejecutar: se emite un `goto` por cada salto de host del recorrido y,
//       si un selector no existe con el host equivocado, se reporta "el flujo nunca llegó a <host>".
// Sin red (fetch/sesión falsos) y sin datos fiscales reales.
import test from "node:test";
import assert from "node:assert/strict";
import { discoverAndProposeRecipe, finalizeRecipeFromProposal } from "../core/real-adapters.mjs";
import { runPhaseInSession } from "../core/executor-real.mjs";
import { isClientIdentity, validateRecipe } from "../core/engine.mjs";

/** Fake Anthropic: responde las decisiones en orden (y captura los bodies si onBody). */
function withFakeAnthropic(decisions, onBody) {
  const realFetch = globalThis.fetch;
  let i = 0;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes("api.anthropic.com")) {
      if (onBody) onBody(JSON.parse(opts.body));
      const d = decisions[Math.min(i++, decisions.length - 1)];
      return new Response(JSON.stringify({ model: "claude-sonnet-5-5", content: [{ type: "text", text: JSON.stringify(d) }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("fetch no esperado: " + url);
  };
  return () => { globalThis.fetch = realFetch; };
}

// ── F1: guardia cross-domain relajada ────────────────────────────────────────
test("F1: un goto cross-domain de facturación se ejecuta y el host queda registrado en la receta", async () => {
  const entryUrl = "https://portal.example.invalid/inicio";
  const providerUrl = "https://provider.example.invalid/genfactura/";
  const decisions = [
    { decision: "continue", actions: [{ op: "goto", selector: "", text: "", value: "", url: providerUrl }], reason: "ir al proveedor", recipe: null },
    { decision: "propose", actions: [], reason: "flujo listo", recipe: {
      name: "Portal", fields: [{ key: "ticket", portalLabel: "Ticket", from: "ticket", ticketField: "ticketNumber", required: true }],
      steps: [
        { op: "fill", selector: "#txtNumticket", valueOrLabel: "ticket", text: "" },
        { op: "final", selector: "#facturar", text: "" },
      ],
      signals: [{ kind: "success", match: "factura generada" }],
      gates: { accountRequired: false, captcha: false, savedDataSource: false, singleClickEmits: false }, notes: "",
    } },
  ];
  const restore = withFakeAnthropic(decisions);
  const initial = { url: entryUrl, text: "Portal", inputs: 1, links: [], buttons: [], clickables: [], frames: [], fieldHints: [] };
  const providerPage = { url: providerUrl, text: "Facturar", inputs: 2, links: [], buttons: [], clickables: [], frames: [], fieldHints: [{ hint: "#txtNumticket", ph: "Ticket" }] };
  const nav = { state: async (u) => (u === entryUrl ? initial : providerPage) };
  const runSession = async (url, acts) => (acts.some(a => a.op === "goto") ? providerPage : initial);
  try {
    const disc = await discoverAndProposeRecipe({ nav, runSession, entryUrl, ticket: { merchant: "X", ticketNumber: "12345" }, profile: {}, env: { ANTHROPIC_API_KEY: "x" } });
    assert.ok(disc.recipe, "debe proponer receta: " + JSON.stringify(disc).slice(0, 200));
    assert.equal(validateRecipe(disc.recipe).ok, true, JSON.stringify(validateRecipe(disc.recipe).errors));
    const hosts = disc.recipe.allowedHosts || disc.recipe.match.hosts;
    assert.ok(hosts.includes("provider.example.invalid"), "host proveedor registrado: " + JSON.stringify(hosts));
    const gotos = disc.recipe.steps.filter(s => s.op === "goto").map(s => s.url);
    assert.ok(gotos.includes(providerUrl), "la receta captura el goto cross-domain: " + JSON.stringify(gotos));
  } finally { restore(); }
});

// ── F2: verificar cada acción antes de seguir ────────────────────────────────
test("F2: un fill que NO registra → pushback explícito 'did NOT register' y el loop para en no_progress", async () => {
  const entryUrl = "https://facturacion.example.invalid/consulta";
  const page = { url: entryUrl, text: "Folio RFC", inputs: 2, links: [], buttons: [], clickables: [], frames: [], fieldHints: [{ hint: "#folio", ph: "Folio" }, { hint: "#rfc", ph: "RFC" }] };
  const decisions = [
    { decision: "continue", actions: [{ op: "fill", selector: "#folio", text: "", value: "{{folio}}", url: "" }], reason: "llenar folio", recipe: null },
    { decision: "continue", actions: [{ op: "fill", selector: "#rfc", text: "", value: "{{rfc}}", url: "" }], reason: "probar otro campo", recipe: null },
    { decision: "continue", actions: [{ op: "fill", selector: "#email", text: "", value: "{{email}}", url: "" }], reason: "otro campo", recipe: null },
  ];
  const bodies = [];
  const restore = withFakeAnthropic(decisions, (b) => bodies.push(b));
  const nav = { state: async () => page };
  const runSession = async (url, acts) => {
    const f = acts.find(a => a.op === "fill");
    const sel = f?.selector || "#?";
    return { ...page, url: entryUrl, fieldHints: page.fieldHints, log: [`fill ${sel} = (did NOT register)`], checks: [{ op: "fill", selector: sel, registered: false, missing: false, kept: "", intended: "X" }] };
  };
  try {
    const disc = await discoverAndProposeRecipe({ nav, runSession, entryUrl, ticket: { merchant: "X", folio: "123" }, profile: {}, env: { ANTHROPIC_API_KEY: "x" } });
    assert.equal(disc.recipe, null);
    assert.equal(disc.wall, "no_progress", JSON.stringify(disc.wall));
    const joined = bodies.map(b => JSON.stringify(b.messages || [])).join("\n");
    assert.match(joined, /did NOT register/i, "pushback explícito presente en los turnos salientes");
  } finally { restore(); }
});

test("F2 (ejecutor): un fill que NO registra falla explícito (no sigue silencioso)", async () => {
  const session = {
    _lastUrl: "https://portal.test/x",
    async navigate(url) { this._lastUrl = url; },
    async evaluate(expr) {
      if (expr.includes("found: true")) return { found: true, type: "text", tag: "input" };
      if (expr.includes('return e.tagName+":"+(e.type||"")')) return "INPUT:text";
      return null;
    },
    async typeValue() { return "OTRO"; }, // el campo NO conserva lo que se pidió
  };
  const recipe = {
    id: "portal.test", version: 1, status: "draft", name: "Test",
    match: { hosts: ["portal.test"], brands: [], issuerRfcs: [] },
    entryUrl: "https://portal.test/x", allowedHosts: ["portal.test"],
    fields: [{ key: "ticket", portalLabel: "Ticket", sources: [{ from: "ticket", field: "ticketNumber" }], required: true }],
    steps: [
      { op: "goto", url: "https://portal.test/x" },
      { op: "fill", selector: "#ticket", value: "{{ticket}}" },
      { op: "final", selector: "#facturar" },
    ],
    signals: [{ id: "s0", kind: "success", match: "factura" }], gates: {}, evidence: {},
  };
  const out = await runPhaseInSession({ session, recipe, values: { ticket: "12345", profile: {} }, mode: "rehearse" });
  assert.equal(out.status, "failed");
  assert.match(out.message, /did NOT register|NO registró/i);
  assert.equal(out.readBack["#ticket"], "OTRO");
});


// ── F3: receta re-ejecutable (multi-host) ────────────────────────────────────
test("F3(a): finalizeRecipeFromProposal emite un goto por cada salto de host del recorrido", () => {
  const recipe = finalizeRecipeFromProposal(
    {
      name: "Multi-host",
      fields: [{ key: "ticket", portalLabel: "Ticket", from: "ticket", ticketField: "ticketNumber", required: true }],
      steps: [
        { op: "fill", selector: "#txtNumticket", valueOrLabel: "ticket", text: "" },
        { op: "final", selector: "#facturar", text: "" },
      ],
      signals: [{ kind: "success", match: "factura" }], gates: {}, notes: "",
    },
    "provider.example.invalid", "https://portal.example.invalid/inicio",
    { merchant: "X", ticketNumber: "12345" }, isClientIdentity,
    ["https://portal.example.invalid/inicio", "https://provider.example.invalid/genfactura/"],
  );
  const gotos = recipe.steps.filter(s => s.op === "goto").map(s => s.url);
  assert.ok(gotos.includes("https://provider.example.invalid/genfactura/"), "goto cross-domain emitido: " + JSON.stringify(gotos));
  const gotoIdx = recipe.steps.findIndex(s => s.op === "goto" && s.url.includes("provider"));
  const fillIdx = recipe.steps.findIndex(s => s.op === "fill" && s.selector === "#txtNumticket");
  assert.ok(gotoIdx >= 0 && gotoIdx < fillIdx, "el goto al proveedor va ANTES del fill que revela");
  assert.ok((recipe.allowedHosts || []).includes("provider.example.invalid"), "host registrado en allowedHosts");
});

test("F3: una receta multi-host se re-ejecuta y llega al campo (goto cross-domain + fill)", async () => {
  const recipe = {
    id: "multi.test", version: 1, status: "draft", name: "Multi",
    match: { hosts: ["portal.test", "provider.test"], brands: [], issuerRfcs: [] },
    entryUrl: "https://portal.test/inicio", allowedHosts: ["portal.test", "provider.test"],
    fields: [{ key: "ticket", portalLabel: "Ticket", sources: [{ from: "ticket", field: "ticketNumber" }], required: true }],
    steps: [
      { op: "goto", url: "https://portal.test/inicio" },
      { op: "goto", url: "https://provider.test/genfactura/" },
      { op: "fill", selector: "#txtNumticket", value: "{{ticket}}" },
      { op: "final", selector: "#facturar" },
    ],
    signals: [{ id: "s0", kind: "success", match: "factura" }], gates: {}, evidence: {},
  };
  const session = {
    _lastUrl: "",
    async navigate(url) { this._lastUrl = url; },
    async evaluate(expr) {
      if (expr.includes("found: true")) return { found: true, type: "text", tag: "input" };
      if (expr.includes('return e.tagName+":"+(e.type||"")')) return "INPUT:text";
      return null;
    },
    async typeValue(selector, value) { return String(value); },
  };
  const out = await runPhaseInSession({ session, recipe, values: { ticket: "12345", profile: {} }, mode: "rehearse" });
  assert.equal(out.status, "ready", out.message);
  assert.equal(out.readBack["#txtNumticket"], "12345", "el campo se llenó tras el goto cross-domain");
});

test("F3(b): selector ausente + host distinto → 'el flujo nunca llegó a <host>' (no un selector miss pelado)", async () => {
  const recipe = {
    id: "multi.test", version: 1, status: "draft", name: "Multi",
    match: { hosts: ["portal.test", "provider.test"], brands: [], issuerRfcs: [] },
    entryUrl: "https://portal.test/inicio", allowedHosts: ["portal.test", "provider.test"],
    fields: [{ key: "ticket", portalLabel: "Ticket", sources: [{ from: "ticket", field: "ticketNumber" }], required: true }],
    steps: [
      { op: "goto", url: "https://portal.test/inicio" },
      { op: "goto", url: "https://provider.test/genfactura/" },
      { op: "fill", selector: "#txtNumticket", value: "{{ticket}}" },
      { op: "final", selector: "#facturar" },
    ],
    signals: [{ id: "s0", kind: "success", match: "factura" }], gates: {}, evidence: {},
  };
  // La navegación al proveedor NO llega (p. ej. el proveedor no redirigió): nos quedamos en portal.
  const session = {
    _lastUrl: "https://portal.test/inicio",
    async navigate(url) { this._lastUrl = url.includes("provider.test") ? "https://portal.test/inicio" : url; },
    async evaluate(expr) { if (expr.includes('return e.tagName+":"+(e.type||"")')) return null; return null; },
  };
  const out = await runPhaseInSession({ session, recipe, values: { ticket: "12345", profile: {} }, mode: "rehearse" });
  assert.equal(out.status, "failed");
  assert.match(out.message, /el flujo nunca llegó a provider\.test/i);
  assert.ok(!/^No existe el campo #txtNumticket$/.test(out.message), "no es un selector miss pelado: " + out.message);
});

