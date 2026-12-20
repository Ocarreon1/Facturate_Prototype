// Pruebas de Session 2 (Explorador):
//   1) Click-blindness: SNAP_PAGE_EVAL + CLICK_TEXT_EVAL ven/clickean Ionic (<ion-button>,
//      <ion-segment-button>), <div class*=btn|operation-btn>, <a href><img alt=...>, aria-label y Shadow DOM.
//   2) Handoff pre-formulario con 0 campos: validateRecipe / recipeCompleteness aceptan
//      draft partial con human_gate/human_captcha y fields:[]; rechazan trusted / sin puerta.
//   3) give_up ya no muere en sin_receta: el orquestador lo enruta a requiere_revision_humana + reviewList.
import test from "node:test";
import assert from "node:assert/strict";
import { SNAP_PAGE_EVAL, CLICK_TEXT_EVAL, buildSnapExpr, buildClickTextExpr } from "../core/explorer-kit/widgets.mjs";
import { validateRecipe, recipeCompleteness, assertCompleteRecipe, promotionStatus } from "../core/engine.mjs";
import { Orchestrator } from "../core/orchestrator.mjs";
import { runPhaseInSession } from "../core/executor-real.mjs";

function makeEl({ tag = "DIV", id = "", name = "", className = "", href = "", type = "", innerText = "", textContent = "", value = "", attrs = {}, children = [], shadowChildren = null, visible = true } = {}) {
  const el = {
    tagName: tag.toUpperCase(), id, name, className, href, type, innerText, value,
    textContent: textContent || innerText, alt: attrs.alt || "", title: attrs.title || "", placeholder: attrs.placeholder || "",
    offsetParent: visible ? {} : null, parentElement: null, _attrs: { ...attrs }, _children: children, clicked: 0,
    getAttribute(k) { return this._attrs[k] ?? null; },
    getClientRects() { return visible ? [{ width: 100, height: 30 }] : []; },
    click() { this.clicked++; },
    querySelectorAll(sel) {
      const out = [];
      const walk = (nodes) => { for (const n of nodes) { if (matchesSelector(n, sel)) out.push(n); walk(n._children || []); } };
      walk(this._children || []);
      return out;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
  };
  for (const c of el._children) c.parentElement = el;
  if (shadowChildren) {
    el.shadowRoot = {
      textContent: shadowChildren.map(c => c.textContent || c.innerText || "").join(" "),
      querySelectorAll(sel) {
        const out = [];
        const walk = (nodes) => { for (const n of nodes) { if (matchesSelector(n, sel)) out.push(n); walk(n._children || []); } };
        walk(shadowChildren);
        return out;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    };
  }
  return el;
}

function matchesSingle(el, part) {
  const p = part.trim();
  if (!p) return false;
  if (p === "*") return true;
  if (p === "input:not([type=hidden])") return el.tagName === "INPUT" && el.type !== "hidden";
  if (p === "a[href]") return el.tagName === "A" && Boolean(el.href);
  if (p === "a[role=button]") return el.tagName === "A" && el.getAttribute("role") === "button";
  if (p === "input[type=submit]") return el.tagName === "INPUT" && el.type === "submit";
  if (p === "input[type=button]") return el.tagName === "INPUT" && el.type === "button";
  if (p === "img[alt]") return el.tagName === "IMG" && Boolean(el.getAttribute("alt") || el.alt);
  if (p === "ion-item[button]") return el.tagName === "ION-ITEM" && el.getAttribute("button") !== null;
  if (p === "[class*=clickable]") return String(el.className || "").includes("clickable");
  if (p === "[class*=btn]") return String(el.className || "").includes("btn");
  if (p === "[onclick]") return el.getAttribute("onclick") !== null;
  if (p === "[aria-label]") return Boolean(el.getAttribute("aria-label"));
  if (p === "[title]") return Boolean(el.getAttribute("title") || el.title);
  const roleM = /^\[role=([^\]]+)\]$/.exec(p);
  if (roleM) return el.getAttribute("role") === roleM[1];
  const attrM = /^\[([a-z-]+)\]$/.exec(p);
  if (attrM) return el.getAttribute(attrM[1]) !== null;
  return el.tagName === p.toUpperCase();
}
const matchesSelector = (el, sel) => String(sel).split(",").some(part => matchesSingle(el, part));

function withFakeDom(elements, fn) {
  const prevDoc = globalThis.document, prevLoc = globalThis.location;
  const root = makeEl({ tag: "BODY", innerText: elements.map(e => e.innerText || "").join(" "), children: elements });
  globalThis.document = { body: root, querySelectorAll: (s) => root.querySelectorAll(s), querySelector: (s) => root.querySelector(s) };
  globalThis.location = { href: "https://portal.example.invalid/home" };
  try { return fn(); }
  finally {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevLoc === undefined) delete globalThis.location; else globalThis.location = prevLoc;
  }
}

test("Fix 1: SNAP_PAGE_EVAL ve <ion-button>, <ion-segment-button>, <div class*=operation-btn>, <a href><img alt>, aria-label y Shadow DOM", () => {
  const ionBtn = makeEl({ tag: "ION-BUTTON", innerText: "Facturación rápida", shadowChildren: [makeEl({ tag: "BUTTON", className: "button-native" })] });
  const ionSeg = makeEl({ tag: "ION-SEGMENT-BUTTON", innerText: "Facturar" });
  const opBtn = makeEl({ tag: "DIV", className: "operation-btn", innerText: "Facturar Ahora" });
  const imgLink = makeEl({ tag: "A", href: "https://portal.example.invalid/tr8", innerText: "", children: [makeEl({ tag: "IMG", attrs: { alt: "Facturar ticket de 8 dígitos" } })] });
  const ariaBtn = makeEl({ tag: "BUTTON", innerText: "", attrs: { "aria-label": "Continuar al formulario" } });
  const shadowHost = makeEl({ tag: "MY-WIDGET", innerText: "", shadowChildren: [makeEl({ tag: "BUTTON", attrs: { "aria-label": "Entrar desde shadow" } })] });
  const jsfInput = makeEl({ tag: "INPUT", id: "frmRFC:txtRFC", type: "text" });
  const namedSelect = makeEl({ tag: "SELECT", name: "dob_m", className: "form__input" });

  const snap = withFakeDom([ionBtn, ionSeg, opBtn, imgLink, ariaBtn, shadowHost, jsfInput, namedSelect], () => SNAP_PAGE_EVAL());

  const btnTexts = snap.buttons.map(b => b.text);
  assert.ok(btnTexts.includes("Facturación rápida"), JSON.stringify(btnTexts));
  assert.ok(btnTexts.includes("Facturar"), JSON.stringify(btnTexts));
  assert.ok(btnTexts.includes("Continuar al formulario"), JSON.stringify(btnTexts));
  assert.ok(btnTexts.includes("Entrar desde shadow"), JSON.stringify(btnTexts));
  assert.ok(snap.clickables.map(c => c.text).includes("Facturar Ahora"));
  assert.equal(snap.links.find(l => l.href === "https://portal.example.invalid/tr8")?.text, "Facturar ticket de 8 dígitos");
  assert.ok(snap.fieldHints.map(h => h.hint).includes('[id="frmRFC:txtRFC"]'));
  assert.ok(snap.fieldHints.map(h => h.hint).includes('select[name="dob_m"]'));
});

test("Fix 1: CLICK_TEXT_EVAL clickea <ion-button> (shadow native), <ion-segment-button>, <div class*=operation-btn>, <a href><img alt>, aria-label y Shadow DOM", () => {
  const ionShadowBtn = makeEl({ tag: "BUTTON", className: "button-native" });
  const ionBtn = makeEl({ tag: "ION-BUTTON", innerText: "Ir a Facturación Rápida", shadowChildren: [ionShadowBtn] });
  const ionSeg = makeEl({ tag: "ION-SEGMENT-BUTTON", innerText: "Emitir CFDI" });
  const opBtn = makeEl({ tag: "DIV", className: "operation-btn", innerText: "Facturar Ahora" });
  const imgLink = makeEl({ tag: "A", href: "https://portal.example.invalid/tr8", innerText: "", children: [makeEl({ tag: "IMG", attrs: { alt: "Factura con código de 8 dígitos" } })] });
  const ariaBtn = makeEl({ tag: "BUTTON", innerText: "", attrs: { "aria-label": "Siguiente pantalla" } });
  const shadowInner = makeEl({ tag: "BUTTON", attrs: { "aria-label": "Abrir portal shadow" } });
  const shadowHost = makeEl({ tag: "CUSTOM-CARD", shadowChildren: [shadowInner] });

  withFakeDom([ionBtn, ionSeg, opBtn, imgLink, ariaBtn, shadowHost], () => {
    assert.equal(CLICK_TEXT_EVAL("ir a facturacion rapida"), true);
    assert.equal(ionShadowBtn.clicked, 1);
    assert.equal(CLICK_TEXT_EVAL("Emitir CFDI"), true);
    assert.equal(ionSeg.clicked, 1);
    assert.equal(CLICK_TEXT_EVAL("Facturar Ahora"), true);
    assert.equal(opBtn.clicked, 1);
    assert.equal(CLICK_TEXT_EVAL("codigo de 8 digitos"), true);
    assert.equal(imgLink.clicked, 1);
    assert.equal(CLICK_TEXT_EVAL("Siguiente pantalla"), true);
    assert.equal(ariaBtn.clicked, 1);
    assert.equal(CLICK_TEXT_EVAL("Abrir portal shadow"), true);
    assert.equal(shadowInner.clicked, 1);
    assert.equal(CLICK_TEXT_EVAL("No existe este control"), false);
  });
});

test("Fix 1: executor-real clickText usa buildClickTextExpr (selectores ampliados + shadow DOM + alt/aria)", async () => {
  const evals = [];
  const session = { _lastUrl: "https://portal.example.invalid/", async evaluate(expr) { evals.push(expr); return true; }, async navigate(u) { this._lastUrl = u; } };
  const recipe = {
    id: "p.test", version: 1, status: "draft", name: "P",
    match: { hosts: ["portal.example.invalid"], brands: [], issuerRfcs: [] },
    entryUrl: "https://portal.example.invalid/", allowedHosts: ["portal.example.invalid"],
    fields: [],
    steps: [{ op: "clickText", text: "Facturar Ahora" }, { op: "human_gate", type: "bot_check", message: "Verifica" }],
    signals: [], gates: {}, evidence: {},
  };
  const out = await runPhaseInSession({ session, recipe, values: { profile: {} }, mode: "rehearse" });
  assert.equal(out.status, "needs_human");
  assert.ok(evals.some(e => e.includes("ion-button") && e.includes("[class*=btn]") && e.includes("shadowRoot") && e.includes("img[alt]")));
  assert.ok(buildSnapExpr().includes("ion-segment-button"));
  assert.ok(buildClickTextExpr("Facturar").includes("aria-label"));
});

const preFormRecipe = (over = {}) => ({
  id: "gate.example.invalid", version: 1, status: "draft", name: "Portal pre-form gate",
  match: { hosts: ["gate.example.invalid"], brands: [], issuerRfcs: [] },
  entryUrl: "https://gate.example.invalid/", allowedHosts: ["gate.example.invalid"],
  fields: [],
  steps: [{ op: "goto", url: "https://gate.example.invalid/" }, { op: "human_gate", type: "bot_check", message: "Pasa la verificación anti-bot." }, { op: "result", timeoutMs: 6000 }],
  signals: [], gates: {}, partial: true, evidence: {},
  ...over,
});

test("Fix 2: 0-field draft partial con human_gate o human_captcha ES válido (handoff pre-formulario)", () => {
  const bot = preFormRecipe();
  assert.equal(recipeCompleteness(bot).partial, true);
  assert.equal(recipeCompleteness(bot).complete, false);
  assert.equal(validateRecipe(bot).ok, true, validateRecipe(bot).errors.join("; "));

  const cap = preFormRecipe({ steps: [{ op: "goto", url: "https://gate.example.invalid/" }, { op: "human_captcha" }, { op: "result", timeoutMs: 6000 }] });
  assert.equal(recipeCompleteness(cap).partial, true);
  assert.equal(validateRecipe(cap).ok, true, validateRecipe(cap).errors.join("; "));
});

test("Fix 2: guardas intactas — 0-field trusted, 0-field sin human_gate/captcha o 0-field con final siguen rechazándose", () => {
  assert.equal(validateRecipe(preFormRecipe({ status: "trusted" })).ok, false);
  assert.equal(validateRecipe(preFormRecipe({ steps: [{ op: "goto", url: "https://gate.example.invalid/" }, { op: "clickText", text: "Entrar" }] })).ok, false);
  assert.equal(validateRecipe(preFormRecipe({ steps: [{ op: "goto", url: "https://gate.example.invalid/" }, { op: "human_captcha" }, { op: "final", selector: "#go" }] })).ok, false);
  assert.throws(() => assertCompleteRecipe(preFormRecipe()), /COMPLETA/i);
  assert.equal(promotionStatus(preFormRecipe(), {}).eligible, false);
});

test("Fix 3: orchestrator._discoverReal enruta give_up (!disc.wall) a requiere_revision_humana + reviewList (nunca sin_receta)", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes("api.anthropic.com")) {
      return new Response(JSON.stringify({
        model: "claude-sonnet-5-5",
        content: [{ type: "text", text: JSON.stringify({ decision: "give_up", actions: [], reason: "Página sin formulario de facturación.", recipe: null }) }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("fetch no esperado: " + url);
  };
  try {
    const orch = new Orchestrator({ env: { ANTHROPIC_API_KEY: "test-key", BROWSERLESS_TOKEN: "test-tok" } });
    orch._startSession = async (job) => {
      job.session = {
        _lastUrl: "https://marketing.example.invalid/",
        async navigate(u) { this._lastUrl = u; },
        async evaluate() { return JSON.stringify({ url: "https://marketing.example.invalid/", text: "Bienvenido", links: [], buttons: [], clickables: [], frames: [], inputs: 0, fieldHints: [] }); },
        async screenshot() { return { base64: "", mime: "image/png" }; },
        async close() {},
      };
      return job.session;
    };
    const job = { id: "j_giveup", state: "analizando", steps: [], recipeId: null, ticket: { merchant: "X", portalUrl: "https://marketing.example.invalid/" }, profile: {}, path: "B", createdAt: new Date().toISOString(), keys: null };
    orch.jobs.set(job.id, job);

    const pub = await orch._discoverReal(job, { read: job.ticket, profile: {} });
    assert.equal(pub.state, "requiere_revision_humana");
    assert.ok(pub.clientMessage && pub.clientMessage.length > 0);
    assert.ok(pub.internalAlert?.needsLookInto);
    assert.equal(pub.internalAlert.cause, "give_up");
    assert.ok(orch.reviewList().some(r => r.id === "j_giveup"));
  } finally {
    globalThis.fetch = realFetch;
  }
});
