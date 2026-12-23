// Sesión 6: arregla los tres fallos generales que Parroquia destapó.
//   F1) fill con TECLAS REALES (Input.insertText) — los widgets ignoran e.value=+eventos.
//   F2) el lector nunca emite CHK/check como ticketNumber — lo reemplaza por la referencia larga.
//   F3) la guardia cubre CLICS (no solo goto): un clic que aterriza en dead-end se rechaza.
// Sin red (fetch/runSession falsos) y sin datos fiscales reales.
import test from "node:test";
import assert from "node:assert/strict";
import { runPhaseInSession } from "../core/executor-real.mjs";
import { normalizeTicketFields, discoverAndProposeRecipe } from "../core/real-adapters.mjs";

// ── F1: fill con teclas reales ──────────────────────────────────────────────
test("F1: un input 'widget' que ignora e.value= se llena vía Input.insertText (typeValue)", async () => {
  const session = widgetSession();
  const recipe = {
    id: "widget.example.invalid", version: 1, status: "draft", name: "Widget portal",
    match: { hosts: ["widget.example.invalid"], brands: [], issuerRfcs: [] },
    entryUrl: "https://widget.example.invalid/factura", allowedHosts: ["widget.example.invalid"],
    fields: [{ key: "total", portalLabel: "Total", sources: [{ from: "ticket", field: "total" }], required: true }],
    steps: [
      { op: "goto", url: "https://widget.example.invalid/factura" },
      { op: "fill", selector: "#importe", value: "{{total}}" },
      { op: "final", selector: "#emitir" },
    ],
    signals: [{ id: "s0", kind: "success", match: "factura generada" }],
    gates: {}, evidence: { cleanRehearsals: 0, mismatches: 0, approvals: [] },
  };
  const out = await runPhaseInSession({ session, recipe, values: { total: "1234.56", profile: {} }, mode: "rehearse" });
  assert.equal(out.status, "ready", out.message);
  assert.equal(out.mismatches.length, 0, JSON.stringify(out.mismatches));
  assert.equal(out.readBack["#importe"], "1234.56", "lectura de vuelta");
  assert.equal(session.state.fields["#importe"], "1234.56", "el widget registró el valor (teclas reales)");
  assert.equal(session.state.insertTexts.length, 1, "se usó Input.insertText, no e.value=");
});

/** Página falsa: su "widget" ignora la asignación sintética e.value=, pero honra las teclas reales. */
function widgetSession() {
  const state = { url: "https://widget.example.invalid/factura", fields: {}, navigations: [], insertTexts: [] };
  return {
    state,
    _lastUrl: state.url,
    async navigate(url) { state.url = url; state.navigations.push(url); this._lastUrl = url; },
    async evaluate(expr) {
      if (expr.includes("found: true")) return { found: true, type: "text", tag: "input" };
      if (expr.includes("document.body?document.body.innerText")) return "Facturación de prueba";
      if (expr.includes("location.href")) return state.url;
      if (expr.includes("document.readyState")) return "complete";
      if (expr.includes('return e.tagName+":"+(e.type||"")')) return "INPUT:text";
      // un input controlado por framework IGNORA la asignación sintética e.value=
      if (expr.includes("e.value=")) return "";
      return true;
    },
    async typeValue(selector, value) {
      // Simula CDP Input.insertText: teclas REALES que el widget SÍ honra.
      state.fields[selector] = String(value);
      state.insertTexts.push({ selector, value: String(value) });
      return String(value);
    },
  };
}

// ── F2: reader — CHK nunca es ticketNumber ──────────────────────────────────
test("F2: normalizeTicketFields reemplaza un CHK por la referencia larga (>=10 dígitos)", () => {
  const out = normalizeTicketFields({ ticketNumber: "CHK 4567", referencia: "Referencia: 9876543210987654" });
  assert.equal(out.ticketNumber, "9876543210987654");
  assert.ok(!/chk|check|cheque/i.test(out.ticketNumber), "CHK descartado del ticketNumber");
});

test("F2: normalizeTicketFields descarta CHK sin referencia larga y quita prefijos No./#", () => {
  assert.equal(normalizeTicketFields({ ticketNumber: "CHK-00123" }).ticketNumber, null);
  assert.equal(normalizeTicketFields({ ticketNumber: "No. 12345678901234" }).ticketNumber, "12345678901234");
  assert.equal(normalizeTicketFields({ ticketNumber: "#12345678901234" }).ticketNumber, "12345678901234");
  // un ticketNumber normal no CHK queda intacto
  assert.equal(normalizeTicketFields({ ticketNumber: "12345" }).ticketNumber, "12345");
  // no muta el objeto de entrada
  const src = { ticketNumber: "CHK 1", referencia: "Referencia: 9876543210987654" };
  normalizeTicketFields(src);
  assert.equal(src.ticketNumber, "CHK 1", "no muta el input");
});

// ── F3: guard — el clic a un dead-end también se rechaza ────────────────────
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

test("F3: clic en 'ayuda' que aterriza en un .pdf se rechaza → wall no_progress", async () => {
  const entryUrl = "https://facturacion.example.invalid/consulta";
  const initialState = { url: entryUrl, text: "Consulta de ticket", inputs: 1, links: [{ text: "Ayuda", href: "https://facturacion.example.invalid/manual.pdf" }], buttons: [], clickables: [], frames: [], fieldHints: [] };
  const deadEnd = { ...initialState, url: "https://facturacion.example.invalid/manual.pdf", text: "PDF" };
  const decision = { decision: "continue", actions: [{ op: "clickText", text: "Ayuda", selector: "", value: "", url: "" }], reason: "ver ayuda", recipe: null };
  const restore = withFakeAnthropic([decision]);
  let runs = 0;
  const nav = { state: async () => initialState };
  const runSession = async () => { runs++; return deadEnd; };
  try {
    const disc = await discoverAndProposeRecipe({ nav, runSession, entryUrl, ticket: { merchant: "Comercio genérico" }, profile: {}, env: { ANTHROPIC_API_KEY: "x" } });
    assert.equal(disc.recipe, null);
    assert.equal(disc.wall, "no_progress", JSON.stringify(disc.wall));
    assert.equal(runs, 3, "el clic se ejecutó pero su resultado dead-end se rechazó (3 no-progreso)");
    assert.equal(disc.path.includes("https://facturacion.example.invalid/manual.pdf"), false, "el PDF no se registra como página visitada");
  } finally { restore(); }
});

test("F3: clic que aterriza en una página /help (dead-end) también se rechaza", async () => {
  const entryUrl = "https://facturacion.example.invalid/consulta";
  const initialState = { url: entryUrl, text: "Consulta", inputs: 1, links: [{ text: "Ayuda", href: "https://facturacion.example.invalid/help" }], buttons: [], clickables: [], frames: [], fieldHints: [] };
  const deadEnd = { ...initialState, url: "https://facturacion.example.invalid/help", text: "Help" };
  const decision = { decision: "continue", actions: [{ op: "clickText", text: "Ayuda", selector: "", value: "", url: "" }], reason: "ayuda", recipe: null };
  const restore = withFakeAnthropic([decision]);
  const nav = { state: async () => initialState };
  const runSession = async () => deadEnd;
  try {
    const disc = await discoverAndProposeRecipe({ nav, runSession, entryUrl, ticket: { merchant: "Comercio genérico" }, profile: {}, env: { ANTHROPIC_API_KEY: "x" } });
    assert.equal(disc.recipe, null);
    assert.equal(disc.wall, "no_progress", JSON.stringify(disc.wall));
  } finally { restore(); }
});

