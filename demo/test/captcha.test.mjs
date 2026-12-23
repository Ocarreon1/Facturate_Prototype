// Pruebas del CAPTCHA como PASO HUMANO. Sin red: usa una sesión falsa que emula una página.
import test from "node:test";
import assert from "node:assert/strict";
import { runPhaseInSession, compileSteps, isCaptchaStep } from "../core/executor-real.mjs";
import { validateRecipe, isCaptchaStep as isCaptchaStepEngine } from "../core/engine.mjs";
import { isTrueBlock, RULES } from "../core/explorer-kit/rules.mjs";
import { SKILLS, skillHints } from "../core/explorer-kit/skills.mjs";
import { decideSchema, recipeSchema } from "../core/explorer-kit/prompts.mjs";

/** Página falsa: mantiene { url, text, inputs } y "ejecuta" las expresiones que el ejecutor manda. */
function fakeSession(initialText = "Facturación electrónica RFC CAPTCHA") {
  const state = { url: "https://portal.test/x", text: initialText, fields: {}, clicks: 0, navigations: [] };
  return {
    state,
    _lastUrl: state.url,
    async evaluate(expr) {
      // El ejecutor manda expresiones como `document.body?...innerText`, `e.value === ...`, etc.
      if (expr.includes("found: true")) return { found: true, type: "text", tag: "input" };
      if (expr.includes("document.body?document.body.innerText")) return state.text;
      if (expr.includes("location.href")) return state.url;
      if (expr.includes("document.readyState")) return "complete";
      if (expr.includes('return e.tagName+":"+(e.type||"")')) return "INPUT:text"; // el campo existe, tipo texto
      if (expr.includes("e.click(); return true")) { state.clicks++; if (expr.includes("#buscar")) { state.text = state.text.includes("CAPTCHA") && !state.solved ? "CAPTCHA incorrecto" : "Datos fiscales"; } return true; }
      return true;
    },
    async navigate(url) { state.url = url; state.navigations.push(url); this._lastUrl = url; },
    // El fill ahora usa TECLAS REALES (Input.insertText); el stub lo honra como un widget real.
    async typeValue(selector, value) { state.fields[selector] = String(value); return String(value); },
  };
}

const recipeWithCaptcha = () => ({
  id: "portal.test", version: 1, status: "draft", name: "Test",
  match: { hosts: ["portal.test"], brands: [], issuerRfcs: [] },
  entryUrl: "https://portal.test/x", allowedHosts: ["portal.test"],
  fields: [{ key: "rfc", portalLabel: "RFC", sources: [{ from: "profile", field: "rfc" }], required: true }],
  steps: [
    { op: "goto", url: "https://portal.test/x" },
    { op: "fill", selector: "#rfc", value: "{{rfc}}" },
    { op: "human_captcha", until: { text: "Datos fiscales" } },
    { op: "click", selector: "#buscar" },
    { op: "final", selector: "#emitir" },
    { op: "result", timeoutMs: 10 },
  ],
  signals: [{ id: "s0", kind: "success", match: "Se ha generado la factura" }],
  gates: { captcha: true }, evidence: { cleanRehearsals: 0, mismatches: 0, approvals: [] },
});

test("engine: human_captcha es un op válido (y el alias histórico captcha también)", () => {
  const r = recipeWithCaptcha();
  const v = validateRecipe(r);
  assert.equal(v.ok, true, v.errors.join("; "));
  const r2 = { ...r, steps: r.steps.map(s => s.op === "human_captcha" ? { op: "captcha" } : s) };
  assert.equal(validateRecipe(r2).ok, true, "el alias captcha sigue siendo válido");
  assert.equal(isCaptchaStep(r.steps[2]), true);
  assert.equal(isCaptchaStep({ op: "fill" }), false);
  assert.equal(isCaptchaStepEngine({ op: "human_captcha" }), true);
});

test("executor: un step human_captcha PAUSA (needs_captcha) y no da el clic final", async () => {
  const session = fakeSession();
  const out = await runPhaseInSession({ session, recipe: recipeWithCaptcha(), values: { rfc: "XAXX010101000", profile: {} }, mode: "rehearse" });
  assert.equal(out.status, "needs_captcha");
  assert.equal(out.finalAttempted, false);
  assert.equal(out.stepIndex, 2, "pausó en el índice del human_captcha");
  assert.equal(out.pendingCaptcha.hint, "CAPTCHA");
  assert.equal(session.state.fields["#rfc"], "XAXX010101000", "el campo anterior al CAPTCHA se llenó");
});

test("executor: reanudar en el índice siguiente continúa sin volver a cargar la página", async () => {
  const session = fakeSession();
  const a = await runPhaseInSession({ session, recipe: recipeWithCaptcha(), values: { rfc: "X", profile: {} }, mode: "rehearse" });
  assert.equal(a.status, "needs_captcha");
  const navigationsBefore = session.state.navigations.length;
  // La persona ya resolvió el CAPTCHA en la misma pestaña; reanudamos en stepIndex+1.
  const b = await runPhaseInSession({ session, recipe: recipeWithCaptcha(), values: { rfc: "X", profile: {} }, mode: "rehearse", startIndex: a.stepIndex + 1 });
  assert.equal(session.state.navigations.length, navigationsBefore, "no recargó la página (ni el goto ni el fill)");
  assert.equal(b.status, "ready", "llegó al paso final en ensayo");
  assert.equal(b.finalAttempted, false, "en ensayo no se da el clic final");
});

test("executor: en submit, tras el CAPTCHA el clic final SÍ se da (una vez) y se lee el resultado", async () => {
  const session = fakeSession();
  session.state.text = "Datos fiscales";
  session.state.url = "https://portal.test/x";
  // Simula que la persona resolvió: el texto ya es la pantalla siguiente y el botón emite.
  const r = recipeWithCaptcha();
  r.steps = r.steps.filter(s => s.op !== "human_captcha"); // ya pasó
  r.steps = r.steps.map((s, i, arr) => s.op === "final" ? s : s);
  // Al final, el texto tiene la señal de éxito.
  const origEval = session.evaluate.bind(session);
  session.evaluate = async (expr) => {
    if (expr.includes("found: true") && expr.includes("#emitir")) { session.state.clicks++; session.state.text = "Se ha generado la factura"; return { found: true, tag: "button", type: "" }; }
    if (expr.includes("found: true") && expr.includes("#buscar")) { session.state.clicks++; session.state.text = "Se ha generado la factura"; return { found: true, tag: "button", type: "" }; }
    if (expr.includes("document.body?document.body.innerText")) return session.state.text;
    // el fill usa session.typeValue (teclas reales); el tag check cae a origEval → "INPUT:text"
    return origEval(expr);
  };
  const out = await runPhaseInSession({ session, recipe: r, values: { rfc: "X", profile: {} }, mode: "submit", startIndex: 1 });
  assert.equal(out.finalAttempted, true);
  assert.equal(out.status, "submitted", out.message);
});

test("isTrueBlock: un CAPTCHA NO es un muro (es un paso humano)", () => {
  assert.equal(isTrueBlock("captcha requerido"), false);
  assert.equal(isTrueBlock("hay un reCAPTCHA"), false);
  assert.equal(isTrueBlock("login requerido"), true);
  assert.equal(isTrueBlock("error del portal"), true);
});

test("rules: la regla humanCaptcha existe y va en el blocking; el vocab dice CAPTCHA = paso humano", () => {
  assert.ok(RULES.humanCaptcha && /human_captcha/.test(RULES.humanCaptcha));
  assert.ok(/CAPTCHA = PASO HUMANO|paso HUMANO/i.test(RULES.honesty));
  assert.ok(!/op:"captcha"/.test(RULES.honesty), "ya no se empuja a resolver captcha");
});

test("skills: human_captcha es una skill y se detecta por pistas (alt/aria/ph)", () => {
  const s = SKILLS.find(x => x.id === "human_captcha");
  assert.ok(s, "falta la skill human_captcha");
  assert.ok(/human_captcha/.test(s.how.join(" ")));
  assert.ok(skillHints({ fieldHints: [{ alt: "CAPTCHA", ph: "Escriba el código" }] }).includes("human_captcha"));
});

test("schemas: human_captcha está en acciones y pasos; captcha se retiró", () => {
  const d = decideSchema(recipeSchema());
  assert.ok(d.properties.actions.items.properties.op.enum.includes("human_captcha"));
  assert.ok(!d.properties.actions.items.properties.op.enum.includes("captcha"));
  const r = JSON.stringify(recipeSchema());
  assert.ok(r.includes("human_captcha"));
});

test("compileSteps: conserva human_captcha como marca y NO lo trata como fill/click", () => {
  const steps = compileSteps(recipeWithCaptcha(), { rfc: "Y", profile: {} });
  const hc = steps.find(s => s.op === "human_captcha");
  assert.ok(hc);
  assert.equal(hc.untilText, "Datos fiscales");
});

// GENERALIDAD: el mismo mecanismo (human_captcha → pausa → reanudar) funciona para OTRO portal
// con OTRA forma: otro host, captcha en MEDIO del flujo (con pasos después), sin pistas `until`.
test("genericidad: otro portal, captcha en medio (hay pasos después) → pausa y reanuda en la misma sesión", async () => {
  const recipe = {
    id: "optica.test", version: 1, status: "draft", name: "Optica (otro portal)",
    match: { hosts: ["optica.test"], brands: [], issuerRfcs: [] },
    entryUrl: "https://optica.test/factura", allowedHosts: ["optica.test"], fields: [],
    steps: [
      { op: "goto", url: "https://optica.test/factura" },
      { op: "fill", selector: "#ref", value: "{{folio}}" },
      { op: "human_captcha" },                          // sin pistas: el step funciona igual
      { op: "fill", selector: "#rfc", value: "{{rfc}}" },
      { op: "final", selector: "#timbrar" },
      { op: "result", timeoutMs: 5 },
    ],
    signals: [{ id: "s0", kind: "success", match: "Listo para facturar" }],
    gates: { captcha: true }, evidence: {},
  };
  const session = fakeSession("Optica - factura por folio");
  const a = await runPhaseInSession({ session, recipe, values: { folio: "ABC123", rfc: "X", profile: {} }, mode: "rehearse" });
  assert.equal(a.status, "needs_captcha");
  assert.equal(a.stepIndex, 2);
  assert.equal(session.state.fields["#ref"], "ABC123");
  assert.equal(session.state.fields["#rfc"], undefined, "lo que va DESPUÉS del captcha aún no corre");

  const b = await runPhaseInSession({ session, recipe, values: { folio: "ABC123", rfc: "X", profile: {} }, mode: "rehearse", startIndex: a.stepIndex + 1 });
  assert.equal(b.status, "ready");
  assert.equal(b.finalAttempted, false, "ensayo: no da el clic final");
  assert.equal(session.state.fields["#rfc"], "X", "al reanudar, llenó el campo POSTERIOR al captcha");
});
