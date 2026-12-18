// Factúrate · explorer-kit · CAPTCHA (genérico).
// Un CAPTCHA es un PASO HUMANO. Aquí se CLASIFICA el tipo (detectCaptchaKind) y, como mucho, se
// hace UNA lectura de visión honesta (solveCaptchaImage) solo para los de imagen alfanumérica.
// NUNCA se evade reCAPTCHA/hCaptcha/Turnstile y NUNCA se reintenta: si la lectura falla o es de
// baja confianza, se entrega a la persona en la MISMA sesión viva. No depende de ningún portal.

/** Lee la imagen con visión (Haiku): UN intento honesto. Devuelve el código solo si es legible y confiable; si no, null (el llamador pasa a la persona). */
export async function solveCaptchaImage({ imageBase64, mime = "image/png", env, model = "claude-haiku-5-5" }) {
  const key = env?.ANTHROPIC_API_KEY;
  if (!key || !imageBase64) return null;
  try {
    const schema = {
      type: "object", additionalProperties: false, required: ["code", "readable", "confidence"],
      properties: { code: { type: "string" }, readable: { type: "boolean" }, confidence: { type: "number" } },
    };
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({
        model, max_tokens: 32,
        system: "Lee SOLO si puedes distinguir con seguridad los caracteres del CAPTCHA. Devuelve code (solo el texto, sin espacios), readable=false si no es legible, y confidence (0..1) = tu seguridad. Nunca adivines: si dudas, readable=false.",
        output_config: { format: { type: "json_schema", schema } },
        messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: mime, data: imageBase64 } }, { type: "text", text: "¿Cuál es el código del CAPTCHA?" }] }],
      }),
    });
    if (!r.ok) return null;
    const raw = await r.json();
    const text = raw.content?.find(c => c.type === "text")?.text;
    let parsed; try { parsed = JSON.parse(text); } catch { parsed = { code: String(text || "").trim(), readable: true, confidence: 0 }; }
    if (!captchaReadable(parsed)) return null;
    return String(parsed.code).replace(/\s+/g, "");
  } catch { return null; }
}

const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Señales de texto + DOM de la página (normalizado, sin acentos). */
function captchaSignals(state) {
  const parts = [
    state?.text,
    ...(state?.frames || []),
    ...(state?.links || []).map(l => l.href),
    ...(state?.buttons || []).map(b => b.text),
    ...(state?.clickables || []).map(c => c.text),
    ...(state?.fieldHints || []).map(h => [h.ph, h.aria, h.id, h.name, h.hint, h.cls, h.alt].join(" ")),
  ];
  return norm(parts.filter(Boolean).join(" "));
}

/** ¿Hay un campo que pide escribir un código (CAPTCHA de imagen alfanumérica)? */
function asksForCode(state) {
  const fieldSignal = (h) => norm([h.ph, h.aria, h.id, h.name, h.alt].join(" "));
  const codeField = (state?.fieldHints || []).some(h => /captcha|security code|escriba|c[oó]digo de (la imagen|seguridad)|caracteres de la imagen/.test(fieldSignal(h)));
  const text = norm(state?.text || "");
  const asks = /escriba el c[oó]digo|introduzca el c[oó]digo|ingrese el c[oó]digo|c[oó]digo de (la imagen|seguridad)|escriba los caracteres|caracteres de la imagen/.test(text);
  return codeField || asks;
}

/**
 * CLASIFICA el tipo de CAPTCHA observado (texto + DOM). Devuelve:
 *   "image-code" | "recaptcha" | "hcaptcha" | "turnstile" | "none".
 * Heurística genérica (sin nombres de portal): marcas de proveedor (iframe/script/clase),
 * badges de checkbox ("no soy un robot"/"soy humano"/"verify you are human") y campos que piden código.
 */
export function detectCaptchaKind(state) {
  const t = captchaSignals(state);
  if (/turnstile|cf-turnstile|challenges\.cloudflare\.com/.test(t)) return "turnstile";
  if (/hcaptcha|h-captcha|hcaptcha\.com|assets\.hcaptcha/.test(t)) return "hcaptcha";
  if (/recaptcha|g-recaptcha|grecaptcha|google\.com\/recaptcha/.test(t)) return "recaptcha";
  if (/no soy un robot|not a robot|i.?m not a robot/.test(t)) return "recaptcha";
  if (/soy humano|i.?am human|i.?m human/.test(t)) return "hcaptcha";
  if (/verify(ing)? you are human|verifica que eres humano|comprueba que eres humano|verifying you are human/.test(t)) return "turnstile";
  if (asksForCode(state)) return "image-code";
  return "none";
}

/** Compatibilidad: ¿hay CUALQUIER CAPTCHA? (true si no es "none"). */
export function looksLikeCaptcha(state) {
  return detectCaptchaKind(state) !== "none";
}

/** ¿El resultado de lectura es aprovechable? (código presente, legible y con confianza mínima). */
export function captchaReadable(result, { minConfidence = 0.6 } = {}) {
  const code = String(result?.code || "").replace(/\s+/g, "");
  if (!code) return false;
  if (result?.readable === false) return false;
  const conf = Number(result?.confidence);
  if (Number.isFinite(conf) && conf < minConfidence) return false;
  return true;
}

/**
 * "Descifrado asistido" honesto y acotado: clasifica el tipo y SOLO para image-code hace UNA
 * lectura de visión; si falla, o si es reCAPTCHA/hCaptcha/Turnstile, entrega a la persona
 * (handoff:"human") en la MISMA sesión viva. Nunca reintenta ni evade.
 */
export async function assistCaptchaDecipher({ state, screenshotBase64, screenshotMime, env, model }) {
  const kind = detectCaptchaKind(state);
  if (kind === "none") return { kind, solved: false, code: null, handoff: null };
  if (kind !== "image-code") {
    return { kind, solved: false, code: null, handoff: "human", reason: `CAPTCHA ${kind}: paso humano (no se evade ni se resuelve).` };
  }
  const img = screenshotBase64 || state?.screenshotBase64;
  if (!img) return { kind, solved: false, code: null, handoff: "human", reason: "CAPTCHA de imagen sin captura; paso humano." };
  const code = await solveCaptchaImage({ imageBase64: img, mime: screenshotMime || state?.screenshotMime || "image/png", env, model });
  if (!code) return { kind, solved: false, code: null, handoff: "human", reason: "Lectura del CAPTCHA falló o fue de baja confianza; paso humano (sin reintentos)." };
  return { kind, solved: true, code, handoff: null };
}
