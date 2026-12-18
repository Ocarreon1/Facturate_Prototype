// Pruebas del explorer-kit: reglas, skills, schemas, matcher de dropdown. Sin red.
import test from "node:test";
import assert from "node:assert/strict";
import { RULES, rulesBlock } from "../core/explorer-kit/rules.mjs";
import { SKILLS, skillsBlock, skillHints } from "../core/explorer-kit/skills.mjs";
import { decideSchema, recipeSchema, explorerSystemPrompt, stateText } from "../core/explorer-kit/prompts.mjs";
import { SELECT_OPTION_EVAL } from "../core/explorer-kit/widgets.mjs";
import { isTrueBlock } from "../core/explorer-kit/rules.mjs";

test("isTrueBlock: solo acepta bloqueos reales (login/error); un CAPTCHA NO es un muro (es paso humano)", () => {
  for (const t of ["login obligatorio", "el campo rechaza el dato", "error del portal", "cuenta bloqueada", "se pide contraseña MFA"]) assert.equal(isTrueBlock(t), true, t);
  for (const t of ["captcha requerido", "hay un reCAPTCHA", "CAPTCHA de imagen", "la página solo muestra ACCEDER y un enlace", "no sé qué poner", "hay un formulario con campos de RFC", "es la pantalla de datos fiscales"]) assert.equal(isTrueBlock(t), false, t);
});

test("el system prompt incluye reglas clave y skills", () => {
  const sys = explorerSystemPrompt({ available: ["referencia", "rfc"] });
  for (const must of ["PROPIEDAD DE DATOS", "NUNCA EMITAS", "SELECTORES", "MULTIPÁGINA", "dropdown", "text-button", "human_captcha", "DATOS DISPONIBLES"]) {
    assert.ok(sys.includes(must), "falta en el prompt: " + must);
  }
  assert.ok(rulesBlock().length > 200);
  assert.ok(skillsBlock().includes("selectOption"));
});

test("los schemas admiten selectOption y el decide tiene propos/wall/give_up", () => {
  const d = decideSchema(recipeSchema());
  assert.deepEqual(d.properties.decision.enum, ["continue", "propose", "give_up", "wall"]);
  const rs = JSON.stringify(recipeSchema());
  assert.ok(rs.includes("selectOption"));
  assert.ok(rs.includes('"final"'));
  assert.ok(rs.includes("human_captcha"));
});

test("skillHints detecta dropdown por clase y botón de texto", () => {
  const h = skillHints({ fieldHints: [{ tag: "div", cls: "dev-icon dx-selectbox" }], clickables: [{ text: "BUSCAR TICKET" }], buttons: [] });
  assert.ok(h.includes("dropdown"));
  assert.ok(h.includes("text-button"));
});

// El matcher de opción está embebido en el script de Puppeteer; probamos su lógica extrayendo
// el algoritmo (normaliza y solapa palabras) contra opciones como las que muestra DevExtreme.
test("el matcher de opción elige por texto ignorando acentos y códigos", () => {
  // Replica pura de la normalización/score de SELECT_OPTION_EVAL para testear la intención.
  const norm = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/\b(clave|personas|fisica|moral(es)?|de la|del|de|el|la|los|las)\b/g, " ")
    .replace(/\d{2,3}\s*[·.\-–]\s*/g, " ").replace(/\([a-z0-9]{2,4}\)/g, " ").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  const score = (optText, want) => { const wt = new Set(norm(want).split(" ").filter(w=>w.length>2)); const ow = new Set(norm(optText).split(" ").filter(w=>w.length>2)); let sh=0; for(const w of wt) if(ow.has(w)) sh++; return wt.size? sh/wt.size:0; };
  const opts = ["Adquisición de mercancías. (G01)", "Gastos en general. (G03)", "Sin efectos fiscales. (S01)", "Régimen Simplificado de Confianza"];
  const pick = (want) => opts.map(o=>({o,s:score(o,want)})).sort((a,b)=>b.s-a.s)[0];
  assert.equal(pick("Gastos en general").o, "Gastos en general. (G03)");
  assert.equal(pick("626 · Régimen Simplificado de Confianza").o, "Régimen Simplificado de Confianza");
  assert.ok(pick("Gastos en general").s >= 0.5);
  assert.equal(typeof SELECT_OPTION_EVAL, "function");
});

test("stateText arma el estado con pistas de skills", () => {
  const t = stateText({ url: "https://x", inputs: 1, text: "hola", fieldHints: [{ tag: "div", cls: "dx-selectbox" }], clickables: [{ text: "BUSCAR" }], buttons: [], links: [], frames: [] }, { merchant: "X", branch: "Y" });
  assert.ok(t.includes("CAMPOS_FORMULARIO"));
  assert.ok(t.includes("PISTAS DE SKILLS"));
});
