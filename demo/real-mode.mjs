// Factúrate · prueba de MUNDO REAL (sin envíos reales).
// 1) Lee una foto de ticket con Anthropic REAL.
// 2) Abre un portal con Browserless REAL y devuelve su texto visible.
// 3) (Opcional) Pide al explorador una receta del portal real (NO la ejecuta, NO da clic final).
//
// Uso:
//   node demo/real-mode.mjs --ticket ruta\foto.jpg
//   node demo/real-mode.mjs --ticket foto.jpg --portal "https://portal.mx/facturacion"
//   node demo/real-mode.mjs --portal "https://..."            (solo portal)
//
// Claves por entorno (NO en el repo):
//   ANTHROPIC_API_KEY  (obligatoria)
//   BROWSERLESS_TOKEN  (obligatoria para leer portales)
//   ANTHROPIC_READ_MODEL (def. claude-haiku-4-5)
//   ANTHROPIC_EXPLORE_MODEL (def. claude-sonnet-4-5)
import { readFile } from "node:fs/promises";
import { readTicketReal, explorePortalReal, createBrowserlessRealPort } from "./core/real-adapters.mjs";
import { validateRecipe, normalizeAmountText, applyTransforms } from "./core/engine.mjs";

const args = process.argv.slice(2);
const arg = (name, def) => { const i = args.indexOf("--" + name); return i >= 0 ? args[i + 1] : def; };
const env = process.env;
const ticketPath = arg("ticket");
const portalUrl = arg("portal");

if (!env.ANTHROPIC_API_KEY) { console.error("Falta ANTHROPIC_API_KEY"); process.exit(2); }

function mimeOf(path) { return /\.pdf$/i.test(path) ? "application/pdf" : /\.png$/i.test(path) ? "image/png" : "image/jpeg"; }

(async () => {
  let ticket = null;

  // ── 1) Lectura real del ticket ──────────────────────────────────────────
  if (ticketPath) {
    console.log("\n=== 1) Lectura REAL del ticket (Anthropic) ===");
    const bytes = new Uint8Array(await readFile(ticketPath));
    const t0 = Date.now();
    const out = await readTicketReal({ bytes, mime: mimeOf(ticketPath), env, model: env.ANTHROPIC_READ_MODEL });
    const ms = Date.now() - t0;
    console.log(`modelo: ${out.model} · ${ms} ms · tokens: ${JSON.stringify(out.usage)}`);
    ticket = out.fields;
    for (const [k, v] of Object.entries(ticket)) if (k !== "receiptText") console.log(`  ${k}: ${v}`);
    console.log(`  receiptText: ${String(ticket.receiptText || "").slice(0, 160)}...`);
    // Normalización determinista (lo que haría el motor)
    console.log("  normalizado → total:", normalizeAmountText(ticket.total), "| fecha ISO via motor si aplica");
  }

  // ── 2) Portal real con Browserless ──────────────────────────────────────
  if (portalUrl) {
    if (!env.BROWSERLESS_TOKEN) { console.error("Falta BROWSERLESS_TOKEN para leer el portal"); process.exit(2); }
    console.log("\n=== 2) Apertura REAL del portal (Browserless) ===");
    const port = createBrowserlessRealPort({ token: env.BROWSERLESS_TOKEN });
    const t0 = Date.now();
    const state = await port.nav.state(portalUrl);
    console.log(`url final: ${state.url} · ${Date.now() - t0} ms · campos: ${state.inputs} · captura: ${Boolean(state.screenshotBase64)}`);
    console.log(`texto visible (primeros 500):\n"""\n${String(state.text).slice(0, 500)}\n"""`);

    // ── 3) Receta propuesta por el explorador real (NO ejecutada) ──────────
    console.log("\n=== 3) Receta propuesta por el explorador REAL (no se ejecuta) ===");
    const ex = await explorePortalReal({ state, entryUrl: state.url || portalUrl, ticket, profile: {}, env, model: env.ANTHROPIC_EXPLORE_MODEL });
    const check = validateRecipe(ex.recipe);
    console.log(`modelo: ${ex.model}`);
    console.log(`notas: ${ex.notes}`);
    console.log(`válida: ${check.ok}${check.ok ? "" : " → " + check.errors.join("; ")}`);
    console.log("pasos propuestos:");
    for (const s of ex.recipe.steps) console.log("  -", s.op, s.selector || s.url || "");
    console.log("puertas:", JSON.stringify(ex.recipe.gates));
    console.log("\n(No se ejecutó ningún clic, ni se envió nada. Solo lectura y propuesta.)");
  }

  if (!ticketPath && !portalUrl) console.log("Indica --ticket y/o --portal. Ver cabecera del archivo.");
})().catch(e => { console.error("ERROR:", e.message); process.exit(1); });
