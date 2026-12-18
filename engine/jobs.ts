/**
 * Ciclo de vida de una solicitud de factura (motor v2). Funciones puras: el almacenamiento (D1 en el Worker,
 * archivo JSON en el ejecutor local) solo guarda lo que estas funciones devuelven, con control de versión.
 *
 * Invariantes:
 *  1. El envío final se RESERVA (estado "submitting" + submitReservedAt) y se guarda ANTES de abrir el
 *     navegador en modo submit. Una reserva no se libera nunca automáticamente.
 *  2. Si el resultado dice finalAttempted=true y no hay confirmación, el estado es "uncertain": solo una
 *     persona o una conciliación de solo lectura lo resuelve. Nunca se reintenta solo.
 *  3. Si el intento de envío se detuvo ANTES del clic final (finalAttempted=false), la reserva se cierra como
 *     "stopped_before_final" y se puede volver a intentar: no hubo envío.
 *  4. Un trabajo "submitting" sin resultado después del tiempo máximo pasa a "uncertain" (recuperación).
 */
import type { RunOutcome } from "./types";

export type JobState =
  | "received" | "reading" | "needs_data" | "unsupported"
  | "queued" | "rehearsing" | "rehearsed" | "needs_human" | "needs_registration" | "rejected" | "failed"
  | "submitting" | "stopped_before_final"
  | "submitted" | "pending" | "already_invoiced" | "rejected_after_submit" | "uncertain"
  | "invoice_received";

export type Authorization = { at: string; by: string; scope: "single" | "standing"; ticketDigest: string };

export type Job = {
  id: string;
  userId: string;
  ticketId: string;
  recipeId?: string;
  recipeVersion?: number;
  /** Archivo del ticket y lo leído (para conciliar la factura que llegue después). */
  fileId?: string;
  ticket?: Record<string, string>;
  state: JobState;
  version: number;
  values?: Record<string, string>;
  authorization?: Authorization;
  submitReservedAt?: string;
  attempts: Array<{ at: string; mode: "rehearse" | "submit"; status: RunOutcome["status"]; finalAttempted: boolean; message: string; step?: string }>;
  message: string;
  reference?: string;
  invoiceUuid?: string;
  createdAt: string;
  updatedAt: string;
};

const TERMINAL: JobState[] = ["submitted", "pending", "already_invoiced", "rejected_after_submit", "uncertain", "invoice_received", "unsupported"];
/** Estados desde los que nunca se vuelve a abrir el portal en modo submit. */
export const NEVER_SUBMIT_AGAIN: JobState[] = ["submitting", "submitted", "pending", "already_invoiced", "rejected_after_submit", "uncertain", "invoice_received"];

export class JobError extends Error { constructor(public code: string, message: string) { super(message); } }

const touch = (job: Job, patch: Partial<Job>, at: string): Job => ({ ...job, ...patch, version: job.version + 1, updatedAt: at });

export function newJob(input: { id: string; userId: string; ticketId: string; at: string }): Job {
  return { ...input, state: "received", version: 0, attempts: [], message: "Ticket recibido.", createdAt: input.at, updatedAt: input.at };
}

/** Resultado de la lectura: con receta y todos los datos, a la cola; si no, lo que falta o modo asistido. */
export function afterReading(job: Job, reading: { recipeId?: string; recipeVersion?: number; values?: Record<string, string>; missing?: string[]; ticket?: Record<string, string> }, at: string): Job {
  if (reading.ticket) job = { ...job, ticket: reading.ticket };
  if (!reading.recipeId) return touch(job, { state: "unsupported", message: "Este comercio todavía no tiene receta: queda en modo asistido (te mostramos los datos para facturar tú)." }, at);
  if (reading.missing?.length) return touch(job, { state: "needs_data", recipeId: reading.recipeId, recipeVersion: reading.recipeVersion, message: `Faltan datos que pide el portal: ${reading.missing.join(", ")}.` }, at);
  return touch(job, { state: "queued", recipeId: reading.recipeId, recipeVersion: reading.recipeVersion, values: reading.values, message: "Listo para preparar la solicitud en el portal." }, at);
}

export function authorize(job: Job, authorization: Authorization, at: string): Job {
  if (NEVER_SUBMIT_AGAIN.includes(job.state)) throw new JobError("ALREADY_SUBMITTED", "Este ticket ya tiene un envío reservado o hecho. No se autoriza otro.");
  return touch(job, { authorization }, at);
}

/** Marca el inicio de un ensayo (no envía). */
export function startRehearsal(job: Job, at: string): Job {
  if (!["queued", "rehearsed", "needs_human", "failed", "stopped_before_final"].includes(job.state)) throw new JobError("STATE", `No se puede ensayar desde «${job.state}».`);
  return touch(job, { state: "rehearsing", message: "Preparando la solicitud en el portal (ensayo, sin enviar)." }, at);
}

/**
 * Reserva el envío. Debe guardarse (con control de versión) ANTES de abrir el navegador en modo submit.
 * Exige autorización vigente y que los valores autorizados sean los mismos que se van a enviar.
 */
export function reserveSubmit(job: Job, digest: string, at: string): Job {
  if (job.submitReservedAt || NEVER_SUBMIT_AGAIN.includes(job.state)) throw new JobError("ALREADY_SUBMITTED", "El envío de este ticket ya se reservó antes. No se repite.");
  if (!job.authorization) throw new JobError("NOT_AUTHORIZED", "Falta la autorización de la persona para enviar esta solicitud.");
  if (job.authorization.ticketDigest !== digest) throw new JobError("AUTHORIZATION_STALE", "Los datos cambiaron después de la autorización. Hay que autorizar de nuevo.");
  if (!["queued", "rehearsed", "stopped_before_final", "needs_human", "failed"].includes(job.state)) throw new JobError("STATE", `No se puede enviar desde «${job.state}».`);
  return touch(job, { state: "submitting", submitReservedAt: at, message: "Enviando la única solicitud autorizada." }, at);
}

export function applyOutcome(job: Job, mode: "rehearse" | "submit", outcome: RunOutcome, at: string): Job {
  const attempt = { at, mode, status: outcome.status, finalAttempted: outcome.finalAttempted, message: outcome.message, step: outcome.step };
  const attempts = [...job.attempts, attempt].slice(-30);
  if (mode === "rehearse") {
    if (outcome.finalAttempted) throw new JobError("INVARIANT", "Un ensayo no puede dar el clic final.");
    const state: JobState = outcome.status === "ready" ? "rehearsed" : outcome.status === "needs_human" ? "needs_human" : outcome.status === "needs_registration" ? "needs_registration" : outcome.status === "rejected" ? "rejected" : "failed";
    return touch(job, { state, attempts, message: outcome.message }, at);
  }
  if (job.state !== "submitting") throw new JobError("INVARIANT", "Un resultado de envío solo se aplica a un trabajo reservado.");
  if (!outcome.finalAttempted) {
    // Se detuvo antes del clic final: no hubo envío. La reserva se cierra y se puede volver a intentar.
    const state: JobState = outcome.status === "needs_human" ? "needs_human" : outcome.status === "needs_registration" ? "needs_registration" : outcome.status === "rejected" ? "rejected" : "stopped_before_final";
    return touch(job, { state, attempts, submitReservedAt: undefined, message: `${outcome.message} No hubo envío.` }, at);
  }
  const state: JobState = outcome.status === "submitted" ? "submitted" : outcome.status === "pending" ? "pending" : outcome.status === "already_invoiced" ? "already_invoiced" : outcome.status === "rejected" ? "rejected_after_submit" : "uncertain";
  return touch(job, { state, attempts, reference: outcome.reference ?? job.reference, message: outcome.message }, at);
}

/** Recuperación: una reserva sin resultado después de `maxMs` se vuelve incierta (nunca se reintenta). */
export function recoverStuck(job: Job, nowMs: number, maxMs = 20 * 60_000): Job | null {
  if (job.state !== "submitting" || !job.submitReservedAt) return null;
  if (nowMs - Date.parse(job.submitReservedAt) < maxMs) return null;
  return touch(job, { state: "uncertain", message: "El envío se reservó pero no recibimos su resultado. Revisa el portal o tu correo: no se reintentará." }, new Date(nowMs).toISOString());
}

/** Llegó el XML (correo entrante o descarga) y coincide con el ticket. */
export function invoiceReceived(job: Job, uuid: string, at: string): Job {
  if (!["submitted", "pending", "uncertain", "already_invoiced"].includes(job.state)) throw new JobError("STATE", "No hay una solicitud enviada que conciliar con esta factura.");
  return touch(job, { state: "invoice_received", invoiceUuid: uuid, message: "Factura recibida y archivada." }, at);
}

export const isTerminal = (job: Job) => TERMINAL.includes(job.state);

/** Huella de los valores que se van a enviar: la autorización solo vale para exactamente estos datos. */
export async function valuesDigest(recipeId: string, recipeVersion: number, values: Record<string, string>) {
  const canonical = JSON.stringify([recipeId, recipeVersion, Object.keys(values).sort().map(key => [key, values[key]])]);
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical)));
  return [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
