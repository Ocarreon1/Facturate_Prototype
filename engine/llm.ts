/**
 * Una sola puerta a los modelos para el motor v2: imagen + instrucciones → JSON con esquema estricto.
 * Usa la misma cadena EXTRACTION_MODELS que la lectura de tickets ("proveedor:modelo,…"), con un reintento
 * por errores de transporte y escalamiento al siguiente modelo si la respuesta no sirve (`accept`).
 * Nunca registra claves ni contenido del documento.
 */
import { extractionChain, type ExtractionEnv, type ExtractionStep } from "../lib/server/extraction";

export type VisionRequest = {
  system: string;
  user: string;
  image: { base64: string; mime: string };
  schemaName: string;
  schema: Record<string, unknown>;
  maxTokens?: number;
};
export type VisionResult<T> = { data: T; model: string; attempts: Array<{ model: string; outcome: string }> };

class TransientError extends Error {}

async function callAnthropic(step: ExtractionStep, key: string, request: VisionRequest, call: typeof fetch) {
  const source = request.image.mime === "application/pdf"
    ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: request.image.base64 } }
    : { type: "image", source: { type: "base64", media_type: request.image.mime, data: request.image.base64 } };
  let response: Response;
  try {
    response = await call("https://api.anthropic.com/v1/messages", { method: "POST", signal: AbortSignal.timeout(60_000), headers: { "x-api-key": key, "anthropic-version": "2026-10-21", "content-type": "application/json" }, body: JSON.stringify({
      model: step.model, max_tokens: request.maxTokens ?? 1500, system: request.system,
      // Salida estructurada (output_config.format): Sonnet 5.5 rechaza tool_choice forzado (HTTP 400, 9 dic 2026).
      output_config: { format: { type: "json_schema", schema: request.schema } },
      messages: [{ role: "user", content: [source, { type: "text", text: request.user }] }],
    }) });
  } catch { throw new TransientError("timeout"); }
  if (response.status === 429 || response.status >= 500) throw new TransientError(`http ${response.status}`);
  if (!response.ok) throw new Error(`El proveedor rechazó la solicitud (HTTP ${response.status}).`);
  const raw = await response.json() as { content?: Array<{ type: string; text?: string }>; model?: string; stop_reason?: string };
  const text = raw.content?.find(item => item.type === "text")?.text;
  if (!text || raw.stop_reason === "max_tokens") throw new Error("Respuesta sin datos estructurados.");
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw new Error("Respuesta sin datos estructurados."); }
  return { data, model: raw.model ?? step.model };
}

async function callOpenAI(step: ExtractionStep, key: string, request: VisionRequest, call: typeof fetch) {
  const dataUrl = `data:${request.image.mime};base64,${request.image.base64}`;
  const source = request.image.mime === "application/pdf" ? { type: "input_file", filename: "documento.pdf", file_data: dataUrl } : { type: "input_image", image_url: dataUrl, detail: "high" };
  let response: Response;
  try {
    response = await call("https://api.openai.com/v1/responses", { method: "POST", signal: AbortSignal.timeout(60_000), headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify({
      model: step.model, store: false, max_output_tokens: request.maxTokens ?? 1500, instructions: request.system,
      input: [{ role: "user", content: [{ type: "input_text", text: request.user }, source] }],
      text: { format: { type: "json_schema", name: request.schemaName, strict: true, schema: request.schema } },
    }) });
  } catch { throw new TransientError("timeout"); }
  if (response.status === 429 || response.status >= 500) throw new TransientError(`http ${response.status}`);
  if (!response.ok) throw new Error(`El proveedor rechazó la solicitud (HTTP ${response.status}).`);
  const raw = await response.json() as { status?: string; output?: Array<{ content?: Array<{ type: string; text?: string }> }>; model?: string };
  const text = raw.output?.flatMap(item => item.content ?? []).filter(item => item.type === "output_text").map(item => item.text ?? "").join("") ?? "";
  return { data: JSON.parse(text), model: raw.model ?? step.model };
}

export async function visionJson<T>(env: ExtractionEnv, request: VisionRequest, accept: (data: unknown) => T | null, call: typeof fetch = fetch, wait = (ms: number) => new Promise(r => setTimeout(r, ms))): Promise<VisionResult<T>> {
  const steps = extractionChain(env);
  if (!steps.length) throw new Error("No hay un modelo configurado (EXTRACTION_MODELS / OPENAI_API_KEY / ANTHROPIC_API_KEY).");
  const attempts: VisionResult<T>["attempts"] = [];
  let lastError: unknown;
  for (const step of steps) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const key = step.provider === "anthropic" ? env.ANTHROPIC_API_KEY! : env.OPENAI_API_KEY!;
        const raw = step.provider === "anthropic" ? await callAnthropic(step, key, request, call) : await callOpenAI(step, key, request, call);
        const data = accept(raw.data);
        attempts.push({ model: raw.model, outcome: data === null ? "rejected" : "ok" });
        if (data !== null) return { data, model: raw.model, attempts };
        break; // respuesta inútil: siguiente modelo
      } catch (error) {
        lastError = error;
        attempts.push({ model: step.model, outcome: error instanceof TransientError ? "transient" : "error" });
        if (error instanceof TransientError && attempt === 0) { await wait(1500); continue; }
        break;
      }
    }
  }
  throw Object.assign(new Error(`Ningún modelo dio una respuesta válida${lastError instanceof Error ? ` (${lastError.message})` : ""}.`), { attempts });
}

/** Lee un CAPTCHA de texto distorsionado. Devuelve solo letras y números, o null. */
export async function readCaptcha(env: ExtractionEnv, pngBase64: string, length?: number, call: typeof fetch = fetch) {
  const result = await visionJson(env, {
    system: "Lees códigos CAPTCHA de imágenes de texto distorsionado. Responde solo con los caracteres que ves, en orden, respetando mayúsculas y minúsculas. Si no puedes leerlo con seguridad, devuelve una cadena vacía.",
    user: `Lee el código de esta imagen${length ? `; tiene ${length} caracteres` : ""}.`,
    image: { base64: pngBase64, mime: "image/png" }, schemaName: "captcha_text",
    schema: { type: "object", additionalProperties: false, required: ["text"], properties: { text: { type: "string" } } },
    maxTokens: 100,
  }, data => {
    const text = String((data as { text?: unknown })?.text ?? "").replace(/[^A-Za-z0-9]/g, "");
    return text && (!length || text.length === length) ? text : null;
  }, call);
  return result.data;
}
