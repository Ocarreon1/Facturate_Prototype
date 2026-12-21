import test from "node:test";
import assert from "node:assert/strict";
import { finalizeRecipeFromProposal } from "../core/real-adapters.mjs";

test("finalizeRecipeFromProposal emite goto por cada transicion de URL (no solo host)", () => {
  const recipe = finalizeRecipeFromProposal(
    { name: "P", fields: [], steps: [{ op: "clickText", text: "Buscar" }], signals: [], gates: {}, notes: "" },
    "facturamos.com.mx",
    "https://www.facturamos.com.mx/tpm02cdmx",
    { merchant: "Twin Peaks", merchantRfc: "" },
    () => false,
    [
      "https://www.facturamos.com.mx/404/?404",
      "https://www.facturamos.com.mx/tickete/facturar/",
      "https://v2.facturamos.com.mx/SociosComerciales/SolicitarFactura?dominioURL=tpm02cdmx",
    ],
  );
  const gotos = recipe.steps.filter(s => s.op === "goto").map(s => s.url);
  assert.ok(gotos.includes("https://www.facturamos.com.mx/tickete/facturar/"), "debe incluir el salto de ruta del mismo host");
  assert.ok(gotos.includes("https://v2.facturamos.com.mx/SociosComerciales/SolicitarFactura?dominioURL=tpm02cdmx"), "debe incluir el salto de host");
});