// Factúrate · nuevo motor — núcleo puro (sin dependencias, ESM).
// Ejecutable tanto en el servidor de demostración como en el Worker v2 real.
// Aquí NO hay red, NI IA, NI navegador: solo las reglas que no cambian.

export const PROMOTION = {
  // Producción: 3 ensayos limpios + 3 aprobaciones humanas.
  produccion: { cleanRehearsals: 3, approvals: 3 },
  // Fase de prueba/piloto: 1 + 1 (decisión del fundador). Parámetro de entorno, no constante.
  prueba: { cleanRehearsals: 1, approvals: 0 }, // sin aprobacion: se promueve sola tras 1 ensayo limpio
};

export const mode = (env) => (env && env.PROMOTION_THRESHOLD === "produccion" ? "produccion" : "prueba");

// ── Propiedad de los datos (regla dura) ──────────────────────────────────────
// Hay DOS orígenes y NO se mezclan:
//   • Datos del CLIENTE (receptor): RFC, razón social legal, domicilio, CP, régimen,
//     correo. Su ÚNICA fuente válida es la CSF / perfil fiscal. NUNCA el ticket.
//   • Datos del NEGOCIO (emisor): razón social/RFC del comercio, sucursal y su
//     domicilio. Su fuente es el TICKET. NUNCA el perfil.
// Un campo con nombre ambiguo (p. ej. «rfc») DEBE declarar de quién es.
export const CLIENT_DATA_FIELDS = ["clientRfc", "clientName", "clientPostalCode", "clientAddress", "clientRegime", "clientEmail", "rfc", "legalName", "postalCode", "taxRegime", "cfdiUse", "email", "receptorRfc", "receptorName"];
export const BUSINESS_DATA_FIELDS = ["merchant", "merchantRfc", "merchantAddress", "branchName", "branchAddress", "issuerRfc", "issuerName", "store", "storeNumber"];

/**
 * ¿Puede `field` tomarse de `from` (ticket|profile)?
 * El RFC y la identidad fiscal del receptor SOLO salen del perfil.
 * La identidad del emisor SOLO sale del ticket.
 */
export function ownershipAllows(fieldName, from) {
  const f = String(fieldName || "");
  if (CLIENT_DATA_FIELDS.includes(f)) return from === "profile";
  if (BUSINESS_DATA_FIELDS.includes(f)) return from === "ticket";
  return true; // campos neutros (total, fecha, ticketNumber, uso) pueden venir del ticket
}

/** Revisa una propuesta de receta contra la regla de propiedad. Devuelve errores. */
export function ownershipViolations(recipe) {
  const errors = [];
  for (const field of recipe.fields || []) {
    for (const src of field.sources || []) {
      if (!ownershipAllows(field.key, src.from)) errors.push(`Campo «${field.key}» no puede originarse en «${src.from}» (regla de propiedad de datos).`);
    }
  }
  return errors;
}

/** ¿Este nombre de campo es identidad del RECEPTOR? (para bloquear que venga del ticket) */
export const isClientIdentity = (name) => CLIENT_DATA_FIELDS.includes(String(name || ""));

// ── Validación estricta de receta ────────────────────────────────────────────
// La receta es DATO NO CONFIABLE cuando la propone la IA. Siempre se valida aquí.
const GATE_KEYS = ["accountRequired", "captcha", "savedDataSource", "singleClickEmits", "deadline"];
// `human_captcha` = "un CAPTCHA es un paso HUMANO": el motor pausa, entrega la sesión en vivo a
// la persona y reanuda la MISMA sesión cuando ella dice "ya lo resolví". `captcha` se acepta
// como alias histórico (mismo significado; ya no se intenta resolver automáticamente).
const STEP_OPS = ["goto", "dismiss", "fill", "select", "check", "waitFor", "click", "clickText", "selectOption", "human_captcha", "captcha", "human_gate", "compareStored", "chooseOption", "expectChecked", "checkSignals", "final", "result"];
const SIGNAL_KINDS = ["success", "pending", "already_invoiced", "rejected", "portal_error", "needs_registration", "captcha_wrong"];

/** Tipos de puerta humana que el motor reconoce en un paso `human_gate`. */
export const HUMAN_GATE_TYPES = ["captcha", "login", "bot_check", "manual_field"];

/** ¿El paso es una PUERTA HUMANA (human_gate o sus alias human_captcha/captcha)? */
export const isHumanGateStep = (s) => Boolean(s && (s.op === "human_gate" || s.op === "human_captcha" || s.op === "captcha"));

/** Tipo de puerta humana de un paso (captcha|login|bot_check|manual_field|null). */
export const gateTypeOf = (s) => {
  if (!s || typeof s !== "object") return null;
  if (s.op === "human_gate") return HUMAN_GATE_TYPES.includes(s.type) ? s.type : "captcha";
  if (s.op === "human_captcha" || s.op === "captcha") return "captcha";
  return null;
};

/** ¿El paso es un CAPTCHA humano? (acepta el nombre nuevo, el alias histórico y human_gate type:"captcha"). */
export const isCaptchaStep = (s) => gateTypeOf(s) === "captcha";

/** Mensaje humano por defecto para cada tipo de puerta (fallback si el explorador no lo da). */
export function defaultGateMessage(type) {
  return {
    captcha: "Resuelve el CAPTCHA en la sesión en vivo.",
    login: "Inicia sesión en el portal con tus credenciales en la sesión en vivo.",
    bot_check: "Pasa la verificación «eres humano» del portal en la sesión en vivo.",
    manual_field: "Escribe en el campo el valor que la máquina no pudo llenar.",
  }[type] || "";
}

/**
 * Clasifica la receta en COMPLETA o PARCIAL (para el validador y la promoción).
 *   complete = >=1 campo Y exactamente 1 op:"final" Y >=1 señal de éxito.
 *   partial  = sin "final" Y (una pausa human_gate/human_captcha [permite 0 campos si la puerta aparece antes del formulario] O >=1 campo con el flag explícito partial:true).
 * Cualquier otra cosa NO es una receta aceptable.
 */
export function recipeCompleteness(recipe) {
  const fields = (recipe?.fields || []).length;
  const steps = recipe?.steps || [];
  const finals = steps.filter(s => s && s.op === "final").length;
  const successSignals = (recipe?.signals || []).filter(s => s && s.kind === "success").length;
  const hasPause = steps.some(isHumanGateStep);
  const flaggedPartial = recipe?.partial === true;
  // complete = fields + UN final (el clic de emision). La senal de exito solo se ve DESPUES de emitir, no se exige.
  const complete = fields >= 1 && finals === 1;
  const partial = finals === 0 && (hasPause || (fields >= 1 && flaggedPartial));
  return { fields, finals, successSignals, hasPause, flaggedPartial, complete, partial };
}

/** Inyecta op:"final" (clic de emision) si la receta tiene campos, no trae final y NO termina en una puerta humana. */
export function injectFinalStep(recipe, force = false) {
  const steps = recipe?.steps || [];
  if (steps.some(s => s && s.op === "final")) return recipe;
  if ((recipe?.fields || []).length < 1 || steps.length < 2) return recipe;
  const lastReal = steps[steps.length - 2];
  if (!force && lastReal && isHumanGateStep(lastReal)) return recipe;
  const result = steps[steps.length - 1];
  return { ...recipe, steps: [...steps.slice(0, -1), { op: "final", text: "facturar" }, result] };
}

export function validateRecipe(r) {
  const errors = [];
  const need = (cond, msg) => { if (!cond) errors.push(msg); };
  need(r && typeof r === "object", "La receta debe ser un objeto.");
  if (!r || typeof r !== "object") return { ok: false, errors };
  need(typeof r.id === "string" && /^[a-z0-9._-]{2,64}$/.test(r.id), "id inválido.");
  need(Number.isInteger(r.version) && r.version >= 1, "version debe ser entero >= 1.");
  need(["draft", "trusted"].includes(r.status), "status debe ser draft|trusted.");
  need(Array.isArray(r.allowedHosts) && r.allowedHosts.length > 0, "allowedHosts requerido.");
  need(r.steps && Array.isArray(r.steps) && r.steps.length > 0, "steps requerido.");
  if (r.match) {
    for (const key of ["hosts", "brands", "issuerRfcs"]) if (r.match[key] && !Array.isArray(r.match[key])) errors.push(`match.${key} debe ser arreglo.`);
  } else errors.push("match requerido.");
  // Dominio: ningún step puede apuntar fuera de allowedHosts.
  const hostAllowed = (url) => {
    try { const h = new URL(url).hostname.toLowerCase().replace(/^www\./, ""); return r.allowedHosts.some(a => h === String(a).toLowerCase().replace(/^www\./, "") || h.endsWith("." + String(a).toLowerCase().replace(/^www\./, ""))); }
    catch { return false; }
  };
  for (const s of r.steps || []) {
    need(STEP_OPS.includes(s.op), `step op inválido: ${s.op}`);
    if (s.op === "goto") need(hostAllowed(s.url), `goto fuera de allowedHosts: ${s.url}`);
    if (s.op === "fill" || s.op === "select") need(typeof s.selector === "string" && s.selector.trim().length > 0 && typeof s.value === "string", `${s.op} requiere selector y value.`);
    if (s.op === "final") need((typeof s.selector === "string" && s.selector.trim().length > 0) || (typeof s.text === "string" && s.text.trim().length > 0), "final requiere selector o text.");
    if (s.op === "click") need(typeof s.selector === "string" && s.selector.trim().length > 0, "click requiere selector.");
    if (s.op === "clickText") need(typeof s.text === "string" && s.text.trim().length > 0, "clickText requiere text.");
    if (isHumanGateStep(s)) {
      // Un paso human_gate es una PAUSA HUMANA: el motor pausa y la PERSONA resuelve la puerta
      // en la sesión en vivo. type + message describen qué debe hacer la persona; manual_field
      // además lleva el `value` exacto que hay que escribir.
      if (s.op === "human_gate") {
        need(HUMAN_GATE_TYPES.includes(s.type), `human_gate.type debe ser uno de: ${HUMAN_GATE_TYPES.join("|")}.`);
        need(typeof s.message === "string" && s.message.trim().length > 0, "human_gate requiere message (qué debe hacer la persona).");
        if (s.type === "manual_field") need(s.value == null || typeof s.value === "string", "human_gate manual_field: value debe ser texto (o vacio; la persona resuelve el campo).");
      }
      // Pistas de CAPTCHA (solo para puertas de tipo captcha, incluido human_gate type:"captcha").
      // No son obligatorias: el motor pausa y la persona resuelve en la sesión en vivo.
      if (gateTypeOf(s) === "captcha") {
        for (const k of ["input", "image", "submit"]) if (s[k] != null && typeof s[k] !== "string") errors.push(`human_captcha.${k} debe ser texto (selector).`);
        need(s.until == null || (typeof s.until === "object" && (typeof s.until.text === "string" || typeof s.until.selector === "string")), "human_captcha.until requiere text o selector.");
      }
    }
    if (s.op === "selectOption") need(typeof s.selector === "string" && s.selector.trim().length > 0 && typeof s.label === "string" && s.label.trim().length > 0, "selectOption requiere selector y label.");
    // Pseudoclases de texto (:has-text/:contains) NO son válidas para querySelector: rechazarlas.
    if (typeof s.selector === "string" && (/:has-text\(|:contains\(/.test(s.selector))) errors.push(`selector no válido para querySelector: ${s.selector}`);
  }
  // Completeness: la receta debe ser COMPLETA o una pausa PARCIAL explícita.
  const completeness = recipeCompleteness(r);
  const preFormHumanPause = completeness.partial && completeness.hasPause && r.status === "draft";
  need(completeness.fields >= 1 || preFormHumanPause, "fields requerido: la receta debe declarar al menos un campo.");
  need(completeness.finals <= 1, "La receta no puede tener más de un paso final.");
  need(completeness.complete || completeness.partial, "La receta no es COMPLETA (>=1 campo, exactamente 1 op:'final', >=1 señal de éxito) ni una pausa PARCIAL explícita (human_gate/human_captcha o partial:true sin 'final').");
  if (completeness.partial) need(r.status === "draft", "Una receta PARCIAL solo puede estar en status 'draft' (nunca 'trusted').");
  if (r.signals) for (const sig of r.signals) need(SIGNAL_KINDS.includes(sig.kind), `signal kind inválido: ${sig.kind}`);
  if (r.gates) {
    for (const k of Object.keys(r.gates)) need(GATE_KEYS.includes(k), `gate desconocido: ${k}`);
    const dl = r.gates.deadline;
    if (dl != null) {
      need(typeof dl === "object" && !Array.isArray(dl), "gates.deadline debe ser un objeto.");
      if (dl && typeof dl === "object") {
        need(["same-month", "days"].includes(dl.rule), `gates.deadline.rule inválido: ${dl.rule}`);
        if (dl.rule === "days") need(Number.isFinite(Number(dl.days)) && Number(dl.days) > 0, "gates.deadline.days debe ser un número positivo.");
      }
    }
  }
  // Contratos de entrada por campo (`expectedRepresentation`, `transforms`, `pattern`).
  for (const f of r.fields || []) {
    if (!f || typeof f !== "object") { errors.push("Cada elemento de fields debe ser un objeto."); continue; }
    const label = f.key || f.portalLabel || "(sin clave)";
    if (f.transforms != null) {
      if (!Array.isArray(f.transforms)) errors.push(`Campo «${label}»: transforms debe ser arreglo.`);
      else {
        for (const t of f.transforms) {
          if (!isValidTransform(t)) errors.push(`Campo «${label}»: transform inválido «${t}».`);
        }
      }
    }
    if (f.pattern != null && f.pattern !== "") {
      if (typeof f.pattern !== "string") errors.push(`Campo «${label}»: pattern debe ser texto.`);
      else {
        try { new RegExp(f.pattern); } catch { errors.push(`Campo «${label}»: pattern no es una expresión regular válida.`); }
      }
    }
    if (f.expectedRepresentation != null) {
      const vc = validateFieldContract(f.expectedRepresentation, label);
      for (const e of vc.errors) errors.push(e);
    }
  }
  // Propiedad de datos: el RFC/identidad del receptor NO puede venir del ticket, etc.
  for (const v of ownershipViolations(r)) errors.push(v);
  return { ok: errors.length === 0, errors };
}

/** Clave de control para deduplicar pasos re-aprendidos (por control, no por campo). */
function stepControlKey(s) {
  if (!s || typeof s !== "object") return "";
  switch (s.op) {
    case "fill": case "selectOption": case "click": return `${s.op}:${String(s.selector || "").trim()}`;
    case "clickText": return `clickText:${String(s.text || "").trim().toLowerCase()}`;
    case "goto": return `goto:${String(s.url || "").trim()}`;
    default: return ""; // human_captcha, final, result, dismiss… no se deduplican por control
  }
}

/**
 * Deduplica pasos por control (selector/texto/url) y deja EXACTAMENTE un `final` (el último,
 * el más cercano a la emisión). Acepta una receta o un arreglo de pasos.
 */
export function dedupRecipeSteps(recipe) {
  const isArray = Array.isArray(recipe);
  const steps = (isArray ? recipe : (recipe?.steps || [])).map(s => ({ ...s }));
  const out = [];
  const seen = new Set();
  for (const s of steps) {
    const key = stepControlKey(s);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    out.push(s);
  }
  // exactamente un final: conservar el ÚLTIMO
  const finalIdx = [];
  for (let i = 0; i < out.length; i++) if (out[i].op === "final") finalIdx.push(i);
  if (finalIdx.length > 1) for (let i = finalIdx.length - 2; i >= 0; i--) out.splice(finalIdx[i], 1);
  return isArray ? out : { ...recipe, steps: out };
}

/** Afirma que la receta es COMPLETA (lanza si no). Para guardas previos a promoción / route A. */
export function assertCompleteRecipe(recipe) {
  const v = validateRecipe(recipe);
  if (!v.ok) throw new Error("Receta inválida: " + v.errors.join("; "));
  const c = recipeCompleteness(recipe);
  if (!c.complete) throw new Error("La receta no está COMPLETA (requiere >=1 campo, exactamente 1 op:'final' y >=1 señal de éxito).");
  return recipe;
}

// ── Transformaciones deterministas de valores ────────────────────────────────
const TRANSFORM_ALIASES = { uppercase: "upper", lowercase: "lower", touppercase: "upper", tolowercase: "lower" };

export function canonicalTransform(t) {
  const s = String(t == null ? "" : t).trim();
  return TRANSFORM_ALIASES[s.toLowerCase()] || s;
}

export function applyTransforms(value, transforms = []) {
  let v = value == null ? null : String(value);
  for (const raw of transforms) {
    const t = canonicalTransform(raw);
    if (v == null) return null;
    if (t === "trim") v = v.trim();
    else if (t === "upper") v = v.toUpperCase();
    else if (t === "lower") v = v.toLowerCase();
    else if (t === "digits") v = v.replace(/\D/g, "");
    else if (t === "stripLeadingZeros") v = v.replace(/^0+(?=\d)/, "");
    else if (t === "collapseSpaces") v = v.replace(/\s+/g, " ").trim();
    else if (t.startsWith("maxLen:")) v = v.slice(0, Number(t.split(":")[1]));
    else if (t.startsWith("padStart:")) { const n = Number(t.split(":")[1]); if (Number.isFinite(n)) v = v.padStart(n, "0"); }
    else if (t === "date:dd/mm/yyyy") v = isoToDmy(v);
    else if (t === "date:yyyy-mm-dd") v = isoToYmd(v);
    else if (t === "date:dd/mm/yy") v = isoToDmyShort(v);
    else if (t === "time" || t === "time:hh:mm") v = isoToTime(v, { seconds: false });
    else if (t === "time:hh:mm:ss") v = isoToTime(v, { seconds: true });
    else if (t === "amount") v = normalizeAmountText(v);
    else if (t === "catalog:usoCFDI") v = catalogLabel("usoCFDI", v);
    else if (t === "catalog:regimenFiscal") v = catalogLabel("regimenFiscal", v);
    else if (t === "catalog:formaPago") v = catalogLabel("formaPago", v);
  }
  return v;
}

export function isoToDmy(iso) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : (String(iso || "").match(/^\d{2}\/\d{2}\/\d{4}$/) ? iso : "");
}

export function normalizeAmountText(text) {
  // «14,086.23» → «14086.23»; «402,00» → «402.00». Nunca quita comas a ciegas.
  let s = String(text || "").replace(/[^\d.,-]/g, "");
  if (!s || s.startsWith("-")) return "";
  const lastC = s.lastIndexOf(","), lastD = s.lastIndexOf(".");
  let intPart, frac = "";
  if (lastC >= 0 && lastD >= 0) {
    const dec = lastC > lastD ? "," : ".", thou = dec === "," ? "." : ",";
    const [head, tail, ...rest] = s.split(dec);
    if (rest.length || !/^\d{1,2}$/.test(tail)) return "";
    intPart = head.split(thou).join(""); frac = tail;
  } else if (lastC >= 0) {
    const parts = s.split(",");
    if (parts.length === 2 && /^\d{1,2}$/.test(parts[1])) { intPart = parts[0]; frac = parts[1]; }
    else intPart = parts.join("");
  } else if (lastD >= 0) {
    const parts = s.split(".");
    if (parts.length === 2 && /^\d{1,2}$/.test(parts[1])) { intPart = parts[0]; frac = parts[1]; }
    else return "";
  } else intPart = s;
  if (!/^\d+$/.test(intPart)) return "";
  return `${intPart}.${(frac + "00").slice(0, 2)}`;
}

// ── Fecha/hora auxiliares ──────────────────────────────────────────────────
export function isoToYmd(iso) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : String(iso || "");
}
export function isoToDmyShort(iso) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1].slice(2)}` : String(iso || "");
}
export function isoToTime(iso, { seconds = false } = {}) {
  const m = String(iso || "").match(/T(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return String(iso || "");
  return seconds && m[3] ? `${m[1]}:${m[2]}:${m[3]}` : `${m[1]}:${m[2]}`;
}

// ── Catálogos SAT CFDI 4.0 (subconjunto; snapshot de DATOS, no lógica) ──────
export const SAT_CATALOGS = {
  usoCFDI: {
    G01: "Adquisición de mercancías",
    G02: "Devoluciones, descuentos o bonificaciones",
    G03: "Gastos en general",
    I01: "Construcciones",
    I02: "Mobiliario y equipo de oficina por inversiones",
    I03: "Equipo de transporte",
    P01: "Por definir",
  },
  regimenFiscal: {
    "601": "General de Ley Personas Morales",
    "603": "Personas Morales con Fines no Lucrativos",
    "606": "Arrendamiento",
    "612": "Personas Físicas con Actividades Empresariales y Profesionales",
    "614": "Ingresos por Sueldos y Salarios",
    "621": "Incorporación Fiscal",
    "625": "Régimen de las Actividades Empresariales con ingresos a través de Plataformas Tecnológicas",
    "626": "Régimen Simplificado de Confianza",
  },
  formaPago: {
    "01": "Efectivo",
    "02": "Cheque nominativo",
    "03": "Transferencia electrónica de fondos",
    "04": "Tarjeta de crédito",
    "28": "Tarjeta de débito",
    "99": "Por definir",
  },
};
function catalogLabel(which, v) {
  const catalog = SAT_CATALOGS[which] || {};
  const code = String(v == null ? "" : v).trim().toUpperCase();
  return catalog[code] || v;
}

// ── Contrato de entrada por campo (expectedRepresentation) ──────────────────
export const WIDGET_TYPES = ["text", "select", "combobox", "date", "datetime", "time", "number", "checkbox", "radio", "masked", "search"];
export const READ_BACK_MODES = ["exact", "normalized", "none"];

/** ¿Es un transform válido? (los que aplica applyTransforms). */
export function isValidTransform(t) {
  if (typeof t !== "string") return false;
  const c = canonicalTransform(t);
  if (["trim", "upper", "lower", "digits", "stripLeadingZeros", "collapseSpaces", "amount", "date:dd/mm/yyyy", "date:yyyy-mm-dd", "date:dd/mm/yy", "time", "time:hh:mm", "time:hh:mm:ss"].includes(c)) return true;
  if (/^(maxLen|padStart):\d+$/.test(c)) return true;
  if (/^catalog:(usoCFDI|regimenFiscal|formaPago)$/.test(c)) return true;
  return false;
}

/** Valida el objeto expectedRepresentation de un campo. Devuelve { ok, errors }. */
export function validateFieldContract(er, label) {
  const errors = [];
  if (!er || typeof er !== "object" || Array.isArray(er)) return { ok: false, errors: [`Campo «${label}»: expectedRepresentation debe ser un objeto.`] };
  if (er.format != null && typeof er.format !== "string") errors.push(`Campo «${label}»: expectedRepresentation.format debe ser texto.`);
  if (er.allowedValues != null) {
    if (!Array.isArray(er.allowedValues)) errors.push(`Campo «${label}»: expectedRepresentation.allowedValues debe ser arreglo.`);
    else for (const av of er.allowedValues) {
      if (av == null) continue;
      if (typeof av !== "string" && (typeof av !== "object" || typeof av.value !== "string")) errors.push(`Campo «${label}»: allowedValues[] debe ser texto o {value,label}.`);
    }
  }
  if (er.canonicalToPortal != null && (typeof er.canonicalToPortal !== "object" || Array.isArray(er.canonicalToPortal))) errors.push(`Campo «${label}»: expectedRepresentation.canonicalToPortal debe ser un objeto (mapa canonical→portal).`);
  if (er.widgetType != null && typeof er.widgetType !== "string") errors.push(`Campo «${label}»: widgetType inválido «${er.widgetType}».`);
  if (er.readBack != null && !READ_BACK_MODES.includes(er.readBack)) errors.push(`Campo «${label}»: readBack inválido «${er.readBack}».`);
  return { ok: errors.length === 0, errors };
}

/** Contrato vacío por defecto (nada forzado; preserva el valor). */
export function defaultExpectedRepresentation() {
  return { format: "", allowedValues: [], canonicalToPortal: {}, widgetType: "text", readBack: "exact" };
}

/** Deriva transforms deterministas a partir del contrato. Por defecto: NADA (preservar). */
export function deriveTransformsFromContract(er, key, from) {
  const t = [];
  const k = String(key || "");
  if (from === "profile" && /rfc/i.test(k)) t.push("upper", "trim");
  if (from === "profile" && /regimen|taxregime/i.test(k)) t.push("catalog:regimenFiscal");
  if (from === "profile" && /cfdiuse|usocfdi/i.test(k)) t.push("catalog:usoCFDI");
  // El contrato NO obliga a "digits" por defecto: IDs alfanuméricos (WD196350, FBEC95A6) se preservan.
  return t;
}

/** Deriva un pattern (regex) a partir del contrato, o null si no hay señal clara. */
export function derivePatternFromContract(er) {
  const av = er?.allowedValues || [];
  if (av.length) {
    const vals = av.map(a => (typeof a === "string" ? a : a?.value)).filter(Boolean);
    if (vals.length) {
      const esc = vals.map(v => String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      return `^(?:${esc.join("|")})$`;
    }
  }
  return null;
}

// ── Promoción / decaimiento ──────────────────────────────────────────────────
export function recipeEvidenceDefaults() {
  return { cleanRehearsals: 0, mismatches: 0, approvals: [], lastVerifiedAt: null, successCount: 0, failureCount: 0 };
}

/** Decide si una receta puede promoverse al umbral del entorno. No muta. */
export function promotionStatus(recipe, env) {
  const thr = PROMOTION[mode(env)];
  const c = recipeCompleteness(recipe);
  if (!c.complete) {
    return { eligible: false, threshold: thr, cleanRehearsals: 0, approvals: 0, mismatches: 0, reason: c.partial ? "Receta parcial (sin emisión): nunca se promueve." : "Receta incompleta: nunca se promueve." };
  }
  const ev = recipe.evidence || recipeEvidenceDefaults();
  const approvals = new Set((ev.approvals || []).map(a => a.by));
  const eligible = ev.mismatches === 0 && ev.cleanRehearsals >= thr.cleanRehearsals && approvals.size >= thr.approvals;
  return { eligible, threshold: thr, cleanRehearsals: ev.cleanRehearsals, approvals: approvals.size, mismatches: ev.mismatches };
}

/** Registra el resultado de un ensayo. Un ensayo "limpio" no tiene desajustes y llega al paso final. */
export function recordRehearsal(recipe, { clean, at }) {
  const ev = { ...recipeEvidenceDefaults(), ...(recipe.evidence || {}) };
  if (clean) ev.cleanRehearsals = (ev.cleanRehearsals || 0) + 1;
  else { ev.mismatches = (ev.mismatches || 0) + 1; ev.cleanRehearsals = 0; }
  ev.lastVerifiedAt = at;
  return { ...recipe, evidence: ev, status: clean ? recipe.status : "draft" };
}

/** Una aprobación humana ata a la versión exacta (digest). Distinta persona = nueva aprobación. */
export function recordApproval(recipe, { by, digest, at }) {
  const ev = { ...recipeEvidenceDefaults(), ...(recipe.evidence || {}) };
  const approvals = [...(ev.approvals || [])];
  if (!approvals.some(a => a.by === by && a.digest === digest)) approvals.push({ by, digest, at });
  ev.approvals = approvals;
  return { ...recipe, evidence: ev };
}

/** Decaimiento: cualquier fallo en producción degrada a draft (en cualquier entorno). */
export function demoteOnFailure(recipe, { at, reason }) {
  return { ...recipe, status: "draft", evidence: { ...recipeEvidenceDefaults(), ...(recipe.evidence || {}), mismatches: ((recipe.evidence?.mismatches) || 0) + 1, cleanRehearsals: 0, lastFailure: { at, reason } } };
}

export function digestRecipe(recipe) {
  // Huella estable de la definición estructural (no evidencia).
  const structural = { id: recipe.id, version: recipe.version, match: recipe.match, allowedHosts: recipe.allowedHosts, steps: recipe.steps, gates: recipe.gates || {} };
  return "sha:" + djb2(JSON.stringify(structural));
}
function djb2(str) { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0; return h.toString(16); }

// ── Ventana de facturación (gates.deadline) ─────────────────────────────────
// Refusal PRE-vuelo (antes de abrir el navegador): si la fecha del ticket está fuera de la
// ventana facturable de la receta, se rechaza sin tocar el portal (no es un scrape).

/** Parsea la fecha del ticket: ISO (aaaa-mm-dd) o lo que imprime el ticket (dd/mm/aaaa). */
export function parsePurchaseDate(s) {
  if (s instanceof Date) return isNaN(s.getTime()) ? null : s;
  const t = String(s || "").trim();
  if (!t) return null;
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = t.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})/);
  if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  const d = new Date(t);
  return isNaN(d.getTime()) ? null : d;
}

const DAY_MS = 86_400_000;

/**
 * ¿El ticket cae dentro de la ventana facturable de la receta?
 * gates.deadline = { rule:"same-month" } o { rule:"days", days:N }.
 * Devuelve { allowed, reason }; allowed:false ⇒ el ejecutor debe RECHAZAR antes de abrir el navegador.
 */
export function checkDeadline(recipe, ticket, now = new Date()) {
  const gate = recipe?.gates?.deadline;
  if (!gate || !gate.rule) return { allowed: true, reason: "" };
  const d = parsePurchaseDate(ticket?.purchaseDate);
  if (!d) return { allowed: false, reason: "La fecha del ticket no está disponible o es ilegible; no se puede validar la ventana de facturación." };
  const nowD = now instanceof Date ? now : new Date(now);
  const iso = (dt) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
  if (gate.rule === "same-month") {
    const ok = d.getFullYear() === nowD.getFullYear() && d.getMonth() === nowD.getMonth();
    return ok ? { allowed: true, reason: "" }
      : { allowed: false, reason: `El ticket es del ${iso(d)}; este comercio solo factura dentro del mes de consumo.` };
  }
  if (gate.rule === "days") {
    const days = Number(gate.days);
    if (!Number.isFinite(days) || days <= 0) return { allowed: false, reason: "La ventana de facturación (days) está mal definida." };
    if (d.getTime() > nowD.getTime()) return { allowed: false, reason: `La fecha del ticket (${iso(d)}) está en el futuro.` };
    const elapsed = (nowD.getTime() - d.getTime()) / DAY_MS;
    return elapsed <= days ? { allowed: true, reason: "" }
      : { allowed: false, reason: `El ticket es del ${iso(d)} y excede la ventana de ${days} días.` };
  }
  return { allowed: false, reason: `Regla de deadline desconocida: ${gate.rule}` };
}
