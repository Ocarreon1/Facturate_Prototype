// Pruebas de las TRAMPAS (fixtures) del guard de bucle. Sin red.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { discoverAndProposeRecipe } from "../core/real-adapters.mjs";
import { estimateInputTokens } from "../core/explorer-kit/loop-guard.mjs";

const trapsDir = new URL("../fixtures/traps/", import.meta.url);
const loadTrap = (name) => JSON.parse(readFileSync(new URL(name, trapsDir), "utf8"));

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

const env = { ANTHROPIC_API_KEY: "x" };

test("trap off-flow: el goto al PDF se RECHAZA y termina en wall honesto (no bucle)", async () => {
  const fx = loadTrap("trap-off-flow.json");
  const restore = withFakeAnthropic([
    { decision: "continue", actions: [{ op: "goto", selector: "", text: "", value: "", url: fx.links[0].href }], reason: "solo hay un pdf", recipe: null },
  ]);
  const executed = [];
  const nav = { state: async () => fx };
  const runSession = async (url, acts) => { executed.push(acts); return fx; };
  try {
    const disc = await discoverAndProposeRecipe({ nav, runSession, entryUrl: fx.url, ticket: { merchant: "Comercio genérico" }, profile: {}, env });
    assert.equal(disc.recipe, null);
    assert.ok(disc.wall === "no_progress" || disc.wall === "blocked", "wall honesto: " + JSON.stringify(disc.wall));
    assert.equal(executed.length, 0, "el goto al PDF nunca se ejecutó en el navegador");
  } finally { restore(); }
});

test("trap bot-challenge: reto anti-bot → human_captcha (receta parcial, no wall)", async () => {
  const fx = loadTrap("trap-bot-challenge.json");
  const restore = withFakeAnthropic([
    { decision: "wall", actions: [], reason: "hay un turnstile verificando que soy humano", recipe: null },
    { decision: "continue", actions: [{ op: "human_captcha", selector: "", text: "Datos fiscales", value: "", url: "" }], reason: "marco el captcha", recipe: null },
  ]);
  const nav = { state: async () => fx };
  const runSession = async () => fx;
  try {
    const disc = await discoverAndProposeRecipe({ nav, runSession, entryUrl: fx.url, ticket: { merchant: "Comercio genérico" }, profile: {}, env });
    assert.ok(disc.recipe, "receta parcial");
    assert.equal(disc.wall, undefined);
    assert.ok(disc.recipe.steps.some(s => s.op === "human_captcha"), disc.recipe.steps.map(s => s.op).join(","));
  } finally { restore(); }
});

test("trap loop: re-clic en el mismo botón se RECHAZA y termina en wall (no bucle)", async () => {
  const fx = loadTrap("trap-loop.json");
  const restore = withFakeAnthropic([
    { decision: "continue", actions: [{ op: "clickText", selector: "", text: "BUSCAR", value: "", url: "" }], reason: "buscar ticket", recipe: null },
  ]);
  let runs = 0;
  const nav = { state: async () => fx };
  const runSession = async () => { runs++; return fx; };
  try {
    const disc = await discoverAndProposeRecipe({ nav, runSession, entryUrl: fx.url, ticket: { merchant: "Comercio genérico" }, profile: {}, env });
    assert.equal(disc.recipe, null);
    assert.ok(disc.wall === "repeat" || disc.wall === "no_progress", "wall honesto: " + JSON.stringify(disc.wall));
    assert.equal(runs, 1, "solo la primera ejecución; las repeticiones se rechazan");
  } finally { restore(); }
});

test("economía (hard run): ≤1 captura por turno y el loop para pronto", async () => {
  const fx = loadTrap("trap-loop.json");
  const outbound = [];
  const decision = { decision: "continue", actions: [{ op: "clickText", selector: "", text: "BUSCAR", value: "", url: "" }], reason: "buscar", recipe: null };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes("api.anthropic.com")) {
      const body = JSON.parse(opts.body);
      outbound.push(body.messages);
      const usage = { input_tokens: estimateInputTokens(body.messages), output_tokens: 10 };
      return new Response(JSON.stringify({ model: "claude-sonnet-5-5", usage, content: [{ type: "text", text: JSON.stringify(decision) }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("fetch no esperado");
  };
  const nav = { state: async () => fx };
  const runSession = async () => fx;
  try {
    const disc = await discoverAndProposeRecipe({ nav, runSession, entryUrl: fx.url, ticket: { merchant: "Comercio genérico" }, profile: {}, env });
    assert.ok(disc.wall === "repeat" || disc.wall === "no_progress");
    for (const msgs of outbound) {
      const images = msgs.flatMap(m => Array.isArray(m.content) ? m.content.filter(b => b.type === "image") : []);
      assert.ok(images.length <= 1, "máx 1 imagen por turno");
    }
    const after = outbound.reduce((s, msgs) => s + estimateInputTokens(msgs), 0);
    console.log(`\n===== HARD RUN (trap loop) =====\n  turnos LLM: ${outbound.length}\n  tokens entrada (acumulados): ~${after}\n  (before histórico Session 3: 273,000 en 12 turnos)\n`);
  } finally { globalThis.fetch = realFetch; }
});
