// Pruebas de PUERTAS (gates) del explorer-kit + motor (Sesión 2):
// clasificador de CAPTCHA (detectCaptchaKind), descifrado asistido honesto (una sola lectura →
// entrega humana, sin bucle), reanudar la MISMA sesión, y rechazo por ventana de facturación
// (deadline) ANTES de abrir el navegador. Sin red (fetch/stub) y sin datos fiscales reales.
import test from "node:test";
import assert from "node:assert/strict";
import { detectCaptchaKind, captchaReadable, assistCaptchaDecipher } from "../core/explorer-kit/captcha.mjs";
import { checkDeadline, validateRecipe } from "../core/engine.mjs";
import { runRecipeReal, runPhaseInSession } from "../core/executor-real.mjs";

// ── Clasificador ────────────────────────────────────────────────────────────
test("detectCaptchaKind: image-code, recaptcha, hcaptcha, turnstile y none (sin nombres de portal)", () => {
  assert.equal(detectCaptchaKind({ text: "Escriba el código de la imagen", fieldHints: [{ ph: "Escriba el código", aria: "CAPTCHA" }], frames: [] }), "image-code");
  assert.equal(detectCaptchaKind({ text: "No soy un robot", frames: [] }), "recaptcha");
  assert.equal(detectCaptchaKind({ text: "", frames: ["https://www.google.com/recaptcha/api2/anchor?k=abc"] }), "recaptcha");
  assert.equal(detectCaptchaKind({ text: "", frames: ["https://assets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html"] }), "hcaptcha");
  assert.equal(detectCaptchaKind({ text: "", frames: ["https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/x"] }), "turnstile");
  assert.equal(detectCaptchaKind({ text: "Facturación RFC Folio", fieldHints: [{ ph: "Folio" }], frames: [] }), "none");
  assert.equal(detectCaptchaKind({ text: "RFC Código postal", fieldHints: [{ ph: "Código postal", id: "cp" }], frames: [] }), "none");
});

test("captchaReadable: exige código presente, legible y con confianza mínima", () => {
  assert.equal(captchaReadable({ code: "AB12", readable: true, confidence: 0.9 }), true);
  assert.equal(captchaReadable({ code: "AB12", readable: false, confidence: 0.9 }), false);
  assert.equal(captchaReadable({ code: "AB12", readable: true, confidence: 0.4 }), false);
  assert.equal(captchaReadable({ code: "  ", readable: true, confidence: 0.9 }), false);
});

// ── Descifrado asistido (una sola lectura → entrega humana) ─────────────────
test("asistencia: image-code con lectura de baja confianza → handoff humano, SIN reintentos", async () => {
  let calls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    calls++;
    return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ code: "AB12", readable: false, confidence: 0.1 }) }] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const r = await assistCaptchaDecipher({ state: { text: "Escriba el código", fieldHints: [{ ph: "Escriba el código" }], screenshotBase64: "AAAA" }, env: { ANTHROPIC_API_KEY: "x" } });
    assert.equal(r.kind, "image-code");
    assert.equal(r.solved, false);
    assert.equal(r.handoff, "human");
    assert.equal(calls, 1, "UNA sola lectura de visión, sin reintentos");
  } finally { globalThis.fetch = realFetch; }
});

test("asistencia: recaptcha/hcaptcha/turnstile → handoff humano SIN intentar leer (no se evade)", async () => {
  let calls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { calls++; throw new Error("no debe leerse una imagen de reCAPTCHA/hCaptcha/Turnstile"); };
  try {
    for (const state of [
      { text: "No soy un robot", frames: [] },
      { text: "", frames: ["https://assets.hcaptcha.com/captcha/v1/x.html"] },
      { text: "", frames: ["https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x"] },
    ]) {
      const r = await assistCaptchaDecipher({ state, env: { ANTHROPIC_API_KEY: "x" } });
      assert.equal(r.handoff, "human");
      assert.equal(r.solved, false);
    }
    assert.equal(calls, 0, "no se intenta leer (no son OCR y no se evaden)");
  } finally { globalThis.fetch = realFetch; }
});

// ── Pausa → reanudar la MISMA sesión (image-code y recaptcha) ───────────────
function fakeSession(text) {
  const state = { text, url: "https://portal.test/x", clicks: 0, navigations: [] };
  return {
    state,
    _lastUrl: state.url,
    async evaluate(expr) {
      if (expr.includes("found: true")) return { found: true, type: "text", tag: "input" };
      if (expr.includes("document.body?document.body.innerText")) return state.text;
      if (expr.includes("location.href")) return state.url;
      if (expr.includes("document.readyState")) return "complete";
      if (expr.includes("if(!e) return false; e.click(); return true")) { state.clicks++; return true; }
      return true;
    },
    async navigate(url) { state.url = url; state.navigations.push(url); this._lastUrl = url; },
  };
}

const captchaRecipe = () => ({
  id: "portal.test", version: 1, status: "draft", name: "Test",
  match: { hosts: ["portal.test"], brands: [], issuerRfcs: [] },
  entryUrl: "https://portal.test/x", allowedHosts: ["portal.test"], fields: [],
  steps: [
    { op: "goto", url: "https://portal.test/x" },
    { op: "human_captcha" },
    { op: "click", selector: "#continuar" },
    { op: "result", timeoutMs: 5 },
  ],
  signals: [{ id: "s0", kind: "success", match: "Factura generada" }],
  gates: { captcha: true }, evidence: {},
});

test("detectar CAPTCHA → pausa needs_captcha → reanudar MISMA sesión → continúa (image-code y recaptcha)", async () => {
  for (const kind of ["image-code", "recaptcha"]) {
    const session = fakeSession("Factura generada");
    const pageState = kind === "image-code"
      ? { text: "Escriba el código de la imagen", fieldHints: [{ ph: "Escriba el código", aria: "CAPTCHA" }], frames: [] }
      : { text: "No soy un robot", frames: [] };
    assert.equal(detectCaptchaKind(pageState), kind);

    const a = await runPhaseInSession({ session, recipe: captchaRecipe(), values: { profile: {} }, mode: "rehearse" });
    assert.equal(a.status, "needs_captcha", `${kind}: pausa humana`);
    assert.equal(a.stepIndex, 1);

    const navs = session.state.navigations.length;
    const b = await runPhaseInSession({ session, recipe: captchaRecipe(), values: { profile: {} }, mode: "rehearse", startIndex: a.stepIndex + 1 });
    assert.equal(session.state.navigations.length, navs, `${kind}: no recarga (misma sesión)`);
    assert.notEqual(b.status, "needs_captcha", `${kind}: no vuelve a pausar`);
    assert.equal(b.status, "submitted", `${kind}: continúa hasta el resultado`);
  }
});

// ── Deadline (ventana facturable) ───────────────────────────────────────────
test("checkDeadline: same-month y days", () => {
  const now = new Date("2026-12-18T12:00:00Z");
  const sameMonth = { gates: { deadline: { rule: "same-month" } } };
  assert.equal(checkDeadline(sameMonth, { purchaseDate: "2026-12-01" }, now).allowed, true);
  assert.equal(checkDeadline(sameMonth, { purchaseDate: "2026-11-30" }, now).allowed, false);
  assert.equal(checkDeadline(sameMonth, { purchaseDate: "2025-12-01" }, now).allowed, false);

  const days30 = { gates: { deadline: { rule: "days", days: 30 } } };
  assert.equal(checkDeadline(days30, { purchaseDate: "2026-11-20" }, now).allowed, true);
  assert.equal(checkDeadline(days30, { purchaseDate: "2026-10-01" }, now).allowed, false);
  assert.equal(checkDeadline(days30, { purchaseDate: "2026-12-20" }, now).allowed, false, "fecha futura se rechaza");

  assert.equal(checkDeadline({ gates: {} }, { purchaseDate: "" }, now).allowed, true, "sin gate no rechaza");
  assert.equal(checkDeadline(sameMonth, {}, now).allowed, false, "sin fecha se rechaza");
  assert.equal(checkDeadline({ gates: { deadline: { rule: "desconocida" } } }, { purchaseDate: "2026-12-01" }, now).allowed, false);
});

test("validateRecipe: gates.deadline valida rule conocida y days>0", () => {
  const base = { id: "p.test", version: 1, status: "draft", match: { hosts: ["p.test"], brands: [], issuerRfcs: [] }, allowedHosts: ["p.test"], fields: [{ key: "ticket", portalLabel: "Ticket", sources: [{ from: "ticket", field: "ticketNumber" }], required: true }], steps: [{ op: "goto", url: "https://p.test" }, { op: "final", selector: "#x" }], signals: [{ id: "ok", kind: "success", match: "factura" }] };
  assert.equal(validateRecipe({ ...base, gates: { deadline: { rule: "same-month" } } }).ok, true);
  assert.equal(validateRecipe({ ...base, gates: { deadline: { rule: "days", days: 30 } } }).ok, true);
  assert.equal(validateRecipe({ ...base, gates: { deadline: { rule: "nope" } } }).ok, false);
  assert.equal(validateRecipe({ ...base, gates: { deadline: { rule: "days" } } }).ok, false, "days sin días");
});

test("deadline: ticket fuera de ventana → runRecipeReal RECHAZA sin abrir el navegador", async () => {
  let started = false, attached = false;
  const session = {
    id: null,
    async start() { started = true; this.id = "x"; return "x"; },
    async attach() { attached = true; },
  };
  const recipe = { id: "p.test", version: 1, status: "draft", match: { hosts: ["p.test"], brands: [], issuerRfcs: [] }, allowedHosts: ["p.test"], steps: [{ op: "goto", url: "https://p.test" }], gates: { deadline: { rule: "same-month" } } };
  const { outcome, session: s } = await runRecipeReal({ recipe, values: { profile: {} }, mode: "rehearse", session, ticket: { purchaseDate: "2020-01-01" } });
  assert.equal(outcome.status, "deadline_refused");
  assert.ok(outcome.message.length > 0);
  assert.equal(started, false, "el navegador NUNCA se abrió");
  assert.equal(attached, false, "no se adjuntó la pestaña");
  assert.equal(s, null);
});

