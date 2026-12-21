import test from "node:test";
import assert from "node:assert/strict";
import { finalizeRecipeFromProposal } from "../core/real-adapters.mjs";

const props = (steps, fields = [{ key: "rfc" }]) => finalizeRecipeFromProposal(
  { name: "P", fields, steps, signals: [], gates: {}, notes: "" },
  "p.test", "https://p.test", { merchant: "M", merchantRfc: "" },
  () => false, ["https://p.test"],
);

test("inyecta op:final cuando la receta tiene campos pero no el clic de emision", () => {
  const r = props([{ op: "fill", selector: "#rfc", value: "{{rfc}}" }]);
  assert.equal(r.steps.some(s => s.op === "final"), true);
});

test("NO inyecta final si la receta termina en una puerta humana (parcial)", () => {
  const r = props([{ op: "human_gate", type: "login", message: "inicia sesion" }]);
  assert.equal(r.steps.some(s => s.op === "final"), false);
});