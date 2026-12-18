/**
 * Identidad para el Worker propio: Cloudflare Access firma un JWT (encabezado Cf-Access-Jwt-Assertion) y
 * aquí se verifica la firma con las llaves públicas del equipo, la audiencia, el emisor y el vencimiento.
 * Sustituye la confianza ciega en encabezados de ChatGPT Sites, que fuera de Sites se podrían falsificar.
 */
type Jwk = JsonWebKey & { kid?: string };
const cache = new Map<string, { keys: Jwk[]; at: number }>();
const b64url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "=")), c => c.charCodeAt(0));
const json = (text: string) => JSON.parse(new TextDecoder().decode(b64url(text)));

export type AccessConfig = { teamDomain: string; audience: string };
export type Identity = { userId: string; email: string };

export class AuthError extends Error {}

async function keys(teamDomain: string, call: typeof fetch, nowMs: number) {
  const hit = cache.get(teamDomain);
  if (hit && nowMs - hit.at < 3600_000) return hit.keys;
  const response = await call(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!response.ok) throw new AuthError("No pudimos obtener las llaves de acceso.");
  const body = await response.json() as { keys?: Jwk[] };
  const found = body.keys ?? [];
  cache.set(teamDomain, { keys: found, at: nowMs });
  return found;
}

export async function verifyAccess(token: string | null, config: AccessConfig, call: typeof fetch = fetch, nowMs = Date.now()): Promise<Identity> {
  if (!token) throw new AuthError("Inicia sesión para continuar.");
  const parts = token.split(".");
  if (parts.length !== 3) throw new AuthError("Sesión inválida.");
  let header: { alg?: string; kid?: string }, payload: { aud?: string | string[]; iss?: string; exp?: number; nbf?: number; sub?: string; email?: string };
  try { header = json(parts[0]); payload = json(parts[1]); } catch { throw new AuthError("Sesión inválida."); }
  if (header.alg !== "RS256") throw new AuthError("Sesión inválida.");
  const jwk = (await keys(config.teamDomain, call, nowMs)).find(key => key.kid === header.kid);
  if (!jwk) throw new AuthError("Sesión inválida.");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!valid) throw new AuthError("Sesión inválida.");
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(config.audience)) throw new AuthError("Sesión de otra aplicación.");
  if (payload.iss !== `https://${config.teamDomain}`) throw new AuthError("Sesión de otro emisor.");
  const now = Math.floor(nowMs / 1000);
  if (!payload.exp || payload.exp < now || (payload.nbf && payload.nbf > now + 60)) throw new AuthError("La sesión venció. Vuelve a iniciar sesión.");
  if (!payload.sub || !payload.email) throw new AuthError("Sesión sin usuario.");
  return { userId: payload.sub, email: payload.email };
}

/** Token de un solo trabajo para que el navegador pida ayuda (leer CAPTCHA, avisar a la persona). */
export async function assistToken(secret: string, jobId: string, purpose: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${jobId}:${purpose}`)));
  return [...mac].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Comparación en tiempo constante. */
export function sameToken(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Alias de correo entrante de una persona: estable, no revela su id y no se puede adivinar sin el secreto. */
export async function inboundAlias(secret: string, userId: string) {
  return `f${(await assistToken(secret, userId, "inbound")).slice(0, 20)}`;
}
