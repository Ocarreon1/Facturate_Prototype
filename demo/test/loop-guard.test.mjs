// Pruebas del guard de bucle + economía (funciones PURAS). Sin red.
import test from "node:test";
import assert from "node:assert/strict";
import { validateGotoUrl, isDeadEndUrl, isNonPageResource, isAllowedHost, actionKey, compactPageLine, stripImages, compactOutbound, estimateInputTokens } from "../core/explorer-kit/loop-guard.mjs";
import { rulesBlock } from "../core/explorer-kit/rules.mjs";

test("validateGotoUrl: rechaza recursos no-página (.pdf/.docx/.png)", () => {
  const hosts = ["facturacion.example.invalid"];
  assert.equal(validateGotoUrl("https://facturacion.example.invalid/manual.pdf", { allowedHosts: hosts }).ok, false);
  assert.equal(validateGotoUrl("https://facturacion.example.invalid/ayuda.docx", { allowedHosts: hosts }).ok, false);
  assert.equal(validateGotoUrl("https://facturacion.example.invalid/qr.png", { allowedHosts: hosts }).ok, false);
  assert.equal(validateGotoUrl("https://facturacion.example.invalid/genfactura", { allowedHosts: hosts }).ok, true);
});

test("validateGotoUrl: rechaza dead-ends (help/faq/encuesta/opinion/aviso/redes) y redes sociales", () => {
  const hosts = ["facturacion.example.invalid"];
  for (const u of [
    "https://facturacion.example.invalid/help",
    "https://facturacion.example.invalid/faq",
    "https://facturacion.example.invalid/encuesta",
    "https://facturacion.example.invalid/survey",
    "https://facturacion.example.invalid/opinion",
    "https://facturacion.example.invalid/aviso-de-privacidad",
    "https://facturacion.example.invalid/redes",
  ]) assert.equal(validateGotoUrl(u, { allowedHosts: hosts }).ok, false, u);
  assert.equal(validateGotoUrl("https://facebook.com/facturate", { allowedHosts: hosts }).ok, false, "red social");
  assert.equal(validateGotoUrl("https://facturacion.example.invalid/consulta", { allowedHosts: hosts }).ok, true);
});

test("validateGotoUrl: un salto a OTRO host de facturación SE PERMITE (y el subdominio también)", () => {
  const hosts = ["facturacion.example.invalid"];
  assert.equal(validateGotoUrl("https://otro-sitio.mx/factura", { allowedHosts: hosts }).ok, true, "billing cross-domain permitido");
  assert.equal(validateGotoUrl("https://sub.facturacion.example.invalid/", { allowedHosts: hosts }).ok, true);
  // lo que SÍ se sigue rechazando es el dead-end/recurso (no el host):
  assert.equal(validateGotoUrl("https://otro-sitio.mx/manual.pdf", { allowedHosts: hosts }).ok, false, ".pdf sigue rechazado");
  assert.equal(validateGotoUrl("https://otro-sitio.mx/help", { allowedHosts: hosts }).ok, false, "help sigue rechazado");
  assert.equal(validateGotoUrl("https://otro-sitio.mx/survey", { allowedHosts: hosts }).ok, false, "survey sigue rechazado");
});

test("helpers aislados: isNonPageResource / isDeadEndUrl / isAllowedHost", () => {
  assert.equal(isNonPageResource("https://x/manual.pdf"), true);
  assert.equal(isNonPageResource("https://x/form"), false);
  assert.equal(isDeadEndUrl("https://x/encuesta"), true);
  assert.equal(isDeadEndUrl("https://x/consulta"), false);
  assert.equal(isAllowedHost("https://a.x.com/", ["x.com"]), true);
  assert.equal(isAllowedHost("https://y.com/", ["x.com"]), false);
});

test("actionKey: deduplica por control (selector/texto/url)", () => {
  assert.equal(actionKey({ op: "fill", selector: "#rfc" }), "fill:#rfc");
  assert.equal(actionKey({ op: "clickText", text: " BUSCAR " }), "clickText:buscar");
  assert.equal(actionKey({ op: "goto", url: "https://x/a" }), "goto:https://x/a");
  assert.equal(actionKey({ op: "human_captcha" }), "");
});

test("compactOutbound: la captura solo queda en el turno actual; los viejos se compactan a 1 línea", () => {
  const shot = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
  const mk = (k) => ({ role: "user", content: [{ type: "text", text: "PÁGINA COMPLETA " + "x".repeat(4000) }, { type: "image", source: { type: "base64", media_type: "image/png", data: shot } }], _compact: `page ${k}: clicked Buscar -> now at /p${k}` });
  const messages = [mk(1), { role: "assistant", content: "{}" }, mk(2), { role: "assistant", content: "{}" }, mk(3)];
  const out = compactOutbound(messages);
  const images = out.flatMap(m => Array.isArray(m.content) ? m.content.filter(b => b.type === "image") : []);
  assert.equal(images.length, 1, "solo la captura del turno actual");
  assert.equal(out[0].content, "page 1: clicked Buscar -> now at /p1");
  assert.ok(out[out.length - 1].content.some(b => b.type === "image"));
  assert.ok(!JSON.stringify(out[0]).includes("PÁGINA COMPLETA"), "el texto completo de páginas viejas desaparece");
});

test("stripImages reemplaza bloques de imagen por '(imagen omitida)'", () => {
  const c = [{ type: "text", text: "hola" }, { type: "image", source: {} }];
  const out = stripImages(c);
  assert.equal(out[0].text, "hola");
  assert.equal(out[1].text, "(imagen omitida)");
  assert.equal(stripImages("texto"), "texto");
});

test("economía: 12 turnos → el before reenvía todo, el after compacta (reducción grande)", () => {
  const shot = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
  const full = "TEXTO COMPLETO DE LA PÁGINA ".repeat(100);
  const messages = [];
  for (let k = 1; k <= 12; k++) {
    messages.push({ role: "user", content: [{ type: "text", text: full + k }, { type: "image", source: { type: "base64", media_type: "image/png", data: shot } }], _compact: `page ${k}: clicked Buscar -> now at /p${k}` });
    messages.push({ role: "assistant", content: "{}" });
  }
  messages.pop();
  const before = estimateInputTokens(messages);
  const after = estimateInputTokens(compactOutbound(messages));
  assert.ok(after * 4 < before, `after(${after}) debe ser << before(${before})`);
  console.log(`\n===== ECONOMÍA (conversación de 12 turnos) =====\n  before (reenvío completo): ~${before} tokens\n  after  (compactado):       ~${after} tokens\n  reducción: ${Math.round((1 - after / before) * 100)}%\n`);
});

test("rules: el guard de navegación / no-repetir / parar a tiempo están en el prompt", () => {
  const b = rulesBlock();
  assert.ok(/NUNCA navegues a un PDF\/ayuda\/encuesta\/redes/.test(b));
  assert.ok(/NO REPITAS/.test(b));
  assert.ok(/PARA A TIEMPO/.test(b));
});
