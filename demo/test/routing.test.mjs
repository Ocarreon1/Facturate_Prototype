// Prueba: ROUTER "¿hace falta Sonnet?" — receta confiable = sin Sonnet; si falla, ESCALA a Sonnet.
// Sin red: se stubean los métodos privados del orquestador (sesión / fase / descubrimiento).
import test from "node:test";
import assert from "node:assert/strict";
import { Orchestrator } from "../core/orchestrator.mjs";

const ticket = { merchant: "X", merchantRfc: "AAA010101AAA", portalUrl: "https://x.test/factura", folio: "1", total: "100", purchaseDate: "2026-01-01", ticketNumber: "1" };
const profile = { rfc: "XAXX010101000", legalName: "PERSONA DE PRUEBA", postalCode: "01000", taxRegime: "626" };

/** Un orquestador con una receta TRUSTED para x.test y métodos privados stubbeados. */
function makeOrch() {
  const o = new Orchestrator({ env: { BROWSERLESS_TOKEN: "x" } });
  const base = o.store.all()[0];
  const recipe = {
    ...base, id: "x.test", status: "trusted", version: 3,
    match: { hosts: ["x.test"], brands: [], issuerRfcs: [] }, entryUrl: "https://x.test/factura", allowedHosts: ["x.test"],
    fields: [{ key: "ticket", portalLabel: "Ticket", sources: [{ from: "ticket", field: "ticketNumber" }], required: true }], steps: [{ op: "goto", url: "https://x.test/factura" }, { op: "final", selector: "#go" }],
    gates: {},
    evidence: { cleanRehearsals: 9, mismatches: 0, approvals: [{ by: "a", digest: "d" }], lastVerifiedAt: null, successCount: 0, failureCount: 0 },
  };
  o.store.put(recipe);
  const calls = { discover: 0, phase: 0, read: 0 };
  // Evita red: la lectura del ticket devuelve los campos ya dados.
  o._readTicketForTest = async () => ({ fields: ticket, model: "haiku" });
  // En `_runReal` la lectura llama a readTicketReal(); lo reemplazamos a nivel de módulo con un flag.
  o._startSession = async (job) => { job.session = job.session || { fake: true }; return job.session; };
  o._closeSession = async () => {};
  o._discoverReal = async (job) => { calls.discover++; job.state = "propuesta_pendiente_confirmar"; o._ev(job, "descubrimiento", "stub"); return o.publicJob(job); };
  o._runPhase = async (_job, { mode } = {}) => { calls.phase++; return mode === "submit" ? { status: "submitted", finalAttempted: true, mismatches: [], log: [], url: "https://x.test/factura", message: "confirmado" } : { status: "ready", finalAttempted: false, mismatches: [], log: [], url: "https://x.test/factura" }; };
  return { o, recipe, calls };
}

test("router: receta TRUSTED → ensaya SIN Sonnet (no descubre)", async () => {
  const { o, calls } = makeOrch();
  // Simula el trabajo ya leído y en estado de router (llamamos _rehearseRealKnown como hace _runReal).
  const job = { id: "j1", state: "analizando", ticket, profile, recipeId: "x.test", confirmedBy: { by: "t", digest: "x" }, ticketInput: {} };
  o.jobs.set(job.id, job);
  await o._rehearseRealKnown(job, { recipe: o.store.get("x.test"), ticket, profile });
  assert.equal(calls.discover, 0, "no debe llamar a Sonnet cuando la receta es confiable");
  assert.equal(calls.phase, 2, "ensaya y envia (rehearse + submit) sin Sonnet");
  assert.equal(job.state, "pending_verification");
});

test("router: receta TRUSTED que FALLA → degrada y ESCALA a Sonnet (descubrimiento)", async () => {
  const { o, calls } = makeOrch();
  // La fase falla (p.ej. selector ya no existe).
  o._runPhase = async () => { calls.phase++; return { status: "failed", finalAttempted: false, mismatches: [{ selector: "#go" }], log: [], message: "No existe el botón final" }; };
  const job = { id: "j2", state: "analizando", ticket, profile, recipeId: "x.test", confirmedBy: { by: "t", digest: "x" }, ticketInput: {} };
  o.jobs.set(job.id, job);
  await o._rehearseRealKnown(job, { recipe: o.store.get("x.test"), ticket, profile });
  assert.equal(calls.phase, 1);
  assert.equal(calls.discover, 1, "tras fallar la receta conocida, debe ESCALAR a Sonnet");
  assert.equal(o.store.get("x.test").status, "draft", "la receta confiable se degrada");
});
