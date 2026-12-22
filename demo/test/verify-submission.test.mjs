// Prueba: VERIFICACIÓN humana del envío (Sí/No) — el clic final ya se dio y la persona confirma
// si la factura llegó a su correo. "Sí" → enviada; "No" → degrada + feedback a Sonnet.
// Sin red: el caso "No" se prueba sin ANTHROPIC_API_KEY (la reparación lanza y cae a revisión).
import test from "node:test";
import assert from "node:assert/strict";
import { Orchestrator } from "../core/orchestrator.mjs";

const rec = () => ({
  id: "v.test", version: 1, status: "trusted", name: "V",
  match: { hosts: ["v.test"], brands: [], issuerRfcs: [] },
  entryUrl: "https://v.test/x", allowedHosts: ["v.test"],
  fields: [{ key: "rfc", portalLabel: "RFC", sources: [{ from: "profile", field: "rfc" }], required: true }],
  steps: [{ op: "goto", url: "https://v.test/x" }, { op: "final", selector: "#emitir" }, { op: "result", timeoutMs: 5 }],
  signals: [{ id: "s0", kind: "success", match: "factura generada" }],
  gates: {}, evidence: { cleanRehearsals: 0, mismatches: 0, approvals: [], lastVerifiedAt: null, successCount: 0, failureCount: 0 },
});

test("verifySubmission: 'Sí' → enviada y cuenta el éxito", async () => {
  const o = new Orchestrator({ env: { BROWSERLESS_TOKEN: "x" } });
  o.store.put(rec());
  const job = { id: "v1", state: "pending_verification", recipeId: "v.test", submission: { status: "submitted", message: "ok" }, keys: null };
  o.jobs.set(job.id, job);
  const out = await o.verifySubmission("v1", { arrived: true, by: "persona" });
  assert.equal(out.state, "enviada");
  assert.equal(o.store.get("v.test").evidence.successCount, 1);
});

test("verifySubmission: 'No' sin clave → degrada y cae a revisión humana (no rompe)", async () => {
  const o = new Orchestrator({ env: { BROWSERLESS_TOKEN: "x" } }); // sin ANTHROPIC_API_KEY
  o.store.put(rec());
  const job = { id: "v2", state: "pending_verification", recipeId: "v.test", submission: { status: "uncertain", message: "sin confirmación", readBackText: "" }, keys: null };
  o.jobs.set(job.id, job);
  const out = await o.verifySubmission("v2", { arrived: false, by: "persona" });
  assert.equal(out.state, "requiere_revision_humana");
  assert.equal(o.store.get("v.test").status, "draft", "la receta se degrada al no llegar la factura");
});

test("verifySubmission: rechaza si el trabajo no está en pending_verification", async () => {
  const o = new Orchestrator({ env: { BROWSERLESS_TOKEN: "x" } });
  o.store.put(rec());
  const job = { id: "v3", state: "enviada", recipeId: "v.test", submission: null, keys: null };
  o.jobs.set(job.id, job);
  await assert.rejects(() => o.verifySubmission("v3", { arrived: true }), /no está esperando verificación/);
});
