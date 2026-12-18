// Prueba: la EXTENSIÓN tras el CAPTCHA no duplica un campo que se re-aprende con otro selector.
// Reproduce la traza real: receta parcial [goto, fill #folio, human_captcha] + página 2
// [fill input[name="folio"], ..., final]. El fill viejo (#folio, selector erróneo) debe DROPEARSE.
import test from "node:test";
import assert from "node:assert/strict";
import { extendRecipeForTest } from "../core/orchestrator.mjs";

const recipe = {
  id: "facturacion.example.invalid", version: 1, status: "draft", name: "Portal sintético",
  match: { hosts: ["facturacion.example.invalid"], brands: [], issuerRfcs: [] }, entryUrl: "https://facturacion.example.invalid/facturacion/5/", allowedHosts: ["facturacion.example.invalid"],
  fields: [], gates: { captcha: true }, evidence: {},
  steps: [
    { op: "goto", url: "https://facturacion.example.invalid/facturacion/5/" },
    { op: "fill", selector: "#folio", value: "{{folio}}", verify: "exact" },      // selector ERRÓNEO (pre-CAPTCHA)
    { op: "human_captcha" },
    { op: "result", timeoutMs: 6000 },
  ],
  signals: [],
};

const page2 = {
  steps: [
    { op: "goto", url: "https://facturacion.example.invalid/facturacion/5/?Id=..." },
    { op: "fill", selector: 'input[name="folio"]', value: "{{folio}}", verify: "exact" }, // el CORRECTO
    { op: "fill", selector: "#rfc", value: "{{rfc}}", verify: "exact" },
    { op: "final", selector: "#facturar", text: "Facturar" },
    { op: "result", timeoutMs: 6000 },
  ],
  fields: [], signals: [],
};

test("extendRecipe: re-aprende un campo con otro selector → conserva SOLO el nuevo (sin duplicado)", () => {
  const merged = extendRecipeForTest(recipe, page2, "https://facturacion.example.invalid/facturacion/5/?Id=...");
  const fills = merged.steps.filter(s => s.op === "fill");
  const folioFills = fills.filter(s => /\{\{\s*folio\s*\}\}/.test(String(s.value)));
  assert.equal(folioFills.length, 1, "sólo un fill de {{folio}} (se dedupe por campo)");
  assert.equal(folioFills[0].selector, 'input[name="folio"]', "se conserva el selector NUEVO/CORRECTO, no el viejo");
  // El human_captcha sigue en su lugar, antes del fill correcto
  const hcIdx = merged.steps.findIndex(s => s.op === "human_captcha");
  const folioIdx = merged.steps.findIndex(s => s.op === "fill" && /\{\{\s*folio\s*\}\}/.test(String(s.value)));
  assert.ok(hcIdx >= 0 && folioIdx > hcIdx, "human_captcha sigue ANTES del fill correcto");
  // el goto inicial no se duplica
  assert.equal(merged.steps.filter(s => s.op === "goto").length, 1);
});
