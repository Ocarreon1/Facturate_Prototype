// Pruebas del GATEKEEPER (Step 1): validateRecipe exige COMPLETA o PARCIAL explícita.
// Y helpers de síntesis (Step 2): dedupRecipeSteps / assertCompleteRecipe / promotionStatus.
import test from "node:test";
import assert from "node:assert/strict";
import { validateRecipe, recipeCompleteness, dedupRecipeSteps, assertCompleteRecipe, promotionStatus } from "../core/engine.mjs";

const base = (over = {}) => ({
  id: "p.test", version: 1, status: "draft", name: "P",
  match: { hosts: ["p.test"], brands: [], issuerRfcs: [] },
  entryUrl: "https://p.test", allowedHosts: ["p.test"],
  fields: [{ key: "ticket", portalLabel: "Ticket", sources: [{ from: "ticket", field: "ticketNumber" }], required: true }],
  steps: [{ op: "goto", url: "https://p.test" }, { op: "final", selector: "#go" }],
  signals: [{ id: "ok", kind: "success", match: "factura generada" }],
  gates: {}, evidence: {},
  ...over,
});

test("fields:[] → rechaza (una receta sin campos no es receta)", () => {
  assert.equal(validateRecipe(base({ fields: [] })).ok, false);
});

test("0 final (sin pausa) → rechaza: ni completa ni parcial", () => {
  const v = validateRecipe(base({ steps: [{ op: "goto", url: "https://p.test" }, { op: "fill", selector: "#t", value: "{{ticket}}" }] }));
  assert.equal(v.ok, false);
  assert.match(v.errors.join(" "), /COMPLETA/i);
});

test("PARCIAL por human_captcha (sin final) → acepta SOLO como draft", () => {
  const r = base({ steps: [{ op: "goto", url: "https://p.test" }, { op: "human_captcha" }] });
  assert.equal(validateRecipe(r).ok, true, "draft partial ok");
  assert.equal(validateRecipe({ ...r, status: "trusted" }).ok, false, "partial nunca trusted");
});

test("PARCIAL por flag explícito (partial:true, sin captcha) → acepta SOLO como draft", () => {
  const r = base({ partial: true, steps: [{ op: "goto", url: "https://p.test" }, { op: "click", selector: "#buscar" }] });
  assert.equal(validateRecipe(r).ok, true);
  assert.equal(validateRecipe({ ...r, status: "trusted" }).ok, false);
});

test("COMPLETA (>=1 campo, exactamente 1 final, >=1 éxito) → válida", () => {
  assert.equal(validateRecipe(base()).ok, true);
});

test("COMPLETA con más de un final → rechaza", () => {
  const r = base({ steps: [...base().steps, { op: "final", selector: "#go2" }] });
  assert.equal(validateRecipe(r).ok, false);
});

test("sin señal de éxito → ahora es completa (la señal solo se ve tras emitir)", () => {
  assert.equal(validateRecipe(base({ signals: [] })).ok, true);
});

test("recipeCompleteness clasifica completa vs parcial vs nada", () => {
  assert.equal(recipeCompleteness(base()).complete, true);
  assert.equal(recipeCompleteness(base({ steps: [{ op: "goto", url: "https://p.test" }, { op: "human_captcha" }] })).partial, true);
  assert.equal(recipeCompleteness(base({ fields: [] })).complete, false);
  assert.equal(recipeCompleteness(base({ fields: [] })).partial, false);
});

test("dedupRecipeSteps dedupe por selector/texto y deja un solo final (el último)", () => {
  const r = base({ steps: [
    { op: "goto", url: "https://p.test" },
    { op: "fill", selector: "#t", value: "{{ticket}}" },
    { op: "fill", selector: "#t", value: "{{ticket}}" },
    { op: "clickText", text: "BUSCAR" },
    { op: "clickText", text: "BUSCAR" },
    { op: "final", selector: "#go1" },
    { op: "final", selector: "#go2" },
  ]});
  const d = dedupRecipeSteps(r);
  assert.equal(d.steps.filter(s => s.op === "fill").length, 1);
  assert.equal(d.steps.filter(s => s.op === "clickText").length, 1);
  assert.equal(d.steps.filter(s => s.op === "final").length, 1);
  assert.equal(d.steps.find(s => s.op === "final").selector, "#go2");
});

test("assertCompleteRecipe lanza si no está completa y devuelve la receta si lo está", () => {
  assert.throws(() => assertCompleteRecipe(base({ fields: [] })));
  assert.equal(assertCompleteRecipe(base()).id, "p.test");
});

test("promotionStatus: una receta parcial/incompleta NUNCA es elegible (no route A)", () => {
  const partial = base({ partial: true, steps: [{ op: "goto", url: "https://p.test" }, { op: "human_captcha" }], evidence: { cleanRehearsals: 9, mismatches: 0, approvals: [{ by: "a" }] } });
  assert.equal(promotionStatus(partial, {}).eligible, false);
  assert.equal(promotionStatus(base({ fields: [] }), {}).eligible, false);
});
