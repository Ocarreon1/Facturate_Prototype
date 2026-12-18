/**
 * Corre una receta completa en UNA llamada a Browserless /function (para el Worker, que no puede mantener
 * una sesión de Puppeteer abierta). El ejecutor viaja como texto; receta, valores y modo viajan en
 * `context` como datos.
 *
 * Ayuda dentro de la misma sesión (opcional, `assist`): el código pide a Factúrate leer el CAPTCHA y avisa
 * del enlace en vivo para la persona, por HTTPS con un token de un solo trabajo. Pendiente de verificar en
 * una cuenta real: que `fetch` esté disponible dentro de /function y que la llamada pueda durar lo que tarde
 * la persona (parámetro `timeout`).
 */
import { runRecipe } from "../executor.mjs";
import type { Recipe, RunMode, RunOutcome } from "../types";

export type Assist = { captchaUrl: string; humanUrl: string; token: string };

/** Código que recibe Browserless. Autocontenido: el ejecutor va incrustado como texto. */
export function functionCode() {
  // El empaquetador del Worker (esbuild con keepNames) inserta llamadas __name(fn, "nombre") dentro de las
  // funciones. En Browserless ese ayudante no existe: se define aquí como identidad.
  return `export default async ({ page, context }) => {
  const __name = (fn) => fn;
  const runRecipe = ${runRecipe.toString()};
  let cdp;
  try { cdp = await page.createCDPSession(); } catch (e) { cdp = undefined; }
  const assist = context.assist;
  const post = async (url, body) => fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + assist.token }, body: JSON.stringify(body) });
  const hooks = assist ? {
    readCaptcha: async (png, info) => { try { const r = await post(assist.captchaUrl, { png, length: info.length }); if (!r.ok) return null; const j = await r.json(); return j.text || null; } catch (e) { return null; } },
    notifyHuman: async (info) => { await post(assist.humanUrl, info); },
  } : {};
  return await runRecipe({ page, cdp, recipe: context.recipe, values: context.values, mode: context.mode, hooks });
};`;
}

export class TransportUncertain extends Error {}

export async function runViaFunction(input: { token: string; recipe: Recipe; values: Record<string, string>; mode: RunMode; assist?: Assist; timeoutMs?: number; call?: typeof fetch; origin?: string }): Promise<RunOutcome> {
  const call = input.call ?? fetch;
  const params = new URLSearchParams({ token: input.token, timeout: String(input.timeoutMs ?? 600_000) });
  if (input.recipe.browser?.proxy) { params.set("proxy", input.recipe.browser.proxy); if (input.recipe.browser.proxyCountry) params.set("proxyCountry", input.recipe.browser.proxyCountry); }
  let response: Response;
  try {
    response = await call(`${input.origin ?? "https://production-sfo.browserless.io"}/function?${params}`, {
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout((input.timeoutMs ?? 600_000) + 30_000),
      body: JSON.stringify({ code: functionCode(), context: { recipe: input.recipe, values: input.values, mode: input.mode, assist: input.assist } }),
    });
  } catch {
    // Sin respuesta: en modo submit no sabemos si hubo clic final.
    if (input.mode === "submit") throw new TransportUncertain("Se perdió la respuesta del navegador durante el envío. El resultado es incierto y no se reintentará.");
    throw new Error("No pudimos contactar al navegador en la nube. No se envió nada.");
  }
  if (!response.ok) {
    if (input.mode === "submit" && response.status >= 500) throw new TransportUncertain(`El navegador respondió HTTP ${response.status} durante el envío. El resultado es incierto y no se reintentará.`);
    throw new Error(`El navegador en la nube rechazó la ejecución (HTTP ${response.status}). No se envió nada.`);
  }
  const outcome = await response.json() as RunOutcome;
  if (!outcome || typeof outcome.status !== "string" || typeof outcome.finalAttempted !== "boolean") {
    if (input.mode === "submit") throw new TransportUncertain("La respuesta del navegador no se pudo verificar. El resultado es incierto y no se reintentará.");
    throw new Error("La respuesta del navegador no se pudo verificar.");
  }
  if (input.mode === "rehearse" && outcome.finalAttempted) throw new Error("Invariante roto: un ensayo reportó un clic final.");
  return outcome;
}
