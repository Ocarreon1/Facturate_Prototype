// Factúrate · demo/test/option-matcher.test.mjs
// Matcher determinista de opciones: código-primero, F1, ambigüedad rechazada (Session 4 / Writer).
import { test } from "node:test";
import assert from "node:assert/strict";
import { SELECT_OPTION_EVAL } from "../core/explorer-kit/widgets.mjs";

function runSelect(options, query) {
  const el = {
    tagName: "SELECT",
    value: "",
    options: options.map((text) => ({ value: "v:" + text, textContent: text, innerText: text })),
    dispatchEvent() {},
  };
  globalThis.document = { querySelector: () => el, querySelectorAll: () => [] };
  globalThis.Event = class { constructor(type) { this.type = type; } };
  try {
    const result = SELECT_OPTION_EVAL("#sel", query);
    return { result, value: el.value };
  } finally {
    delete globalThis.document;
    delete globalThis.Event;
  }
}

test("código exacto primero (626)", () => {
  const { result, value } = runSelect(["601 - General de Ley", "612 - Actividades Empresariales", "626 - Régimen Simplificado de Confianza"], "626");
  assert.equal(result, true);
  assert.equal(value, "v:626 - Régimen Simplificado de Confianza");
});

test("código exacto primero (G03)", () => {
  const { result, value } = runSelect(["G01 - Adquisición de mercancías", "G03 - Gastos en general", "I01 - Construcciones"], "G03");
  assert.equal(result, true);
  assert.equal(value, "v:G03 - Gastos en general");
});

test("código exacto (28) sin confundir con 04", () => {
  const { result, value } = runSelect(["01 - Efectivo", "04 - Tarjeta de crédito", "28 - Tarjeta de débito"], "28");
  assert.equal(result, true);
  assert.equal(value, "v:28 - Tarjeta de débito");
});

test("etiqueta sin código: gastos en general", () => {
  const { result, value } = runSelect(["G01 - Adquisición de mercancías", "G03 - Gastos en general", "I01 - Construcciones"], "Gastos en general");
  assert.equal(result, true);
  assert.equal(value, "v:G03 - Gastos en general");
});

test("superset: Sucursal Polanco elige la exacta, no la II", () => {
  const { result, value } = runSelect(["Sucursal Polanco", "Sucursal Polanco II"], "Sucursal Polanco");
  assert.equal(result, true);
  assert.equal(value, "v:Sucursal Polanco");
});

test("sin falso positivo: equipo de cómputo no es equipo de transporte", () => {
  assert.equal(runSelect(["I03 - Equipo de transporte"], "Equipo de cómputo").result, false);
});

test("ambigüedad rechazada: Tarjeta (crédito vs débito)", () => {
  assert.equal(runSelect(["Tarjeta de crédito", "Tarjeta de débito"], "Tarjeta").result, "ambiguous");
});

test("código distinto se rechaza", () => {
  assert.equal(runSelect(["625 - Régimen de Plataformas Tecnológicas"], "626").result, false);
});

test("acentos se pliegan", () => {
  assert.equal(runSelect(["626 - Régimen Simplificado de Confianza"], "regimen simplificado de confianza").result, true);
});

test("negación significativa: No factura", () => {
  const { result, value } = runSelect(["Con factura", "No factura"], "No factura");
  assert.equal(result, true);
  assert.equal(value, "v:No factura");
});
