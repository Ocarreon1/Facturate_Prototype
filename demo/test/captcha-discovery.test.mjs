// Prueba: el descubrimiento ante un CAPTCHA NO intenta resolverlo ni hace wall —
// normaliza op:"captcha" (nombre viejo que emite el modelo) a human_captcha y devuelve
// una RECETA PARCIAL que el ensayo pausará para la persona. Sin red: fetch y puerto falsos.
import test from "node:test";
import assert from "node:assert/strict";
import { discoverAndProposeRecipe, normalizeCaptchaAction } from "../core/real-adapters.mjs";

test("normalizeCaptchaAction: op:'captcha' (modelo) -> human_captcha; nunca resuelve", () => {
  const a = { op: "captcha", selector: "#captchadiv input", text: "Continuar →", value: "img.captcha" };
  const n = normalizeCaptchaAction(a);
  assert.equal(n.op, "human_captcha");
  assert.equal(n.selector, "#captchadiv input");
  assert.equal(n.text, "Continuar →");
  // otras acciones pasan intactas
  assert.deepEqual(normalizeCaptchaAction({ op: "fill", selector: "#folio", value: "x" }), { op: "fill", selector: "#folio", value: "x" });
});

/** Fake Anthropic: responde una lista de "decide" en orden. */
function withFakeAnthropic(decisions) {
  const realFetch = globalThis.fetch;
  let i = 0;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes("api.anthropic.com")) {
      const d = decisions[Math.min(i++, decisions.length - 1)];
      const body = JSON.stringify({ model: "claude-sonnet-5-5", content: [{ type: "text", text: JSON.stringify(d) }] });
      return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("fetch no esperado: " + url);
  };
  return () => { globalThis.fetch = realFetch; };
}

const pageState = (url, over = {}) => ({
  url, text: "Facturación Facturar ticket Folio CAPTCHA", inputs: 2,
  links: [], buttons: [{ text: "Continuar" }], clickables: [], frames: [],
  fieldHints: [{ hint: "#folio", ph: "Folio" }, { hint: "#captchadiv input", ph: "Escriba el código" }],
  ...over,
});

test("descubrimiento: el modelo emite op:'captcha' (Portal sintético) -> receta PARCIAL con human_captcha, sin wall", async () => {
  const restore = withFakeAnthropic([
    // turno 1: llena folio
    { decision: "continue", actions: [{ op: "fill", selector: "#folio", text: "", value: "{{folio}}", url: "" }], reason: "falta folio", recipe: null },
    // turno 2: marca el captcha con el NOMBRE VIEJO (lo que vimos en la traza real)
    { decision: "continue", actions: [{ op: "captcha", selector: "#captchadiv input", text: "Continuar →", value: "", url: "" }], reason: "captcha", recipe: null },
    // turno 3 (no debería llegar): si llegara, el modelo haría wall
    { decision: "wall", actions: [], reason: "captcha: el portal sigue en el PASO 1 DE 3", recipe: null },
  ]);
  const calls = [];
  const nav = { state: async (u) => pageState(u) };
  const runSession = async (url, acts) => { calls.push(acts); return pageState(url, {}); };
  try {
    const disc = await discoverAndProposeRecipe({ nav, runSession, entryUrl: "https://facturacion.example.invalid/facturacion/5/", ticket: { merchant: "Portal sintético", folio: "123" }, profile: {}, env: { ANTHROPIC_API_KEY: "x" } });
    assert.ok(disc.recipe, "debe proponer receta parcial (no wall): " + JSON.stringify(disc));
    assert.equal(disc.wall, undefined, "NO debe ser muro");
    const ops = disc.recipe.steps.map(s => s.op);
    assert.ok(ops.includes("human_captcha"), "la receta debe pausar en human_captcha: " + ops.join(","));
    assert.ok(!ops.includes("captcha"), "no debe quedar un step 'captcha' (alias) en la receta");
    // human_captcha va DESPUÉS del fill del folio, y no hay final
    assert.ok(ops.indexOf("human_captcha") > ops.indexOf("fill"));
    assert.ok(!ops.includes("final"), "receta parcial: sin final");
    // el puerto NO ejecutó la accion captcha (no se intenta resolver)
    const ranCaptcha = calls.flat().some(a => a.op === "captcha" || a.op === "human_captcha");
    assert.equal(ranCaptcha, false, "el puerto no debe ejecutar la acción de captcha");
    // solo se ejecutó el fill (1 llamada): tras el human_captcha se cierra sin pedir más
    assert.equal(calls.length, 1, "una sola ejecución al navegador (el fill); el captcha no se ejecuta");
  } finally { restore(); }
});

test("descubrimiento: si el modelo insiste en wall sobre una página con CAPTCHA, se cierra con receta parcial (no revisión)", async () => {
  const restore = withFakeAnthropic([
    // turno 1: llena folio
    { decision: "continue", actions: [{ op: "fill", selector: "#folio", text: "", value: "{{folio}}", url: "" }], reason: "x", recipe: null },
    // turno 2: wall directo por captcha (sin marcar human_captcha)
    { decision: "wall", actions: [], reason: "captcha: el portal sigue pidiendo el CAPTCHA", recipe: null },
    // turno 3: tras el empujón sigue en wall
    { decision: "wall", actions: [], reason: "captcha: no avanza", recipe: null },
  ]);
  const nav = { state: async (u) => pageState(u) };
  const runSession = async (url) => pageState(url);
  try {
    const disc = await discoverAndProposeRecipe({ nav, runSession, entryUrl: "https://facturacion.example.invalid/facturacion/5/", ticket: { merchant: "Portal sintético" }, profile: {}, env: { ANTHROPIC_API_KEY: "x" } });
    assert.ok(disc.recipe, "debe devolver receta parcial, no null: " + JSON.stringify(disc));
    const ops = disc.recipe.steps.map(s => s.op);
    assert.ok(ops.includes("human_captcha"), "debe incluir human_captcha inferido: " + ops.join(","));
    assert.equal(disc.wall, undefined);
  } finally { restore(); }
});
