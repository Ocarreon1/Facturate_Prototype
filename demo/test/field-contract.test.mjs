// Factúrate · demo/test/field-contract.test.mjs
// Contrato de entrada por campo (expectedRepresentation): validación, transforms, derivación y preservación de IDs.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validateFieldContract, isValidTransform, applyTransforms,
  deriveTransformsFromContract, derivePatternFromContract, validateRecipe, SAT_CATALOGS,
} from "../core/engine.mjs";
import { computeValues, compareField } from "../core/executor.mjs";

test("validateFieldContract acepta un contrato válido", () => {
  const er = { format: "código - etiqueta", allowedValues: [{ value: "626", label: "626 - Régimen Simplificado de Confianza" }], canonicalToPortal: { "626": "626 - Régimen Simplificado de Confianza" }, widgetType: "select", readBack: "normalized" };
  assert.deepEqual(validateFieldContract(er, "regimen"), { ok: true, errors: [] });
});

test("validateFieldContract rechaza widgetType/readBack inválidos", () => {
  assert.equal(validateFieldContract({ widgetType: "select-x3 (mat-select)" }, "x").ok, true);
  assert.equal(validateFieldContract({ readBack: "fuzzy" }, "x").ok, false);
});

test("validateFieldContract rechaza allowedValues no string/object", () => {
  assert.equal(validateFieldContract({ allowedValues: [42] }, "x").ok, false);
});

test("isValidTransform reconoce los transforms nuevos", () => {
  for (const t of ["date:yyyy-mm-dd", "date:dd/mm/yy", "time", "time:hh:mm", "time:hh:mm:ss", "padStart:5", "catalog:regimenFiscal", "catalog:usoCFDI", "catalog:formaPago", "lower", "digits", "upper", "trim"]) {
    assert.equal(isValidTransform(t), true, `debería aceptar ${t}`);
  }
  assert.equal(isValidTransform("bogus:thing"), false);
});

test("applyTransforms: fechas, hora, padStart y catálogos", () => {
  assert.equal(applyTransforms("2026-12-19", ["date:yyyy-mm-dd"]), "2026-12-19");
  assert.equal(applyTransforms("2026-12-19", ["date:dd/mm/yyyy"]), "19/12/2026");
  assert.equal(applyTransforms("2026-12-19", ["date:dd/mm/yy"]), "19/12/26");
  assert.equal(applyTransforms("2026-12-19T20:51:00", ["time:hh:mm"]), "20:51");
  assert.equal(applyTransforms("2026-12-19T20:51:07", ["time:hh:mm:ss"]), "20:51:07");
  assert.equal(applyTransforms("5", ["padStart:4"]), "0005");
  assert.equal(applyTransforms("626", ["catalog:regimenFiscal"]), "Régimen Simplificado de Confianza");
  assert.equal(applyTransforms("G03", ["catalog:usoCFDI"]), "Gastos en general");
  assert.equal(applyTransforms("28", ["catalog:formaPago"]), "Tarjeta de débito");
  assert.equal(applyTransforms("999", ["catalog:regimenFiscal"]), "999"); // desconocido -> se preserva
});

test("deriveTransformsFromContract: por defecto preserva (NO digits)", () => {
  assert.deepEqual(deriveTransformsFromContract(undefined, "ticket", "ticket"), []);
  assert.deepEqual(deriveTransformsFromContract({}, "ticket", "ticket"), []);
  assert.deepEqual(deriveTransformsFromContract({}, "rfc", "profile"), ["upper", "trim"]);
});

test("derivePatternFromContract: allowedValues -> pattern", () => {
  const p = derivePatternFromContract({ allowedValues: [{ value: "626", label: "x" }, { value: "625", label: "y" }] });
  assert.ok(p);
  assert.equal(new RegExp(p).test("626"), true);
  assert.equal(new RegExp(p).test("999"), false);
  assert.equal(derivePatternFromContract({}), null);
});

test("IDs alfanuméricos NO se corrompen (computeValues sin transforms)", () => {
  const recipe = { fields: [{ key: "folio", portalLabel: "Folio", required: true, sources: [{ from: "ticket", field: "folio" }] }] };
  const { values } = computeValues(recipe, { folio: "WD196350" }, {});
  assert.equal(values.folio, "WD196350");
});

test("computeValues aplica canonicalToPortal", () => {
  const recipe = { fields: [{ key: "regimen", portalLabel: "Régimen", required: true, sources: [{ from: "profile", field: "taxRegime" }], expectedRepresentation: { canonicalToPortal: { "626": "626 - Régimen Simplificado de Confianza" }, allowedValues: ["626 - Régimen Simplificado de Confianza"] } }] };
  const { values } = computeValues(recipe, {}, { taxRegime: "626" });
  assert.equal(values.regimen, "626 - Régimen Simplificado de Confianza");
});

test("computeValues marca faltante si el valor no está en allowedValues", () => {
  const recipe = { fields: [{ key: "regimen", portalLabel: "Régimen", required: true, sources: [{ from: "profile", field: "taxRegime" }], expectedRepresentation: { allowedValues: ["626 - Régimen Simplificado de Confianza"] } }] };
  const { values, missing } = computeValues(recipe, {}, { taxRegime: "625" });
  assert.equal(values.regimen, null);
  assert.ok(missing.length > 0);
});

test("compareField: normalized y none", () => {
  assert.equal(compareField("OSCAR JAVIER", "oscar javier", "normalized"), true);
  assert.equal(compareField("anything", "whatever", "none"), true);
  assert.equal(compareField("a", "b", "exact"), false);
});

test("validateRecipe rechaza un contrato inválido en un campo", () => {
  const base = {
    id: "x.com", version: 1, status: "draft",
    match: { hosts: ["x.com"] }, allowedHosts: ["x.com"], entryUrl: "https://x.com",
    fields: [{ key: "rfc", portalLabel: "RFC", required: true, sources: [{ from: "profile", field: "rfc" }], expectedRepresentation: { readBack: "fuzzy" } }],
    steps: [{ op: "goto", url: "https://x.com" }, { op: "fill", selector: "#rfc", value: "{{rfc}}" }, { op: "final", selector: "#f" }],
    signals: [{ kind: "success", match: "ok" }],
    gates: {},
  };
  const r = validateRecipe(base);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => e.includes("readBack")));
});

test("SAT_CATALOGS es un snapshot de datos", () => {
  assert.equal(SAT_CATALOGS.regimenFiscal["626"], "Régimen Simplificado de Confianza");
  assert.equal(SAT_CATALOGS.usoCFDI["G03"], "Gastos en general");
  assert.equal(SAT_CATALOGS.formaPago["28"], "Tarjeta de débito");
});
