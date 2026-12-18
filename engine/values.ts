import { regimeEntry, useEntry as cfdiUseEntry } from "../lib/fiscal-rules";
import { formatMxDate, normalizeAmount, parseMxDate } from "../lib/normalize";
import { paymentMethod } from "../lib/payment-methods";
import type { ProfileData, Recipe, RecipeField, TicketData, Transform, ValueSource } from "./types";

export type FieldValue = { key: string; value: string; source: string };
export type ValuesResult = { values: Record<string, string>; resolved: FieldValue[]; missing: Array<{ key: string; portalLabel: string; reason: string }> };

const code = (value: string) => value.split("·")[0].trim();

/** Aplica una transformación. Devuelve null si el valor no sirve (p. ej. fecha imposible). */
export function applyTransform(value: string, transform: Transform): string | null {
  if (transform === "trim") return value.trim();
  if (transform === "upper") return value.toUpperCase();
  if (transform === "digits") return value.replace(/\D/g, "");
  if (transform === "stripLeadingZeros") return value.replace(/^0+(?=\d)/, "");
  if (transform === "collapseSpaces") return value.replace(/\s+/g, " ").trim();
  if (transform.startsWith("maxLen:")) { const max = Number(transform.slice(7)); return value.length <= max ? value : null; }
  if (transform.startsWith("padStart:")) return value.padStart(Number(transform.slice(9)), "0");
  if (transform.startsWith("date:")) {
    const iso = parseMxDate(value, { rejectFuture: false });
    return iso ? formatMxDate(iso, transform.slice(5) as "dd/mm/yyyy" | "yyyy-mm-dd" | "dd/mm/yy") : null;
  }
  if (transform === "amount") return normalizeAmount(value);
  if (transform === "catalog:cfdiUse:code") return cfdiUseEntry(value)?.code ?? null;
  if (transform === "catalog:cfdiUse:label") { const entry = cfdiUseEntry(value); return entry ? String(entry.label).replace(/\.$/, "") : null; }
  if (transform === "catalog:regime:code") return regimeEntry(value)?.code ?? null;
  if (transform === "catalog:regime:label") { const entry = regimeEntry(value); return entry ? String(entry.label).replace(/\.$/, "") : null; }
  if (transform === "catalog:payment:code") { const selected = paymentMethod(value); return selected ? code(selected) : null; }
  return null;
}

function readSource(source: ValueSource, ticket: TicketData, profile: ProfileData): string {
  if (source.from === "constant") return source.value;
  const raw = String((source.from === "ticket" ? ticket : profile)[source.field] ?? "");
  if (source.from === "ticket" && source.regex) {
    const match = raw.match(new RegExp(source.regex, "m"));
    return match ? (match[1] ?? match[0]) : "";
  }
  return raw;
}

/** Valor de un campo: la primera fuente que, transformada, cumple el patrón. */
export function fieldValue(field: RecipeField, ticket: TicketData, profile: ProfileData, override?: string): FieldValue | { key: string; reason: string } {
  let reason = "no aparece en el ticket ni en el perfil";
  // Lectura dirigida (extract.ts): el valor impreso que el modelo leyó para ESTE campo del portal va primero.
  const sources: ValueSource[] = override ? [{ from: "constant", value: override }, ...field.sources] : field.sources;
  for (const source of sources) {
    let value: string | null = readSource(source, ticket, profile);
    if (!value) continue;
    for (const transform of field.transforms ?? []) { value = applyTransform(value, transform); if (value === null) break; }
    if (value === null || value === "") { reason = "el valor no tiene el formato que pide el portal"; continue; }
    if (field.pattern && !new RegExp(`^(?:${field.pattern})$`).test(value)) { reason = "el valor no tiene el formato que pide el portal"; continue; }
    const label = source.from === "constant" ? (override && source.value === override ? "lectura dirigida del ticket" : "constante") : `${source.from}.${source.field}${"regex" in source && source.regex ? " (texto del ticket)" : ""}`;
    return { key: field.key, value, source: label };
  }
  return { key: field.key, reason };
}

/** Todos los valores de una receta, o la lista exacta de lo que falta (antes de abrir el portal). */
export function recipeValues(recipe: Recipe, ticket: TicketData, profile: ProfileData, overrides: Record<string, string> = {}): ValuesResult {
  const values: Record<string, string> = {}, resolved: FieldValue[] = [], missing: ValuesResult["missing"] = [];
  for (const field of recipe.fields) {
    const result = fieldValue(field, ticket, profile, overrides[field.key]);
    if ("value" in result) { values[field.key] = result.value; resolved.push(result); }
    else if (field.required) missing.push({ key: field.key, portalLabel: field.portalLabel, reason: result.reason });
  }
  return { values, resolved, missing };
}

/** Sustituye $clave por su valor en un texto de paso. Solo se usa para DATOS, nunca para código. */
export function resolveRef(text: string, values: Record<string, string>): string {
  return text.startsWith("$") ? values[text.slice(1)] ?? "" : text;
}
