// Factúrate · resolutor de comercio → receta (sin IA).
// Decide QUÉ receta aplica y con qué confianza. Si no hay, deriva a exploración.
import { promotionStatus } from "./engine.mjs";

export function resolveMerchant(ticket, env, recipes) {
  const host = hostOf(ticket.portalUrl);
  const rfc = String(ticket.merchantRfc || "").toUpperCase();
  const brand = String(ticket.merchant || "").toUpperCase();
  const candidates = [];
  for (const r of recipes) {
    let score = 0, why = [];
    if (host && r.match.hosts.some(h => host === h || host.endsWith("." + h))) { score += 60; why.push(`host ${host}`); }
    if (rfc && r.match.issuerRfcs.includes(rfc)) { score += 30; why.push(`RFC ${rfc}`); }
    if (brand && r.match.brands.some(b => brand.includes(b.toUpperCase()))) { score += 10; why.push(`marca ${brand}`); }
    if (score > 0) candidates.push({ recipe: r, score, why });
  }
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  if (!best) return { matched: false, reason: "No hay receta para este comercio.", host };
  const promo = promotionStatus(best.recipe, env);
  const trust = best.recipe.status === "trusted" && promo.eligible;
  return {
    matched: true,
    recipeId: best.recipe.id,
    recipe: best.recipe,
    score: best.score,
    why: best.why,
    trusted: trust,
    path: trust ? "A" : "B",
    reason: trust ? "Receta promovida: ejecución sin IA." : `Receta en estado ${best.recipe.status}; requiere ensayo/promoción (ruta B).`,
    host,
  };
}

export function hostOf(url) {
  try { return new URL(String(url || "")).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; }
}
