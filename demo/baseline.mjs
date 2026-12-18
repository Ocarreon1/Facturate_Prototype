// Factúrate · BASELINE del explorador (visión). Mide si el explorador propone una receta
// COMPLETA VÁLIDA (validateRecipe OK y recipeCompleteness().complete) para cada snapshot de demo/fixtures/.
// El baseline REAL usa Anthropic en vivo: requiere ANTHROPIC_API_KEY.
//   node demo/baseline.mjs
import { readFileSync, readdirSync } from "node:fs";
import { discoverAndProposeRecipe } from "./core/real-adapters.mjs";
import { validateRecipe, recipeCompleteness } from "./core/engine.mjs";

const dir = new URL("./fixtures/", import.meta.url);
const fixtures = readdirSync(dir)
  .filter(f => f.endsWith(".json"))
  .map(f => ({ file: f, ...JSON.parse(readFileSync(new URL(f, dir), "utf8")) }));

if (!process.env.ANTHROPIC_API_KEY) {
  console.log("SKIPPED: falta ANTHROPIC_API_KEY. El baseline REAL se mide con claves.");
  console.log("(El arnés determinista corre con: node --test demo/test/baseline.test.mjs)");
  process.exit(0);
}

const env = process.env;
let complete = 0, valid = 0;
for (const fx of fixtures) {
  const nav = { state: async () => fx };
  const runSession = async () => fx;
  const disc = await discoverAndProposeRecipe({
    nav, runSession, entryUrl: fx.url,
    ticket: { merchant: "Comercio genérico (sintético)" }, profile: {}, env,
  });
  const ok = Boolean(disc.recipe) && validateRecipe(disc.recipe).ok;
  const comp = Boolean(disc.recipe) && recipeCompleteness(disc.recipe).complete;
  if (ok) valid++; if (comp) complete++;
  console.log(`${comp ? "COMPLETA" : "NO     "}  ${fx.file}${disc.recipe ? "" : "  (" + (disc.notes || disc.wall || "sin receta") + ")"}`);
}
console.log(`\n${complete}/${fixtures.length} recetas COMPLETAS válidas en la primera pasada (${valid} válidas).`);
