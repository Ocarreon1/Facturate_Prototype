// Factúrate · explorer-kit · LOOP GUARD + COST ECONOMY (genérico, sin portales concretos).
// Funciones PURAS que endurecen el bucle de descubrimiento del explorador:
//   1) guardia de navegación: valida cada `goto` antes de ejecutarlo,
//   2) dedup de acciones: clave por control (selector/texto/url),
//   3) economía de conversación: compacta turnos pasados (solo 1 captura por turno).
// Nada aquí menciona un comercio concreto.

const NON_PAGE_EXT_RE = /\.(?:pdf|docx?|xlsx?|pptx?|zip|rar|7z|gz|tar|png|jpe?g|gif|svg|webp|bmp|ico|mp3|mp4|mov|avi|csv|txt|json|xml)$/i;

const SOCIAL_HOST_RE = /(^|\.)(facebook|twitter|instagram|whatsapp|telegram|tiktok|youtube|linkedin|snapchat|pinterest)(\.|$)/;
const SOCIAL_EXACT = new Set(["x.com", "t.co", "t.me", "wa.me"]);

const DEAD_END_KEYWORDS = ["help", "faq", "ayuda", "soporte", "encuesta", "survey", "opinion", "aviso", "redes", "social"];

const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** ¿Es un recurso que NO es una página navegable (descarga/archivo)? */
export function isNonPageResource(url) {
  try { return NON_PAGE_EXT_RE.test(new URL(String(url || "").trim()).pathname); } catch { return false; }
}

/** ¿Es un enlace sin salida (ayuda/faq/encuesta/opinión/aviso/redes o red social)? */
export function isDeadEndUrl(url) {
  let parsed;
  try { parsed = new URL(String(url || "").trim()); } catch { return false; }
  const host = norm(parsed.hostname);
  if (SOCIAL_EXACT.has(host) || SOCIAL_HOST_RE.test(host)) return true;
  const segments = norm(parsed.pathname).split(/[/?&=.-]/).filter(Boolean);
  return segments.some(seg => DEAD_END_KEYWORDS.includes(seg));
}

/** ¿El host de `url` está dentro de allowedHosts (o es subdominio de alguno)? */
export function isAllowedHost(url, allowedHosts) {
  try {
    const h = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    return (allowedHosts || []).some(a => {
      const ah = String(a).toLowerCase().replace(/^www\./, "");
      return h === ah || h.endsWith("." + ah);
    });
  } catch { return false; }
}

/**
 * Valida un `goto` del explorador. Devuelve { ok, reason }.
 * SOLO rechaza recursos no-página (.pdf/.docx/.png…) y enlaces sin salida (ayuda/encuesta/redes).
 * Un salto a OTRO host (facturación en un dominio del proveedor) es LEGÍTIMO y NO se bloquea aquí:
 * el aislamiento por dominio era la herramienta equivocada; el deambular lo frena no-progress + dedup.
 * `allowedHosts` se conserva en la firma por compatibilidad, pero ya no se usa para rechazar.
 */
export function validateGotoUrl(url, { allowedHosts = [] } = {}) {
  const s = String(url || "").trim();
  if (!s) return { ok: false, reason: "URL vacía" };
  let parsed;
  try { parsed = new URL(s); } catch { return { ok: false, reason: "URL inválida" }; }
  if (!/^https?:$/.test(parsed.protocol)) return { ok: false, reason: "protocolo no navegable" };
  if (isNonPageResource(s)) return { ok: false, reason: "recurso no-página" };
  if (isDeadEndUrl(s)) return { ok: false, reason: "enlace sin salida (ayuda/encuesta/redes)" };
  return { ok: true, reason: "" };
}

/** Clave de control para deduplicar acciones (por selector/texto/url). */
export function actionKey(a) {
  if (!a || typeof a !== "object") return "";
  switch (a.op) {
    case "fill": case "selectOption": case "click": return `${a.op}:${String(a.selector || "").trim()}`;
    case "clickText": return `clickText:${String(a.text || "").trim().toLowerCase()}`;
    case "goto": return `goto:${String(a.url || "").trim()}`;
    default: return ""; // human_captcha y otros no se deduplican por control
  }
}

/** Resumen de 1 línea de una página pasada (para economía de conversación). */
export function compactPageLine({ k, acts, url }) {
  const parts = [];
  for (const a of (acts || [])) {
    switch (a && a.op) {
      case "fill": parts.push(`filled ${a.selector || ""}`); break;
      case "clickText": parts.push(`clicked ${a.text || ""}`); break;
      case "click": parts.push(`clicked ${a.selector || ""}`); break;
      case "selectOption": parts.push(`selected ${a.selector || ""}`); break;
      case "goto": parts.push(`goto ${a.url || ""}`); break;
      case "human_captcha": parts.push("human_captcha"); break;
    }
  }
  let path = String(url || "");
  try { path = new URL(url).pathname || "/"; } catch {}
  return `page ${k}: ${parts.join(", ") || "(observado)"} -> now at ${path}`;
}

/** Quita los bloques de imagen de un contenido (los reemplaza por una nota breve). */
export function stripImages(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content;
  return content.map(b => (b && b.type === "image") ? { type: "text", text: "(imagen omitida)" } : b);
}

/**
 * Compacta la conversación ANTES de enviarla: el ÚLTIMO turno conserva todo (texto + captura);
 * los turnos de página anteriores se reducen a su resumen `_compact` (1 línea, sin captura).
 * Los mensajes cortos del sistema (push-backs) se conservan, pero sin imágenes.
 */
export function compactOutbound(messages) {
  const n = (messages || []).length;
  return (messages || []).map((m, i) => {
    if (m.role === "assistant") return { role: "assistant", content: m.content };
    if (i === n - 1) return { role: "user", content: m.content };
    if (m._compact != null) return { role: "user", content: m._compact };
    return { role: "user", content: stripImages(m.content) };
  });
}

/** Estimación de tokens de entrada (para medir economía; no es la contabilidad exacta de Anthropic). */
export function estimateInputTokens(messages) {
  let tokens = 0;
  for (const m of (messages || [])) {
    const content = Array.isArray(m.content) ? m.content : [{ type: "text", text: String(m.content ?? "") }];
    for (const b of content) {
      if (!b) continue;
      if (b.type === "image") tokens += 1600; // coste fijo representativo de una captura
      else tokens += Math.ceil(String(b.text || "").length / 4);
    }
  }
  return tokens;
}
