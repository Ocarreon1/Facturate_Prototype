// Prueba genérica del matcher de selectOption: debe funcionar con un <select> NATIVO
// (sus <option> no son "visibles" por layout) y tolerar '·' vs ' - ', acentos y códigos.
import test from "node:test";
import assert from "node:assert/strict";
import { SELECT_OPTION_EVAL } from "../core/explorer-kit/widgets.mjs";

/** Emula un <select> nativo con sus <option> y un document mínimo. */
function fakeSelect() {
  const el = {
    tagName: "SELECT", value: "", _events: [],
    options: [
      { value: "601", textContent: "601 - General de Ley Personas Morales" },
      { value: "626", textContent: "626 - Regimen Simplificado de Confianza" },
      { value: "612", textContent: "612 - Personas Físicas con Actividades Empresariales y Profesionales" },
    ],
    dispatchEvent(ev) { this._events.push(ev.type); },
  };
  globalThis.document = { querySelector: (sel) => (sel === "#regimen" ? el : null) };
  globalThis.Event = class { constructor(type) { this.type = type; } };
  return el;
}

test("selectOption nativo: '626 · Régimen Simplificado de Confianza' elige la <option> '626 - Regimen ...'", () => {
  const el = fakeSelect();
  const ok = SELECT_OPTION_EVAL("#regimen", "626 · Régimen Simplificado de Confianza");
  assert.equal(ok, true, "debe encontrar la opción (normaliza ·, acentos y código)");
  assert.equal(el.value, "626", "fijó el value correcto");
  assert.ok(el._events.includes("change"), "disparó change para que el portal reaccione");
});

test("selectOption nativo: uso de CFDI 'G03 · Gastos en general' elige por texto", () => {
  const el = {
    tagName: "SELECT", value: "", _events: [],
    options: [
      { value: "G01", textContent: "G01 - Adquisición de mercancías" },
      { value: "G03", textContent: "G03 - Gastos en general" },
      { value: "S01", textContent: "S01 - Sin efectos fiscales" },
    ],
    dispatchEvent(ev) { this._events.push(ev.type); },
  };
  globalThis.document = { querySelector: (sel) => (sel === "#uso" ? el : null) };
  const ok = SELECT_OPTION_EVAL("#uso", "G03 · Gastos en general");
  assert.equal(ok, true);
  assert.equal(el.value, "G03");
});

test("selectOption nativo: una etiqueta que NO existe devuelve false (no elige al azar)", () => {
  const el = fakeSelect();
  const ok = SELECT_OPTION_EVAL("#regimen", "Régimen Inventado de Marte");
  assert.equal(ok, false);
  assert.equal(el.value, "", "no debe fijar un value si no hubo coincidencia");
});
