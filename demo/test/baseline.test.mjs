// BASELINE del explorador (determinista, sin red): recorre los snapshots sintéticos de
// demo/fixtures/ y registra "¿propone una receta COMPLETA válida en la primera pasada?".
// COMPLETA = validateRecipe OK Y recipeCompleteness().complete (>=1 campo, 1 final, >=1 éxito).
// El baseline REAL con el modelo en vivo se mide con `node demo/baseline.mjs`.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { discoverAndProposeRecipe } from "../core/real-adapters.mjs";
import { validateRecipe, recipeCompleteness } from "../core/engine.mjs";

const fixturesDir = new URL("../fixtures/", import.meta.url);

function loadFixtures() {
  return readdirSync(fixturesDir)
    .filter(f => f.endsWith(".json"))
    .map(f => ({ file: f, ...JSON.parse(readFileSync(new URL(f, fixturesDir), "utf8")) }));
}

function fakeAnthropic(decision) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes("api.anthropic.com")) {
      return new Response(JSON.stringify({ model: "claude-sonnet-5-5", content: [{ type: "text", text: JSON.stringify(decision) }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("fetch no esperado: " + url);
  };
  return () => { globalThis.fetch = realFetch; };
}

const completeProposal = () => ({
  decision: "propose", actions: [], reason: "flujo claro",
  recipe: {
    name: "Portal genérico", fields: [{ key: "folio", portalLabel: "Folio", from: "ticket", ticketField: "folio", required: true }],
    steps: [
      { op: "fill", selector: "#folio", valueOrLabel: "folio", text: "" },
      { op: "clickText", text: "BUSCAR", selector: "", valueOrLabel: "" },
      { op: "final", selector: "#facturar" },
    ],
    signals: [{ kind: "success", match: "factura generada" }],
    gates: { accountRequired: false, captcha: false, savedDataSource: false, singleClickEmits: false }, notes: "",
  },
});

const stubProposal = () => ({
  decision: "propose", actions: [], reason: "flujo",
  recipe: {
    name: "Portal genérico", fields: [],
    steps: [{ op: "goto", url: "https://facturacion.example.invalid/" }],
    signals: [], gates: { accountRequired: false, captcha: false, savedDataSource: false, singleClickEmits: false }, notes: "",
  },
});

const measure = async () => {
  const results = [];
  for (const fx of loadFixtures()) {
    const nav = { state: async () => fx };
    const runSession = async () => fx;
    const disc = await discoverAndProposeRecipe({ nav, runSession, entryUrl: fx.url, ticket: { merchant: "Comercio genérico (sintético)" }, profile: {}, env: { ANTHROPIC_API_KEY: "x" } });
    results.push({ fixture: fx.file, valid: Boolean(disc.recipe) && validateRecipe(disc.recipe).ok, complete: Boolean(disc.recipe) && recipeCompleteness(disc.recipe).complete });
  }
  return results;
};

test("benchmark (determinista): todos los snapshots sintéticos → receta COMPLETA en la primera pasada", async () => {
  const restore = fakeAnthropic(completeProposal());
  try {
    const results = await measure();
    assert.ok(results.length >= 5, "debe haber >= 5 fixtures: " + results.length);
    for (const r of results) assert.equal(r.complete, true, JSON.stringify(r));
    console.log("\n===== BASELINE (determinista · receta COMPLETA en 1 pasada) =====");
    for (const r of results) console.log(`  ${r.complete ? "COMPLETA" : "NO     "}  ${r.fixture}`);
    console.log(`  → ${results.filter(r => r.complete).length}/${results.length} completas\n`);
  } finally { restore(); }
});

test("benchmark (determinista): un stub nav-only (0 campos / 0 final) se puntúa como NO completa e inválido", async () => {
  const restore = fakeAnthropic(stubProposal());
  try {
    const results = await measure();
    for (const r of results) assert.equal(r.complete, false, r.fixture + " debe ser NO completa");
    for (const r of results) assert.equal(r.valid, false, r.fixture + " debe ser inválida (stub nav-only)");
  } finally { restore(); }
});
