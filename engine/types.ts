/**
 * Factúrate · motor v2 (arquitectura propuesta, dic 2026).
 *
 * Un portal de facturación es una RECETA: datos versionados, no código. La receta dice qué campos pide
 * el portal, de dónde sale cada valor (ticket, perfil fiscal o constante), cómo se transforma, qué pasos
 * seguir en la página, qué mensajes significan éxito o rechazo y cuál es el ÚNICO clic final.
 *
 * El ejecutor (executor.mjs) corre una receta completa en UNA sesión de navegador, esperando condiciones
 * de la página (no milisegundos fijos). Nunca interpreta con IA durante el llenado. Los valores viajan como
 * datos (context), nunca se interpolan en código.
 */

/** De dónde sale un valor. El primero que produzca un valor válido gana. */
export type ValueSource =
  | { from: "ticket"; field: string; regex?: string }
  | { from: "profile"; field: string }
  | { from: "constant"; value: string };

/** Transformaciones en orden. Todas son deterministas y están en values.ts. */
export type Transform =
  | "trim" | "upper" | "digits" | "stripLeadingZeros" | "collapseSpaces"
  | `maxLen:${number}` | `padStart:${number}`
  | "date:dd/mm/yyyy" | "date:yyyy-mm-dd" | "date:dd/mm/yy"
  | "amount"
  | "catalog:cfdiUse:code" | "catalog:cfdiUse:label"
  | "catalog:regime:code" | "catalog:regime:label"
  | "catalog:payment:code";

export type RecipeField = {
  key: string;
  /** Nombre del campo tal como lo llama el portal (para la lectura dirigida y para mensajes). */
  portalLabel: string;
  sources: ValueSource[];
  transforms?: Transform[];
  /** Expresión regular que el valor final debe cumplir (ancla completa). */
  pattern?: string;
  required: boolean;
  /**
   * Pistas para la lectura dirigida del ticket: cómo aparece impreso este dato. Si el campo sale del
   * ticket y la lectura genérica no lo trae, el motor pide al modelo SOLO estos campos.
   */
  ticketHints?: { labels: string[]; description: string };
};

export type Signal = {
  id: string;
  kind: "success" | "pending" | "already_invoiced" | "rejected" | "portal_error" | "needs_registration" | "captcha_wrong";
  /** Fragmento de texto (sin acentos ni mayúsculas importan) o expresión regular entre /…/. */
  match: string;
  /** Mensaje para la persona, en español claro. */
  message: string;
  /** Captura de referencia, p. ej. número de transacción: un grupo de captura. */
  reference?: string;
};

export type Wait = { selector?: string; text?: string; timeoutMs?: number };

export type Step =
  | { op: "goto"; url: string; until?: Wait }
  | { op: "dismiss"; selector: string; timeoutMs?: number }
  | { op: "fill"; selector: string; value: string; verify?: "exact" | "digits" | "upper"; method?: "type" | "set"; optional?: boolean }
  | { op: "select"; selector: string; value: string; optional?: boolean }
  | { op: "check"; selector: string; label: string; optional?: boolean }
  | { op: "waitFor"; until: Wait }
  | { op: "click"; selector: string; until?: Wait }
  | { op: "captcha"; image: string; input: string; submit: string; refresh?: string; until: Wait; maxAttempts?: number; length?: number }
  | { op: "checkSignals"; phase: "before" }
  | { op: "compareStored"; fields: Array<{ selector: string; value: string; label: string; mode?: "text" | "value"; join?: string[] }> }
  | { op: "chooseOption"; open: string; options: string; label: string; code?: string; verify: string }
  | { op: "expectChecked"; selector: string; label: string }
  | { op: "final"; selector: string }
  | { op: "result"; timeoutMs?: number };

export type Recipe = {
  id: string;
  version: number;
  /** Solo las recetas "approved" se usan con usuarios. Una "draft" sirve para ensayos supervisados. */
  status: "approved" | "draft";
  name: string;
  /** Marcas, dominios y RFC de emisor que llevan a este portal. */
  match: { hosts: string[]; brands: string[]; issuerRfcs: string[] };
  entryUrl: string;
  /** Hosts donde el ejecutor puede actuar. Fuera de ellos se detiene antes de escribir. */
  allowedHosts: string[];
  fields: RecipeField[];
  steps: Step[];
  signals: Signal[];
  /** Plazo para facturar, en texto para la persona y como regla para la cola. */
  deadline: { rule: "same-month" | "days"; days?: number; note: string };
  browser?: { proxy?: "residential"; proxyCountry?: string };
  /** Qué está comprobado en un portal real y qué no. Se muestra en el diagnóstico. */
  verified: { on: string; what: string[]; notVerified: string[] };
};

export type TicketData = Record<string, string | undefined>;
export type ProfileData = Record<string, string | undefined>;

export type RunMode = "rehearse" | "submit";

/** Resultado del ejecutor. `submitted` solo si se vio una señal de éxito DESPUÉS del clic final. */
export type RunOutcome = {
  status: "ready" | "submitted" | "pending" | "already_invoiced" | "rejected" | "needs_registration" | "needs_human" | "uncertain" | "failed";
  /** true si el clic final llegó a intentarse. Con true, NUNCA se reintenta automáticamente. */
  finalAttempted: boolean;
  step?: string;
  signal?: string;
  message: string;
  reference?: string;
  readBack?: Record<string, string>;
  log: Array<{ at: string; step: string; status: "ok" | "info" | "stop" | "error"; detail?: string }>;
  evidence?: { screenshot?: string; text?: string; url?: string };
};
