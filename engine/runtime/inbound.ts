/**
 * Recepción de facturas por correo (motor v2). Cada persona tiene un alias propio (f…@<dominio>); se da
 * como correo de entrega en los portales. Llega el XML, se valida como CFDI 4.0 y se concilia con la
 * solicitud correspondiente por emisor, receptor, total y fecha. Lo que no concilia sin ambigüedad se
 * guarda para revisión: nunca se asigna a ciegas.
 */
import { parseCfdi } from "../../lib/server/core";
import { parseMxAmount } from "../../lib/normalize";
import { RECIPES } from "../registry";
import type { Job } from "../jobs";

export type InvoiceFacts = ReturnType<typeof parseCfdi>;
const WAITING = ["submitted", "pending", "uncertain", "already_invoiced"];

export function readInvoice(xml: string): InvoiceFacts { return parseCfdi(xml); }

/** La solicitud a la que pertenece una factura, o null si no hay una sola candidata clara. */
export function matchInvoice(invoice: InvoiceFacts, jobs: Job[], receiverRfc: string): Job | null {
  if (invoice.receiver.toUpperCase() !== receiverRfc.toUpperCase()) return null;
  const total = parseMxAmount(invoice.total);
  const issued = Date.parse(invoice.issuedAt);
  const candidates = jobs.filter(job => {
    if (!WAITING.includes(job.state)) return false;
    const recipe = RECIPES.find(item => item.id === job.recipeId);
    if (recipe?.match.issuerRfcs.length && !recipe.match.issuerRfcs.includes(invoice.issuer.toUpperCase())) return false;
    // Sin total conocido en ambos lados no hay conciliación: nunca se asigna por descarte.
    const ticketTotal = parseMxAmount(job.ticket?.total ?? "");
    if (ticketTotal === null || total === null || ticketTotal !== total) return false;
    const purchased = Date.parse(job.ticket?.purchaseDate ?? "");
    if (Number.isFinite(purchased) && Number.isFinite(issued) && (issued < purchased - 86_400_000 || issued > purchased + 45 * 86_400_000)) return false;
    return true;
  });
  return candidates.length === 1 ? candidates[0] : null;
}
