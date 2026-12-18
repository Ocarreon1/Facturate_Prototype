/**
 * Worker propio del motor v2 (Cloudflare Workers, fuera de ChatGPT Sites).
 *
 *  fetch      API para la app: perfil, subir ticket, ver un trabajo, autorizar el envío; y las rutas de
 *             ayuda que usa el navegador (leer CAPTCHA, avisar a la persona) con token de un solo trabajo.
 *  queue      Procesa cada paso fuera de la petición del usuario: lectura → ensayo o envío. Cerrar la app
 *             no detiene nada. Un mensaje repetido no repite un envío (reserva + versión).
 *  scheduled  Cada pocos minutos: reservas sin resultado → «uncertain»; trabajos olvidados → de nuevo a la cola.
 *  email      Facturas que llegan al alias de cada persona → se validan y se concilian con su solicitud.
 */
import PostalMime from "postal-mime";
import { validateFile, sha256, validateFiscal } from "../../lib/server/core";
import { extractionValues } from "../../lib/server/core";
import { readTicket } from "../extract";
import { readCaptcha } from "../llm";
import { RECIPES } from "../registry";
import { afterReading, applyOutcome, authorize, invoiceReceived, JobError, newJob, recoverStuck, reserveSubmit, startRehearsal, valuesDigest, type Job } from "../jobs";
import { runViaFunction, TransportUncertain } from "../transport/function";
import type { RunOutcome } from "../types";
import { assistToken, AuthError, inboundAlias, sameToken, verifyAccess, type Identity } from "./auth";
import { matchInvoice, readInvoice } from "./inbound";
import { D1Store } from "./store";

/** Tipos mínimos de Cloudflare Queues/Cron (el repositorio no trae @cloudflare/workers-types completos). */
type Queue<T> = { send(message: T): Promise<void> };
type MessageBatch<T> = { messages: Array<{ body: T; ack(): void; retry(options?: { delaySeconds?: number }): void }> };
type ScheduledEvent = { cron: string; scheduledTime: number };

export interface EngineEnv {
  DB: D1Database;
  FILES: R2Bucket;
  JOBS: Queue<JobMessage>;
  BROWSERLESS_TOKEN?: string;
  ANTHROPIC_API_KEY?: string;
  OPENAI_API_KEY?: string;
  OPENAI_MODEL?: string;
  EXTRACTION_MODELS?: string;
  /** Dominio del equipo de Cloudflare Access, p. ej. facturate.cloudflareaccess.com, y su audiencia (AUD). */
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  /** Solo para desarrollo local con wrangler dev: usuario fijo. Nunca en producción. */
  DEV_USER?: string;
  /** Secreto para tokens de ayuda y alias de correo (≥ 32 caracteres). */
  ENGINE_SECRET: string;
  /** Origen público del Worker (para que el navegador remoto pida ayuda). */
  PUBLIC_ORIGIN: string;
  /** Dominio del correo entrante, p. ej. in.facturate.mx. */
  INBOUND_DOMAIN?: string;
}
export type JobMessage = { jobId: string; action: "read" | "rehearse" | "submit" };
export type Deps = { call?: typeof fetch; now?: () => number };

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
const iso = (deps: Deps) => new Date((deps.now ?? Date.now)()).toISOString();
const PUBLIC_JOB = (job: Job) => ({ id: job.id, state: job.state, message: job.message, recipeId: job.recipeId, reference: job.reference, invoiceUuid: job.invoiceUuid, values: job.values, attempts: job.attempts.map(({ at, mode, status, message }) => ({ at, mode, status, message })), updatedAt: job.updatedAt });

async function identity(request: Request, env: EngineEnv, deps: Deps): Promise<Identity> {
  if (env.DEV_USER && new URL(request.url).hostname === "localhost") return { userId: env.DEV_USER, email: `${env.DEV_USER}@example.invalid` };
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) throw new AuthError("El acceso no está configurado.");
  return verifyAccess(request.headers.get("cf-access-jwt-assertion"), { teamDomain: env.ACCESS_TEAM_DOMAIN, audience: env.ACCESS_AUD }, deps.call ?? fetch, (deps.now ?? Date.now)());
}

export async function handleFetch(request: Request, env: EngineEnv, deps: Deps = {}): Promise<Response> {
  const url = new URL(request.url), path = url.pathname.split("/").filter(Boolean), store = new D1Store(env.DB);
  try {
    // Rutas que llama el navegador remoto con el token de su trabajo (sin sesión de usuario).
    if (path[0] === "v2" && path[1] === "assist" && path[2] && request.method === "POST") {
      const job = await store.getJob(path[2]);
      const purpose = path[3] === "captcha" ? "captcha" : path[3] === "human" ? "human" : null;
      if (!job || !purpose) return json({ error: "No encontrado." }, 404);
      const expected = await assistToken(env.ENGINE_SECRET, job.id, "assist");
      if (!sameToken((request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, ""), expected)) return json({ error: "No autorizado." }, 401);
      if (!["rehearsing", "submitting"].includes(job.state)) return json({ error: "El trabajo no está en curso." }, 409);
      const body = await request.json() as { png?: string; length?: number; liveURL?: string; reason?: string };
      if (purpose === "captcha") {
        if (typeof body.png !== "string" || body.png.length > 2_000_000) return json({ error: "Imagen inválida." }, 400);
        const text = await readCaptcha(env, body.png, typeof body.length === "number" ? body.length : undefined, deps.call ?? fetch).catch(() => null);
        await store.event(job.userId, job.id, "captcha_read", { ok: Boolean(text) });
        return json({ text });
      }
      if (typeof body.liveURL !== "string" || !/^https:\/\/([a-z0-9-]+\.)*browserless\.io\//.test(body.liveURL)) return json({ error: "Enlace inválido." }, 400);
      await store.event(job.userId, job.id, "needs_human", { liveURL: body.liveURL, reason: String(body.reason ?? "").slice(0, 300) });
      return json({ ok: true });
    }

    const user = await identity(request, env, deps);
    if (request.method !== "GET" && request.headers.get("origin") && request.headers.get("origin") !== url.origin) return json({ error: "Origen no permitido." }, 403);

    if (path[0] === "v2" && path[1] === "profile") {
      if (request.method === "GET") return json(await store.getProfile(user.userId));
      if (request.method === "PUT") {
        const body = await request.json() as { profile: Record<string, string>; standingAuthorization?: boolean };
        const profile = validateFiscal(body.profile, true) as unknown as Record<string, string>;
        const alias = await inboundAlias(env.ENGINE_SECRET, user.userId);
        await store.putProfile(user.userId, profile, alias, Boolean(body.standingAuthorization));
        return json({ ok: true, inboundAddress: env.INBOUND_DOMAIN ? `${alias}@${env.INBOUND_DOMAIN}` : null });
      }
    }

    if (path[0] === "v2" && path[1] === "tickets" && request.method === "POST") {
      if (!(await store.getProfile(user.userId))) return json({ error: "Primero guarda tu perfil fiscal." }, 409);
      const form = await request.formData();
      const file = form.get("file");
      if (!file || typeof file === "string") return json({ error: "Falta el archivo del ticket." }, 400);
      const bytes = new Uint8Array(await (file as File).arrayBuffer());
      if (bytes.length > 5 * 1024 * 1024) return json({ error: "El archivo excede 5 MB." }, 413);
      const check = validateFile(bytes, (file as File).name, (file as File).type, "ticket");
      const hash = await sha256(bytes), fileId = crypto.randomUUID(), objectKey = `engine/${user.userId}/${fileId}`;
      const saved = await store.putFile({ id: fileId, userId: user.userId, objectKey, mime: check.mime, sha256: hash, kind: "ticket" });
      if (saved.duplicate) return json({ error: "Este ticket ya se subió.", fileId: saved.id }, 409);
      await env.FILES.put(objectKey, bytes, { httpMetadata: { contentType: check.mime } });
      const job: Job = { ...newJob({ id: crypto.randomUUID(), userId: user.userId, ticketId: fileId, at: iso(deps) }), fileId };
      await store.createJob(job);
      await env.JOBS.send({ jobId: job.id, action: "read" });
      return json({ jobId: job.id }, 202);
    }

    if (path[0] === "v2" && path[1] === "jobs" && path[2]) {
      const job = await store.getJob(path[2], user.userId);
      if (!job) return json({ error: "No encontrado." }, 404);
      if (request.method === "GET" && !path[3]) return json({ job: PUBLIC_JOB(job), events: await store.events(user.userId, job.id) });
      if (request.method === "POST" && path[3] === "authorize") {
        // La persona autoriza EXACTAMENTE los valores que vio (huella); si cambian, hay que autorizar de nuevo.
        const body = await request.json() as { digest?: string };
        if (!job.values || !job.recipeId) return json({ error: "Este ticket todavía no está listo para enviarse." }, 409);
        const digest = await valuesDigest(job.recipeId, job.recipeVersion ?? 0, job.values);
        if (body.digest !== digest) return json({ error: "Los datos cambiaron. Revisa y autoriza de nuevo.", digest }, 409);
        const next = authorize(job, { at: iso(deps), by: user.userId, scope: "single", ticketDigest: digest }, iso(deps));
        await store.saveJob(next, job.version);
        await env.JOBS.send({ jobId: job.id, action: "submit" });
        return json({ ok: true, job: PUBLIC_JOB(next) });
      }
      if (request.method === "GET" && path[3] === "digest" && job.values && job.recipeId) return json({ digest: await valuesDigest(job.recipeId, job.recipeVersion ?? 0, job.values), values: job.values });
    }
    return json({ error: "No encontrado." }, 404);
  } catch (error) {
    if (error instanceof AuthError) return json({ error: error.message }, 401);
    if (error instanceof JobError) return json({ error: error.message, code: error.code }, 409);
    const status = (error as { status?: number }).status;
    if (status && status < 500) return json({ error: (error as Error).message, code: (error as { code?: string }).code }, status);
    return json({ error: "Error interno. No se envió nada." }, 500);
  }
}

/** Un paso de un trabajo. Idempotente: un mensaje repetido o tardío no repite un envío. */
export async function processMessage(message: JobMessage, env: EngineEnv, deps: Deps = {}) {
  const store = new D1Store(env.DB), call = deps.call ?? fetch;
  const job = await store.getJob(message.jobId);
  if (!job) return;
  const recipe = RECIPES.find(item => item.id === job.recipeId);
  const assist = async () => ({ captchaUrl: `${env.PUBLIC_ORIGIN}/v2/assist/${job.id}/captcha`, humanUrl: `${env.PUBLIC_ORIGIN}/v2/assist/${job.id}/human`, token: await assistToken(env.ENGINE_SECRET, job.id, "assist") });

  if (message.action === "read") {
    if (job.state !== "received") return;
    const profile = await store.getProfile(job.userId), file = job.fileId ? await store.getFile(job.fileId, job.userId) : null;
    const object = file ? await env.FILES.get(file.objectKey) : null;
    if (!profile || !file || !object) { await store.saveJob({ ...job, state: "failed", version: job.version + 1, message: "No encontramos el ticket o el perfil.", updatedAt: iso(deps) }, job.version); return; }
    const reading = await readTicket(env, { bytes: new Uint8Array(await object.arrayBuffer()), mime: file.mime }, profile.data, { call });
    let next = afterReading(job, { recipeId: reading.match?.recipe.id, recipeVersion: reading.match?.recipe.version, values: reading.values?.values, missing: reading.values?.missing.map(item => item.portalLabel), ticket: extractionValues(reading.fields) }, iso(deps));
    await store.event(job.userId, job.id, "read", { models: reading.models, recipe: reading.match?.recipe.id, missing: reading.values?.missing.map(item => item.key) ?? [] });
    if (next.state === "queued" && profile.standing && next.values && next.recipeId) {
      // Autorización permanente de la persona (opt-in): se envía sin pedir confirmación por ticket.
      const digest = await valuesDigest(next.recipeId, next.recipeVersion ?? 0, next.values);
      next = authorize(next, { at: iso(deps), by: "standing", scope: "standing", ticketDigest: digest }, iso(deps));
      await store.saveJob(next, job.version);
      await env.JOBS.send({ jobId: job.id, action: "submit" });
      return;
    }
    await store.saveJob(next, job.version);
    if (next.state === "queued") await env.JOBS.send({ jobId: job.id, action: "rehearse" });
    return;
  }

  if (!recipe || !job.values || !env.BROWSERLESS_TOKEN) return;

  if (message.action === "rehearse") {
    let running: Job;
    try { running = await store.saveJob(startRehearsal(job, iso(deps)), job.version); } catch { return; }
    let outcome: RunOutcome;
    try { outcome = await runViaFunction({ token: env.BROWSERLESS_TOKEN, recipe, values: job.values, mode: "rehearse", assist: await assist(), call }); }
    catch (error) { outcome = { status: "failed", finalAttempted: false, message: (error as Error).message, log: [] }; }
    await store.saveJob(applyOutcome(running, "rehearse", outcome, iso(deps)), running.version);
    await store.event(job.userId, job.id, "rehearsal", { status: outcome.status, step: outcome.step });
    return;
  }

  if (message.action === "submit") {
    const digest = await valuesDigest(recipe.id, recipe.version, job.values);
    let reserved: Job;
    // La reserva se GUARDA antes de abrir el navegador. Si ya existe (mensaje repetido), no se hace nada.
    try { reserved = await store.saveJob(reserveSubmit(job, digest, iso(deps)), job.version); }
    catch (error) { await store.event(job.userId, job.id, "submit_skipped", { reason: error instanceof JobError ? error.code : "ERROR" }); return; }
    let outcome: RunOutcome;
    try { outcome = await runViaFunction({ token: env.BROWSERLESS_TOKEN, recipe, values: job.values, mode: "submit", assist: await assist(), call }); }
    catch (error) {
      outcome = error instanceof TransportUncertain
        ? { status: "uncertain", finalAttempted: true, message: error.message, log: [] }
        : { status: "failed", finalAttempted: false, message: (error as Error).message, log: [] };
    }
    await store.saveJob(applyOutcome(reserved, "submit", outcome, iso(deps)), reserved.version);
    await store.event(job.userId, job.id, "submit", { status: outcome.status, finalAttempted: outcome.finalAttempted, reference: outcome.reference });
  }
}

/** Recuperación periódica: nada queda atorado en silencio. */
export async function recover(env: EngineEnv, deps: Deps = {}) {
  const store = new D1Store(env.DB), nowMs = (deps.now ?? Date.now)();
  for (const job of await store.jobsInStates(["submitting"], new Date(nowMs - 20 * 60_000).toISOString())) {
    const next = recoverStuck(job, nowMs);
    if (next) { await store.saveJob(next, job.version).catch(() => undefined); await store.event(job.userId, job.id, "recovered_uncertain", {}); }
  }
  for (const job of await store.jobsInStates(["received"], new Date(nowMs - 10 * 60_000).toISOString())) await env.JOBS.send({ jobId: job.id, action: "read" });
  for (const job of await store.jobsInStates(["queued"], new Date(nowMs - 10 * 60_000).toISOString())) await env.JOBS.send({ jobId: job.id, action: job.authorization ? "submit" : "rehearse" });
}

/** Correo entrante con la factura. */
export async function receiveEmail(raw: ReadableStream | ArrayBuffer | string, to: string, env: EngineEnv, deps: Deps = {}) {
  const store = new D1Store(env.DB);
  const alias = to.split("@")[0].toLowerCase();
  const userId = await store.userByAlias(alias);
  if (!userId) return { stored: 0, matched: 0 };
  const profile = await store.getProfile(userId);
  const email = await PostalMime.parse(raw as ArrayBuffer);
  const jobs = await store.jobsForUser(userId, ["submitted", "pending", "uncertain", "already_invoiced"]);
  let stored = 0, matched = 0;
  for (const attachment of email.attachments ?? []) {
    const isXml = /xml/i.test(attachment.mimeType ?? "") || /\.xml$/i.test(attachment.filename ?? "");
    if (!isXml) continue;
    const text = typeof attachment.content === "string" ? attachment.content : new TextDecoder().decode(attachment.content as ArrayBuffer);
    let invoice;
    try { invoice = readInvoice(text); } catch { await store.event(userId, null, "invoice_invalid", { filename: attachment.filename ?? "" }); continue; }
    const key = `engine/${userId}/invoices/${invoice.uuid}.xml`;
    await env.FILES.put(key, new TextEncoder().encode(text), { httpMetadata: { contentType: "application/xml" } });
    stored++;
    const job = matchInvoice(invoice, jobs, String(profile?.data.rfc ?? ""));
    if (!job) { await store.event(userId, null, "invoice_unmatched", { uuid: invoice.uuid, issuer: invoice.issuer, total: invoice.total }); continue; }
    const fresh = await store.getJob(job.id);
    if (!fresh) continue;
    await store.saveJob(invoiceReceived(fresh, invoice.uuid, iso(deps)), fresh.version);
    await store.event(userId, job.id, "invoice_received", { uuid: invoice.uuid });
    matched++;
  }
  return { stored, matched };
}

const engineWorker = {
  fetch: (request: Request, env: EngineEnv) => handleFetch(request, env),
  async queue(batch: MessageBatch<JobMessage>, env: EngineEnv) {
    for (const message of batch.messages) {
      try { await processMessage(message.body, env); message.ack(); }
      catch { message.retry({ delaySeconds: 60 }); } // reintento seguro: el envío está protegido por la reserva
    }
  },
  async scheduled(_event: ScheduledEvent, env: EngineEnv) { await recover(env); },
  async email(message: { raw: ReadableStream; to: string; setReject(reason: string): void }, env: EngineEnv) {
    const result = await receiveEmail(message.raw, message.to, env);
    if (!result.stored) message.setReject("Dirección sin facturas reconocibles.");
  },
};
export default engineWorker;
