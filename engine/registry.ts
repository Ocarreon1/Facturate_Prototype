import type { Recipe, TicketData } from "./types";

/**
 * Las recetas NO se hardcodean por comercio: son DATOS que se cargan en tiempo de ejecución
 * desde el almacén (D1 en producción, `.recipes.json` en la demo). Este arreglo queda vacío
 * por defecto; los llamadores pasan sus recetas a `findRecipe(ticket, recipes, …)`.
 */
export const RECIPES: Recipe[] = [];

const loose = (s: unknown) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9&Ñ]+/g, " ").trim();

function hostOf(value: string) {
  const text = value.trim();
  if (!text) return "";
  try { return new URL(/^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; }
}

export type RecipeMatch = { recipe: Recipe; by: "host" | "issuerRfc" | "brand" };

/**
 * Qué receta corresponde a un ticket: por dominio impreso, RFC del emisor o marca (en ese orden de
 * confianza). Devuelve null si no hay receta: el ticket va al modo asistido, no a un agente improvisado.
 */
export function findRecipe(ticket: TicketData, recipes: Recipe[] = RECIPES, options: { includeDrafts?: boolean } = {}): RecipeMatch | null {
  recipes = recipes.filter(recipe => recipe.status === "approved" || options.includeDrafts);
  const hosts = [hostOf(String(ticket.portalUrl ?? "")), ...String(ticket.receiptText ?? "").match(/\b(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|mx)(?:\.mx)?\b/gi)?.map(hostOf) ?? []].filter(Boolean);
  for (const recipe of recipes) if (hosts.some(host => recipe.match.hosts.some(known => host === known || host.endsWith(`.${known}`)))) return { recipe, by: "host" };
  const rfc = String(ticket.merchantRfc ?? "").trim().toUpperCase();
  if (rfc) for (const recipe of recipes) if (recipe.match.issuerRfcs.includes(rfc)) return { recipe, by: "issuerRfc" };
  const text = ` ${loose(ticket.merchant)} ${loose(String(ticket.receiptText ?? "").slice(0, 400))} `;
  for (const recipe of recipes) if (recipe.match.brands.some(brand => text.includes(` ${loose(brand)} `))) return { recipe, by: "brand" };
  return null;
}

/** Revisión estructural de una receta antes de usarla (se corre en las pruebas y al cargar recetas). */
export function validateRecipe(recipe: Recipe): string[] {
  const errors: string[] = [];
  if (!["approved", "draft"].includes(recipe.status)) errors.push("Estado de receta inválido.");
  const keys = new Set(recipe.fields.map(field => field.key));
  const finals = recipe.steps.filter(step => step.op === "final");
  if (finals.length !== 1) errors.push("Debe haber exactamente un paso final.");
  const finalIndex = recipe.steps.findIndex(step => step.op === "final");
  if (finalIndex >= 0 && !recipe.steps.slice(finalIndex + 1).every(step => step.op === "result")) errors.push("Después del paso final solo se permite leer el resultado.");
  if (!recipe.signals.some(signal => signal.kind === "success")) errors.push("Falta al menos una señal de éxito.");
  try { if (!recipe.allowedHosts.includes(new URL(recipe.entryUrl).hostname)) errors.push("La dirección de entrada no está en allowedHosts."); } catch { errors.push("La dirección de entrada no es válida."); }
  for (const [, key] of JSON.stringify(recipe.steps).matchAll(/\$([a-zA-Z]+)/g)) if (!keys.has(key)) errors.push(`El paso usa $${key}, que no es un campo de la receta.`);
  for (const signal of recipe.signals) if (signal.match.startsWith("/") && signal.match.endsWith("/")) { try { new RegExp(signal.match.slice(1, -1)); } catch { errors.push(`Señal ${signal.id}: expresión inválida.`); } }
  return errors;
}
