// Factúrate · almacén de recetas (el "repositorio de sitios").
// En producción vive en D1; aquí en memoria para la demo. Mismas formas de dato.
import { validateRecipe, recipeEvidenceDefaults, digestRecipe } from "./engine.mjs";
import { readFileSync, writeFileSync } from "node:fs";

/** Receta de demostración SINTÉTICA (portal genérico, sin comercio real).
 * Ilustra la forma "receta-como-dato" del motor: campos, pasos, señales y puertas.
 * No hay selectores ni URLs de ningún portal real.
 */
export function demoSeed() {
  return {
    id: "facturacion.example.invalid",
    version: 1,
    status: "draft",
    name: "Portal de prueba (sintético)",
    match: { hosts: ["facturacion.example.invalid"], brands: ["TIENDA DE PRUEBA"], issuerRfcs: ["AAA010101AAA"] },
    entryUrl: "https://facturacion.example.invalid/consulta",
    allowedHosts: ["facturacion.example.invalid"],
    fields: [
      { key: "rfc", portalLabel: "RFC", sources: [{ from: "profile", field: "rfc" }], transforms: ["upper", "trim"], pattern: "^[A-Z&]{3,4}[0-9]{6}[A-Z0-9]{3}$", required: true },
      { key: "ticket", portalLabel: "Ticket (22 dígitos)", sources: [{ from: "ticket", field: "ticketNumber" }], transforms: ["digits"], pattern: "^[0-9]{22}$", required: true },
      { key: "use", portalLabel: "Uso de CFDI", sources: [{ from: "ticket", field: "cfdiUse" }], required: true },
    ],
    steps: [
      { op: "goto", url: "https://facturacion.example.invalid/consulta" },
      { op: "dismiss", selector: ".aviso-confirm" },
      { op: "fill", selector: "#rfc", value: "{{rfc}}", verify: "exact" },
      { op: "captcha", image: "img[alt=CAPTCHA]", input: "#captcha", submit: "#buscar", until: { text: "Datos fiscales" } },
      { op: "compareStored", fields: [{ selector: "nombre", value: "{{profile.legalName}}", label: "razón social" }, { selector: "cp", value: "{{profile.postalCode}}", label: "código postal" }] },
      { op: "click", selector: "#siguiente", until: { text: "Facturar Ticket" } },
      { op: "fill", selector: "#ticket", value: "{{ticket}}", verify: "digits" },
      { op: "chooseOption", open: "#usoCfdi", options: "#usoCfdi-panel .opcion", label: "{{use}}", verify: "text" },
      { op: "expectChecked", selector: "#facturar-todo", label: "Facturar todos los artículos" },
      { op: "final", selector: "#enviar" },
      { op: "result", timeoutMs: 6000 },
    ],
    signals: [
      { id: "ok", kind: "success", match: "Se ha generado la factura", message: "El portal generó la factura.", reference: "transacción ([0-9]+)" },
      { id: "proc", kind: "pending", match: "solicitud está siendo atendida", message: "El portal procesa la solicitud." },
      { id: "already", kind: "already_invoiced", match: "ya ha sido generada anteriormente", message: "El ticket ya fue facturado." },
      { id: "nocaptcha", kind: "captcha_wrong", match: "captcha ingresado es incorrecto", message: "CAPTCHA incorrecto." },
      { id: "noreg", kind: "needs_registration", match: "RFC no registrado", message: "La persona debe registrar sus datos fiscales una vez." },
      { id: "nofact", kind: "portal_error", match: "error al generar la factura", message: "El portal reportó un error." },
    ],
    gates: { accountRequired: true, captcha: true, savedDataSource: true, singleClickEmits: true, deadline: { rule: "same-month", note: "Facturable dentro del mes de consumo." } },
    evidence: recipeEvidenceDefaults(),
    verified: { on: "2026-12-10", what: ["Portal simulado sintético", "Datos guardados en el portal coinciden"], notVerified: ["Resultado después del clic final", "Clic final real"] },
  };
}

export class RecipeStore {
  /**
   * @param {{ file?: string }} opts — si `file` se da, el almacén persiste a un JSON (misma forma
   *   que D1) y lo recarga al arrancar; si no, vive solo en memoria (tests/demo sin disco).
   */
  constructor({ file } = {}) { this.map = new Map(); this.file = file || null; this._load(); }
  _load() {
    if (!this.file) return;
    try {
      const arr = JSON.parse(readFileSync(this.file, "utf8"));
      if (Array.isArray(arr)) for (const r of arr) { const v = validateRecipe(r); if (v.ok) this.map.set(r.id, structuredClone(r)); }
    } catch { /* primera vez: sin archivo */ }
  }
  _persist() {
    if (!this.file) return;
    try { writeFileSync(this.file, JSON.stringify([...this.map.values()], null, 2)); } catch { /* best-effort */ }
  }
  seed(list) { for (const r of list) { const v = validateRecipe(r); if (v.ok) this.map.set(r.id, structuredClone(r)); } this._persist(); return this; }
  all() { return [...this.map.values()]; }
  get(id) { const r = this.map.get(id); return r ? structuredClone(r) : null; }
  put(recipe) {
    const v = validateRecipe(recipe);
    if (!v.ok) throw new Error("Receta inválida: " + v.errors.join("; "));
    const prev = this.map.get(recipe.id);
    if (prev && prev.version > recipe.version && recipe.status === "trusted") throw new Error("Una versión más nueva ya existe; no se sobrescribe una promovida.");
    this.map.set(recipe.id, structuredClone(recipe));
    this._persist();
    return this.get(recipe.id);
  }
  digest(id) { const r = this.map.get(id); return r ? digestRecipe(r) : null; }
}
