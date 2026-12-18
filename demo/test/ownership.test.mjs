// Prueba: regla de PROPIEDAD DE DATOS. Sin red.
import test from "node:test";
import assert from "node:assert/strict";
import { validateRecipe, ownershipAllows, ownershipViolations, isClientIdentity } from "../core/engine.mjs";

const base = () => ({
  id: "x.com", version: 1, status: "draft", name: "X",
  match: { hosts: ["x.com"], brands: [], issuerRfcs: [] }, entryUrl: "https://x.com", allowedHosts: ["x.com"],
  fields: [{ key: "ticket", portalLabel: "Ticket", sources: [{ from: "ticket", field: "ticketNumber" }], required: true }],
  steps: [{ op: "goto", url: "https://x.com" }, { op: "final", selector: "#go" }],
  signals: [{ id: "ok", kind: "success", match: "factura generada" }], gates: {}, evidence: { cleanRehearsals: 0, mismatches: 0, approvals: [], lastVerifiedAt: null, successCount: 0, failureCount: 0 },
  verified: { on: "2026-12-10", what: [], notVerified: [] },
});

test("el RFC y la identidad del receptor SOLO pueden venir del perfil", () => {
  assert.equal(ownershipAllows("rfc", "profile"), true);
  assert.equal(ownershipAllows("rfc", "ticket"), false, "rfc del receptor nunca del ticket");
  assert.equal(ownershipAllows("legalName", "ticket"), false);
  assert.equal(ownershipAllows("postalCode", "ticket"), false);
});

test("la identidad del emisor SOLO puede venir del ticket", () => {
  assert.equal(ownershipAllows("merchantRfc", "ticket"), true);
  assert.equal(ownershipAllows("merchantRfc", "profile"), false);
  assert.equal(ownershipAllows("merchant", "ticket"), true);
});

test("una receta que toma el RFC del ticket es INVÁLIDA", () => {
  const r = base();
  r.fields.push({ key: "rfc", portalLabel: "RFC", sources: [{ from: "ticket", field: "merchantRfc" }], required: true });
  const v = validateRecipe(r);
  assert.equal(v.ok, false);
  assert.match(v.errors.join(" "), /propiedad de datos/i);
});

test("la receta correcta (RFC del perfil, emisor del ticket) es VÁLIDA", () => {
  const r = base();
  r.fields.push({ key: "rfc", portalLabel: "RFC", sources: [{ from: "profile", field: "rfc" }], required: true });
  r.fields.push({ key: "merchantRfc", portalLabel: "RFC emisor", sources: [{ from: "ticket", field: "merchantRfc" }], required: false });
  assert.equal(validateRecipe(r).ok, true);
});

test("ownershipViolations enumera los campos mal originados", () => {
  const r = { fields: [{ key: "rfc", sources: [{ from: "ticket" }] }, { key: "legalName", sources: [{ from: "profile" }] }] };
  const v = ownershipViolations(r);
  assert.equal(v.length, 1);
  assert.match(v[0], /rfc/);
});

test("isClientIdentity reconoce los campos del receptor", () => {
  for (const f of ["rfc", "legalName", "postalCode", "taxRegime", "email", "clientRfc"]) assert.equal(isClientIdentity(f), true, f);
  for (const f of ["merchant", "merchantRfc", "ticketNumber", "total"]) assert.equal(isClientIdentity(f), false, f);
});
