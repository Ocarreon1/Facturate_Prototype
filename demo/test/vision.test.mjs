// Pruebas de VISIÓN: el explorador ahora recibe PIXELS (screenshot) además del texto.
// Sin red: usa un fetch y un puerto falsos para demostrar que la petición a Anthropic lleva
// UN bloque de texto y UN bloque de imagen cuando el estado trae screenshotBase64.
import test from "node:test";
import assert from "node:assert/strict";
import { discoverAndProposeRecipe } from "../core/real-adapters.mjs";
import { validateRecipe } from "../core/engine.mjs";
import { stateText, explorerSystemPrompt } from "../core/explorer-kit/prompts.mjs";
import { RULES } from "../core/explorer-kit/rules.mjs";
import { BrowserlessSession } from "../core/browserless-session.mjs";

// PNG 1×1 transparente (placeholder sintético; nunca una captura real en tests).
const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

/** Fake Anthropic: responde SIEMPRE un `decision` y captura los bodies de las peticiones. */
function fakeAnthropic(decision, onBody) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes("api.anthropic.com")) {
      if (onBody) onBody(JSON.parse(opts.body));
      return new Response(JSON.stringify({ model: "claude-sonnet-5-5", content: [{ type: "text", text: JSON.stringify(decision) }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("fetch no esperado: " + url);
  };
  return () => { globalThis.fetch = realFetch; };
}

const validProposal = () => ({
  decision: "propose", actions: [], reason: "flujo claro",
  recipe: {
    name: "Portal genérico", fields: [], steps: [
      { op: "fill", selector: "#folio", valueOrLabel: "folio", text: "" },
      { op: "clickText", text: "BUSCAR", selector: "", valueOrLabel: "" },
      { op: "final", selector: "#facturar" },
    ],
    signals: [{ kind: "success", match: "factura generada" }], gates: { accountRequired: false, captcha: false, savedDataSource: false, singleClickEmits: false }, notes: "",
  },
});

test("vision: la petición al explorador lleva UN bloque de texto Y UN bloque de imagen", async () => {
  const bodies = [];
  const restore = fakeAnthropic(validProposal(), (b) => bodies.push(b));
  const state = {
    url: "https://facturacion.example.invalid/", text: "Folio RFC BUSCAR", inputs: 1,
    links: [], buttons: [{ text: "BUSCAR" }], clickables: [], frames: [],
    fieldHints: [{ hint: "#folio", ph: "Folio" }],
    screenshotBase64: PNG_1PX, screenshotMime: "image/png",
  };
  const nav = { state: async () => state };
  const runSession = async () => state;
  try {
    const disc = await discoverAndProposeRecipe({ nav, runSession, entryUrl: state.url, ticket: { merchant: "Comercio genérico" }, profile: {}, env: { ANTHROPIC_API_KEY: "x" } });
    assert.ok(disc.recipe, "debe proponer receta: " + JSON.stringify(disc).slice(0, 200));
    assert.equal(validateRecipe(disc.recipe).ok, true, JSON.stringify(validateRecipe(disc.recipe).errors));

    const user = bodies[0].messages.find(m => m.role === "user");
    assert.ok(Array.isArray(user.content), "el content del user debe ser un arreglo de bloques");
    const text = user.content.find(c => c.type === "text");
    const image = user.content.find(c => c.type === "image");
    assert.ok(text && text.text.length > 0, "bloque de texto presente");
    assert.ok(image, "bloque de imagen presente");
    assert.equal(image.source.type, "base64");
    assert.equal(image.source.media_type, "image/png");
    assert.equal(image.source.data, PNG_1PX);
  } finally { restore(); }
});

test("vision: sin screenshot el content sigue siendo texto plano (compatibilidad)", async () => {
  const bodies = [];
  const restore = fakeAnthropic(validProposal(), (b) => bodies.push(b));
  const state = { url: "https://facturacion.example.invalid/", text: "Folio BUSCAR", inputs: 1, links: [], buttons: [], clickables: [], frames: [], fieldHints: [] };
  const nav = { state: async () => state };
  const runSession = async () => state;
  try {
    await discoverAndProposeRecipe({ nav, runSession, entryUrl: state.url, ticket: { merchant: "X" }, profile: {}, env: { ANTHROPIC_API_KEY: "x" } });
    const user = bodies[0].messages.find(m => m.role === "user");
    assert.equal(typeof user.content, "string");
  } finally { restore(); }
});

test("stateText avisa de la captura adjunta y conserva los fieldHints", () => {
  const t = stateText({ url: "https://x", inputs: 1, text: "hola", fieldHints: [{ hint: "#folio" }], buttons: [], clickables: [], links: [], frames: [], screenshotBase64: "AAAA" }, {});
  assert.match(t, /CAPTURA adjunta/);
  assert.ok(t.includes("CAMPOS_FORMULARIO"), "conserva los hints de campos");
  assert.ok(t.includes("#folio"));
});

test("rules: existe la regla de visión (screenshot para layout, selector del hint)", () => {
  assert.ok(RULES.vision, "falta la regla vision");
  assert.match(RULES.vision, /captura de pantalla/i);
  assert.ok(RULES.vision.includes("hint"), "el selector sale del hint");
});

test("el system prompt incluye la instrucción de visión", () => {
  const sys = explorerSystemPrompt({ available: [] });
  assert.match(sys, /VISIÓN|VISION/);
  assert.ok(sys.includes("hint"));
});

test("BrowserlessSession.screenshot: Page.enable + viewport acotado + captureScreenshot png", async () => {
  const calls = [];
  const session = new BrowserlessSession({ token: "test-token" });
  session.attach = async () => { session.sessionId = "s1"; return "s1"; };
  session.send = async (method, params, sid) => {
    calls.push({ method, params, sid });
    if (method === "Page.captureScreenshot") return { data: "b64png" };
    return {};
  };
  const shot = await session.screenshot();
  assert.deepEqual(shot, { base64: "b64png", mime: "image/png" });
  assert.ok(calls.some(c => c.method === "Page.enable" && c.sid === "s1"));
  assert.ok(calls.some(c => c.method === "Emulation.setDeviceMetricsOverride" && c.params.width === 1280 && c.params.height === 800 && c.params.deviceScaleFactor === 1));
  const cap = calls.find(c => c.method === "Page.captureScreenshot");
  assert.ok(cap, "debe llamar a Page.captureScreenshot");
  assert.equal(cap.params.format, "png");
  assert.equal(cap.params.captureBeyondViewport, false);
});
