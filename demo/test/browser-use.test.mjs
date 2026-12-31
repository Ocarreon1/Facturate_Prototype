// App 4 · Browser Use simulado, datos sintéticos. Ninguna prueba sale a internet.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserUseFlow, readOutcome, nextStep, previewProblem, ticketFrom, verifyFill, sameValue, safePortalUrl, fillPrompt } from "../core/browser-use-flow.mjs";
import { BrowserUseClient, BrowserUseError, readPageOverCdp, pressFinalOverCdp } from "../core/browser-use-client.mjs";
import { createApp } from "../server.mjs";

const profile = { rfc: "XAXX010101000", legalName: "PERSONA DE PRUEBA", postalCode: "06600", taxRegime: "626 · Régimen Simplificado de Confianza", cfdiUse: "G03 · Gastos en general", email: "pruebas@example.invalid" };
const ticket = { portalUrl: "https://facturas.example.invalid/", merchant: "Tienda Demo", ticketNumber: "000010105", total: "402.00", purchaseDate: "2026-12-02" };
const campos = [["rfc", "XAXX010101000"], ["ticketNumber", "10105"], ["total", "$402.00"], ["purchaseDate", "02/12/2026"]].map(([dato, valor]) => ({ dato, valor }));
const page = { fields: ["XAXX010101000", "10105", "402.00", "02/12/2026"].map(value => ({ label: "", value })), text: "", urls: ["https://facturas.example.invalid/"] };
const ready = { status: "completed", output: { estado: "listo_para_enviar", mensaje: "Listo", boton_final: "Facturar", campos } };
const sent = { pressed: true, before: "Facturar", after: "Facturar\nSu factura ha sido enviada", dialogs: [], problem: "" };

function fake(results, over = {}) {
  const calls = { runs: [], presses: [], cancel: 0, close: 0 };
  return { calls,
    startRun: async (o) => { calls.runs.push(o); return { id: "run_" + calls.runs.length, sessionId: o.sessionId || "ses_" + calls.runs.length, status: "queued" }; },
    runBrowser: async () => ({ id: "nav_" + (calls.runs.at(-1).sessionId || "ses_" + calls.runs.length), liveUrl: "https://live.browser-use.com/x" }),
    getRun: async () => { const r = results[calls.runs.length - 1]; if (r instanceof Error) throw r; return r; },
    cancelRun: async () => { calls.cancel++; }, stopBrowser: async () => { calls.close++; },
    readPage: async () => page,
    // Imita al real: primero comprueba la página y solo después pulsa.
    pressFinal: async (sessionId, o) => { const problem = o.check(page); if (problem) return { pressed: false, problem }; calls.presses.push({ sessionId, ...o }); return sent; },
    downloadInvoice: async () => ({ files: {}, problem: "" }), ...over };
}
async function setup(results, over, opts = {}) {
  const client = fake(results, over);
  const flow = new BrowserUseFlow({ env: { ANTHROPIC_API_KEY: "x" }, client, pollMs: 0, sleep: async () => {}, readTicket: async () => ({ fields: { ...ticket } }), ...opts });
  const { id } = flow.start({ bytes: new Uint8Array([1]), mime: "image/jpeg", profile });
  const wait = async () => { await flow.jobs.get(id).task; return flow.get(id); };
  await wait();
  return { client, flow, id, wait };
}
const filled = async (...a) => { const s = await setup(...a); s.flow.confirm(s.id, { ticket }); s.job = await s.wait(); return s; };
const uncertain = { pressed: true, before: "", after: "", dialogs: [], problem: "Se cortó" };

test("leer el ticket no abre Browser Use: primero revisa la persona", async () => {
  const { flow, id, client } = await setup([]);
  assert.equal(flow.get(id).state, "revisar_datos"); assert.equal(client.calls.runs.length, 0);
});

test("con una sola confirmación llena, solicita una vez y avisa sin declarar éxito", async () => {
  const { flow, id, client, job } = await filled([ready]);
  assert.equal(client.calls.runs.length, 1); assert.match(client.calls.runs[0].task, /NO pulses el botón/);
  assert.equal(client.calls.presses.length, 1);
  assert.deepEqual([client.calls.presses[0].sessionId, client.calls.presses[0].label, client.calls.presses[0].hosts], ["nav_ses_1", "Facturar", ["facturas.example.invalid"]]);
  assert.equal(job.state, "pendiente_verificacion"); assert.equal(job.submission.result, "confirmado_por_portal"); assert.equal(client.calls.close, 1);
  assert.ok(job.events.some(e => /Revisa tu correo/.test(e.message))); assert.match(job.events.at(-1).message, /No pude descargar/);
  assert.throws(() => flow.confirm(id, { ticket }), /no corresponde/); assert.throws(() => flow.retry(id), /no corresponde/);
  assert.equal(flow.verify(id, { arrived: true }).state, "factura_recibida");
});

test("descarga: guarda solo el XML de este ticket, y con él ya no permite pedir otra factura", async () => {
  const xml = (total, rfc = "XAXX010101000") => Buffer.from(`<cfdi:Comprobante SubTotal="1.00" Total="${total}"><cfdi:Emisor Rfc="AAA010101AAA"/><cfdi:Receptor Rfc="${rfc}"/><tfd:TimbreFiscalDigital UUID="00000000-0000-4000-8000-000000000001"/></cfdi:Comprobante>`);
  const good = xml(ticket.total), offer = (list) => ({ downloadInvoice: async (_, o) => { const files = {}; for (const b of list) if (!files.xml && o.accept("xml", b)) files.xml = b; files.pdf = Buffer.from("%PDF-1.4"); return { files, problem: "" }; } });
  const a = await filled([ready], offer([xml("999.99"), xml(ticket.total, "BBB010101BBB"), good]));
  assert.deepEqual(a.job.files.sort(), ["pdf", "xml"]); assert.equal(a.flow.file(a.id, "xml").bytes, good); assert.match(a.flow.file(a.id, "xml").name, /^factura-0000.*\.xml$/);
  assert.equal(a.job.state, "factura_recibida"); assert.equal(a.job.verification.by, "xml"); assert.equal(a.client.calls.close, 1); assert.equal(JSON.stringify(a.job).includes("Comprobante"), false);
  assert.throws(() => a.flow.verify(a.id, { arrived: false })); assert.throws(() => a.flow.retry(a.id, { profile })); assert.throws(() => a.flow.file(a.id, "otro"), /no está disponible/);
  const b = await filled([ready], offer([xml("999.99")])); assert.deepEqual(b.job.files, ["pdf"]); assert.equal(b.job.state, "pendiente_verificacion"); assert.match(b.job.events.at(-1).message, /no coincide/);
  // Si la descarga falla, la factura sigue solicitada y no se pulsa nada más.
  const c = await filled([ready], { downloadInvoice: async () => { throw new Error("Se cortó"); } }); assert.equal(c.job.state, "pendiente_verificacion"); assert.equal(c.client.calls.presses.length, 1); assert.equal(c.client.calls.close, 1);
  // Si el portal guarda otro correo, se avisa sin mostrar ninguno.
  const d = await filled([{ ...ready, output: { ...ready.output, otro_correo: true } }]); assert.equal(d.job.otherEmail, true); assert.match(d.job.events.map(e => e.message).join(" "), /guardado otro correo/); assert.equal(a.job.otherEmail, false);
  let tried = 0; await filled([ready], { pressFinal: async () => uncertain, downloadInvoice: async () => { tried++; } }); assert.equal(tried, 0);
});

test("resultado incierto: no se repite solo; otro intento solo si la persona dice que no llegó y lo pide", async () => {
  let n = 0;
  const { flow, id, client, job, wait } = await filled([ready, ready], { pressFinal: async () => { n++; return uncertain; } });
  assert.equal(job.state, "pendiente_verificacion"); assert.equal(job.submission.result, "sin_confirmacion");
  assert.equal(client.calls.close, 0); assert.ok(job.liveUrl); assert.throws(() => flow.retry(id));
  assert.equal(flow.verify(id, { arrived: false }).state, "sin_factura"); assert.equal(client.calls.close, 1); await wait(); assert.equal(n, 1);
  const again = flow.retry(id); assert.equal(again.state, "revisar_datos"); assert.equal(n, 1);
  assert.throws(() => flow.retry(id), /otro intento/);
  flow.confirm(again.id, { ticket }); await flow.jobs.get(again.id).task; assert.equal(n, 2);
});

test("si los datos cambiaron o no se pudo leer la página, no solicita y permite otro intento", async () => {
  const s = await filled([ready], { pressFinal: async (_, o) => ({ pressed: false, problem: o.check({ ...page, fields: [] }) }) });
  assert.equal(s.job.state, "no_solicitada"); assert.match(s.job.submission.message, /cambiaron/); assert.equal(s.client.calls.close, 1);
  assert.equal(s.flow.retry(s.id).state, "revisar_datos");
  const t = await filled([ready], { readPage: async () => { throw new Error("x"); } });
  assert.equal(t.job.state, "no_solicitada"); assert.equal(t.client.calls.presses.length, 0);
});

const data = { ticket, profile };
const preview = "Vista previa\nRFC: XAXX010101000\nUso CFDI: G03\nRegimen fiscal: 626\nCódigo postal: 06600\nSubtotal: MX$346.55\nTOTAL: MX$402.00\nCancelar\nContinuar";
test("confirmaciones: sigue la vista previa correcta y se detiene ante cualquier dato distinto", () => {
  const ask = (text, buttons = ["cancelar", "continuar"]) => nextStep({ dialogs: [{ text, buttons }], fresh: "" }, data);
  assert.equal(ask(preview).press.label, "continuar");
  assert.equal(ask("Información importante\nFavor de revisar bien sus datos y el uso del CFDI.", ["cancelar", "facturar"]).press.label, "facturar");
  for (const [a, b, why] of [["XAXX010101000", "XEXX010101000", /RFC/], ["402.00", "02.00", /total/], ["06600", "06700", /código postal/], ["626", "601", /régimen/], ["G03", "G01", /uso/]]) assert.match(ask(preview.replace(a, b)).stop, why);
  assert.equal(previewProblem("¿Desea continuar?", data), "");
});

test("confirmaciones: no acepta errores, registros ni ventanas desconocidas, y reconoce el resultado", () => {
  const see = (text, buttons) => nextStep({ dialogs: [{ text, buttons }], fresh: "" }, data);
  assert.ok(see("Error: ticket inválido. ¿Continuar?", ["cancelar", "continuar"]).stop);
  assert.ok(see("Para continuar debe crear una cuenta", ["cancelar", "aceptar"]).stop);
  assert.ok(see("Se eliminará la solicitud", ["cancelar", "aceptar"]).stop);
  assert.ok(see("Elige una opción", ["opción a", "opción b"]).stop);
  assert.ok(see("Se ha generado la factura con el número de transacción 1", ["listo"]).done);
  // Pregunta que menciona la factura: es una confirmación, no el resultado.
  assert.ok(see("Una factura generada no podrá modificarse. ¿Continuar?", ["cancelar", "continuar"]).press);
  assert.deepEqual(nextStep({ dialogs: [], fresh: "" }, data), {});
  assert.ok(nextStep({ dialogs: [], fresh: "Los archivos PDF y XML de su factura se encuentran disponibles." }, data).done);
});

test("La Comer: corrige la dirección, exige 22 dígitos y avisa que «Enviar» factura", async () => {
  const n = "1234567890123456789012", t = ticketFrom({ merchant: "Sumesa", total: "100.00", ticketNumber: "55", portalUrl: "www.lacomer.com.mx", receiptText: "", billingIdentifiers: [{ label: "Código de barras", kind: "barcode", value: n }] });
  assert.equal(t.ticketNumber, n); assert.match(t.portalUrl, /emision-cfdiwebangular\/#\/lacomer$/);
  assert.match(fillPrompt({ ticket: t, profile }), /FACTURA en el mismo clic/); assert.doesNotMatch(fillPrompt({ ticket, profile }), /La Comer/);
  const s = await setup([ready]);
  assert.throws(() => s.flow.confirm(s.id, { ticket: { ...t, ticketNumber: "123" } }), /22 dígitos/); assert.equal(s.client.calls.runs.length, 0);
  // En esa pantalla el RFC del cliente solo aparece en la dirección.
  assert.equal(verifyFill({ expected: { ...t, ...profile }, page: { fields: [{ label: "", value: n }], text: "", urls: ["https://www.lacomer.com.mx/x/#/lacomer/XAXX010101000/ticket"] } }).ok, true);
});

test("dirección: respeta http solo cuando el ticket lo imprime así", () => {
  const f = (portalUrl, receiptText) => ticketFrom({ merchant: "Gasolinera", total: "10.00", billingIdentifiers: [], portalUrl, receiptText }).portalUrl;
  assert.equal(f("https://gas.example.invalid:8088/FE/", "factura en linea:\nhttp://gas.example.invalid:8088/\nFE/"), "http://gas.example.invalid:8088/FE/");
  assert.equal(f("https://gas.example.invalid/FE/", "https://gas.example.invalid/FE/"), "https://gas.example.invalid/FE/");
  assert.equal(f("https://gas.example.invalid/FE/", "www.gas.example.invalid"), "https://gas.example.invalid/FE/");
  assert.equal(f("https://gas.example.invalid/FE/", "http://otro.example.invalid/FE/"), "https://gas.example.invalid/FE/");
});

test("conexión: sin proxy si el portal usa otro puerto, y un solo cambio si el proxy falla antes de cargar", async () => {
  const blocked = { status: "failed", failure_reason: "net::ERR_SOCKS_CONNECTION_FAILED", output: { estado: "necesita_persona", mensaje: "No abrió", campos: [] } };
  const run = async (replies, t = ticket) => { const s = await setup(replies); s.flow.confirm(s.id, { ticket: t }); const job = await s.wait(); return { ...s, used: s.client.calls.runs.map(r => r.proxyCountry), job }; };
  const a = await run([ready], { ...ticket, portalUrl: "https://facturas.example.invalid:9308/facturar/" }); assert.deepEqual(a.used, [null]);
  const b = await run([blocked, ready]); assert.deepEqual(b.used, ["mx", null]); assert.equal(b.client.calls.presses.length, 1); assert.equal(b.job.state, "pendiente_verificacion");
  const c = await run([blocked, blocked, ready]); assert.equal(c.used.length, 2); assert.equal(c.job.state, "necesita_persona"); assert.equal(c.client.calls.presses.length, 0);
  // Browser Use también puede terminar «completed» y contar el fallo en el mensaje.
  const told = { status: "completed", output: { estado: "necesita_persona", mensaje: "La página no abrió tras dos intentos: net::ERR_SOCKS_CONNECTION_FAILED.", campos: [] } };
  const e = await run([told, ready]); assert.deepEqual(e.used, ["mx", null]); assert.equal(e.client.calls.presses.length, 1);
  const g = await run([told, told, ready]); assert.equal(g.used.length, 2); assert.equal(g.job.state, "necesita_persona"); assert.equal(g.client.calls.presses.length, 0);
  // Si ya se había escrito algo, no se vuelve a empezar solo.
  const d = await run([{ ...blocked, output: { ...blocked.output, campos: [{ dato: "rfc", valor: "XAXX010101000" }] } }, ready]); assert.equal(d.used.length, 1); assert.equal(d.client.calls.presses.length, 0);
});

test("reconoce «timbrado correctamente» y no lo confunde con un fallo", () => {
  const see = (after) => readOutcome({ pressed: true, before: "", after }).result;
  assert.equal(see("Ticket timbrado correctamente\nDescargar:\nPDF XML\nFinalizar proceso"), "confirmado_por_portal");
  assert.equal(see("Error: el ticket no fue timbrado correctamente"), "sin_confirmacion");
  assert.notEqual(see("La factura no ha sido generada"), "confirmado_por_portal");
  assert.equal(see("El ticket no pudo ser timbrado correctamente"), "sin_confirmacion");
});

test("La Comer: el aviso al consultar el ticket es un rechazo seguro, sin factura", async () => {
  const n = "1234567890123456789012", t = { merchant: "La Comer", total: "100.00", ticketNumber: n, portalUrl: "https://www.lacomer.com.mx/emision-cfdiwebangular/#/lacomer" };
  const text = "i\nAviso al consultar ticket\nTransacción de mes o meses pasados\nListo", dialogs = [{ text, buttons: ["listo"] }];
  assert.ok(nextStep({ dialogs, fresh: text }, { ticket: t, profile }).done); assert.ok(nextStep({ dialogs, fresh: text }, data).stop); // en otro portal sigue siendo desconocida
  const run = async (extra) => { const s = await setup([{ status: "completed", output: { estado: "listo_para_enviar", mensaje: "", boton_final: "Enviar", campos: [] } }], { readPage: async () => ({ fields: [{ label: "Ticket", value: n }], text: "", urls: ["https://www.lacomer.com.mx/x/#/lacomer/XAXX010101000/ticket"] }), pressFinal: async () => ({ pressed: true, before: "", after: text, dialogs: [], confirms: [], ...extra }) });
    s.flow.confirm(s.id, { ticket: t }); return { ...s, job: await s.wait() }; };
  const a = await run(); assert.equal(a.job.state, "rechazada"); assert.equal(a.job.submission.result, "rechazado_antes_de_facturar"); assert.match(a.job.events.at(-1).message, /no se emitió factura.*mes anterior/); assert.equal(a.client.calls.close, 1);
  // Si ya se había confirmado algo, el resultado sigue siendo incierto.
  assert.equal((await run({ confirms: ["aceptar"] })).job.state, "pendiente_verificacion");
});

test("lectura: usa la referencia impresa, la forma de pago y señala lo que no coincidió entre dos lecturas", async () => {
  const f = (v) => ({ ...ticket, total: v, paymentForm: "04", billingIdentifiers: [{ label: "Facturacion Electronica con RE", kind: "other", value: "0103" }] });
  assert.deepEqual([ticketFrom(f("402.00")).referencia, ticketFrom(f("402.00")).paymentForm], ["0103", "04 · Tarjeta de crédito"]);
  let i = 0; const { flow, id } = await setup([], {}, { readTicket: async () => ({ fields: f(i++ ? "482.00" : "402.00") }) });
  assert.deepEqual(flow.get(id).doubts, ["total"]);
});

test("lectura: el esquema respeta los límites de Anthropic y el error dice la causa sin mostrar el ticket", async () => {
  const { READER_SCHEMA } = await import("../core/real-adapters.mjs"); let unions = 0;
  const walk = (o) => { if (!o || typeof o !== "object") return; if (Array.isArray(o.type) || o.anyOf) { unions++; assert.equal(o.enum, undefined, "enum junto a una lista de tipos"); } Object.values(o).forEach(walk); };
  walk(READER_SCHEMA); assert.ok(unions <= 16);
  const log = console.error, lines = []; console.error = (...a) => lines.push(a.join(" "));
  try {
    const { flow, id, client } = await setup([], {}, { readTicket: async () => { throw new Error('Anthropic 400: {"error":{"message":"esquema no válido"}}'); } });
    assert.equal(flow.get(id).state, "error"); assert.match(flow.get(id).events.at(-1).message, /no aceptó la solicitud/); assert.equal(client.calls.runs.length, 0);
    assert.match(lines.join(), /400 esquema no válido/);
  } finally { console.error = log; }
});

test("datos fiscales distintos o ticket ya facturado: se detiene sin solicitar", async () => {
  const a = await filled([{ status: "completed", output: { estado: "datos_distintos", mensaje: "El portal muestra otro código postal", campos: [] } }, ready]);
  assert.equal(a.job.state, "necesita_persona"); assert.equal(a.client.calls.presses.length, 0);
  a.flow.resume(a.id, { profile: { ...profile, postalCode: "06700" } }); await a.wait(); assert.match(a.client.calls.runs[1].task, /06700/);
  const b = await filled([{ status: "completed", output: { estado: "ya_facturado", mensaje: "Ya fue generada", campos: [] } }]);
  assert.equal(b.job.state, "rechazada"); assert.equal(b.client.calls.presses.length, 0);
});

test("interpreta la respuesta del portal sin inventar éxito", () => {
  const r = (after, dialogs = []) => readOutcome({ pressed: true, before: "Facturar", after: "Facturar\n" + after, dialogs }).result;
  assert.equal(r("Factura generada con éxito"), "confirmado_por_portal");
  assert.equal(r("Error: el código postal no coincide"), "rechazado_por_portal");
  assert.equal(r("Error: la factura enviada anteriormente"), "sin_confirmacion");
  assert.equal(r(""), "sin_confirmacion"); assert.equal(r("¿Desea continuar?"), "sin_confirmacion");
  assert.equal(readOutcome({ pressed: false, after: "Factura generada" }).result, "no_se_pulso");
});

test("un valor distinto bloquea el envío", async () => {
  const bad = { ...ready, output: { ...ready.output, campos: campos.map(c => c.dato === "purchaseDate" ? { ...c, valor: "03/12/2026" } : c) } };
  const { flow, id, job } = await filled([bad]);
  assert.equal(job.state, "necesita_persona"); assert.match(job.needs.message, /Fecha de compra/); assert.throws(() => flow.submit(id));
});

test("detecta el ticket recortado aunque Browser Use diga que está completo", () => {
  const expected = { ...ticket, ...profile };
  const cut = { ...page, fields: page.fields.map(f => f.value === "10105" ? { ...f, value: "0000101" } : f) };
  assert.equal(verifyFill({ expected, reported: campos, page }).ok, true);
  const r = verifyFill({ expected, reported: campos, page: cut });
  assert.equal(r.ok, false); assert.equal(r.rows.find(x => x.key === "ticketNumber").status, "distinto");
  const total = { ...page, fields: page.fields.map(f => f.value === "402.00" ? { ...f, value: "02.00" } : f) };
  assert.equal(verifyFill({ expected, reported: campos, page: total }).ok, false);
  assert.equal(verifyFill({ expected, reported: [], page: null }).ok, false);
});

test("el RFC del comercio no se envía a Browser Use y, si aparece como receptor, bloquea", () => {
  const t = { ...ticket, merchantRfc: "AAA010101AAA" }, prompt = fillPrompt({ ticket: t, profile });
  assert.doesNotMatch(prompt, /AAA010101AAA/); assert.match(prompt, /es el del CLIENTE: XAXX010101000/);
  const expected = { ...t, ...profile };
  for (const bad of [{ ...page, text: "Referencia: 10105 RFC: AAA010101AAA Importe: 402.00" }, { ...page, fields: [...page.fields, { label: "RFC", value: "AAA010101AAA" }] }]) {
    const r = verifyFill({ expected, reported: campos, page: bad });
    assert.equal(r.ok, false); assert.match(r.problems.join(), /RFC del comercio/);
  }
  assert.equal(verifyFill({ expected, reported: campos, page }).ok, true);
});

test("compara formatos equivalentes sin aceptar valores distintos", () => {
  assert.ok(sameValue("taxRegime", profile.taxRegime, "626 - Régimen Simplificado de Confianza"));
  assert.ok(sameValue("cfdiUse", profile.cfdiUse, "Gastos en general")); assert.ok(!sameValue("cfdiUse", profile.cfdiUse, "G01"));
  assert.ok(!sameValue("total", "402.00", "2.00")); assert.ok(!sameValue("postalCode", "06600", "06601"));
});

test("si Browser Use envió sin permiso, se bloquea y se avisa", async () => {
  const { flow, id, job } = await filled([{ status: "completed", output: { estado: "ya_se_envio", mensaje: "Factura generada", campos: [] } }]);
  assert.equal(job.state, "pendiente_verificacion"); assert.equal(job.submissionLocked, true);
  assert.match(job.events.at(-1).message, /antes de comprobar los datos/); assert.throws(() => flow.submit(id));
});

test("CAPTCHA: pide ayuda y continúa en la misma sesión", async () => {
  const { flow, id, client, job, wait } = await filled([{ status: "completed", output: { estado: "necesita_persona", mensaje: "CAPTCHA de imagen", campos: [] } }, ready]);
  assert.equal(job.state, "necesita_persona"); assert.match(job.liveUrl, /^https:\/\/live\.browser-use\.com/); assert.equal(client.calls.close, 0);
  flow.resume(id, { note: "ya lo resolví" }); assert.equal((await wait()).state, "pendiente_verificacion");
  assert.equal(client.calls.runs[0].sessionId, null); assert.equal(client.calls.runs[1].sessionId, "ses_1"); assert.match(client.calls.runs[1].task, /no la recargues/); assert.match(client.calls.runs[0].task, /^Abre https:\/\/facturas/);
});

test("el rechazo del portal termina el trabajo sin envío", async () => {
  const { client, job } = await filled([{ status: "completed", output: { estado: "rechazado", mensaje: "Ticket no facturable", campos: [] } }]);
  assert.equal(job.state, "rechazada"); assert.equal(client.calls.close, 1); assert.equal(client.calls.runs.length, 1);
});

test("un ticket ya enviado se reconoce tras reiniciar, sin guardar datos fiscales", async () => {
  const ledgerFile = join(mkdtempSync(join(tmpdir(), "fac-")), "envios.jsonl");
  const a = await filled([ready], {}, { ledgerFile });
  assert.doesNotMatch(readFileSync(ledgerFile, "utf8"), /XAXX|10105|example/);
  const b = await setup([ready], {}, { ledgerFile });
  assert.throws(() => b.flow.confirm(b.id, { ticket: { ...ticket, ticketNumber: "10105", purchaseDate: "02/12/2026" } }), e => e.duplicate === true);
  assert.equal(b.client.calls.runs.length, 0);
});

test("detener durante el llenado cancela; durante el envío queda por verificar", async () => {
  const a = await setup([{ status: "running" }], {}, { sleep: () => new Promise(r => setTimeout(r, 2)) });
  a.client.cancelRun = async () => { a.client.calls.cancel++; a.client.getRun = async () => ({ status: "cancelled" }); };
  a.flow.confirm(a.id, { ticket }); await new Promise(r => setTimeout(r, 15));
  assert.equal((await a.flow.cancel(a.id)).state, "cancelada"); await a.wait();
  assert.equal(a.flow.get(a.id).state, "cancelada"); assert.ok(a.client.calls.cancel >= 1);

  const b = await setup([ready], { pressFinal: () => new Promise(r => setTimeout(() => r(sent), 40)) });
  b.flow.confirm(b.id, { ticket }); for (let i = 0; i < 50 && b.flow.get(b.id).state !== "enviando"; i++) await new Promise(r => setTimeout(r, 1));
  assert.equal((await b.flow.cancel(b.id)).state, "pendiente_verificacion");
  b.flow.verify(b.id, { arrived: false }); await b.wait(); assert.equal(b.flow.get(b.id).state, "sin_factura");
});

test("los datos personales no aparecen en el avance ni en el perfil público", async () => {
  const { job } = await filled([{ status: "failed", failure_reason: "Error con XAXX010101000 y pruebas@example.invalid", output: null }]);
  assert.doesNotMatch(JSON.stringify({ ...job, ticket: null }), /XAXX010101000|pruebas@example\.invalid/);
});

test("solo se aceptan portales públicos", () => {
  for (const u of ["http://localhost/", "http://127.0.0.1/", "http://[::1]/", "file:///etc/passwd", "javascript:alert(1)", "https://a:b@example.com/", "http://metadata.internal/"]) assert.equal(safePortalUrl(u), null, u);
  assert.equal(safePortalUrl("facturas.example.com"), "https://facturas.example.com/");
  assert.doesNotMatch(fillPrompt({ ticket, profile }), /undefined/);
});

/** API simulada: `reply(método, ruta, cuerpo)` devuelve [estado, objeto]. */
const api = (reply, seen = []) => Object.assign(new BrowserUseClient({ apiKey: "clave-sintetica", fetchImpl: async (u, o) => { const path = u.replace("https://api.browser-use.com/api/v4", ""), body = o.body && JSON.parse(o.body); seen.push({ method: o.method, path, body, headers: o.headers }); const [status, data] = reply(o.method, path, body); return new Response(JSON.stringify(data), { status }); } }), { seen });

test("cliente: usa las rutas documentadas, no reintenta y no filtra la clave", async () => {
  const run = { id: "r1", sessionId: "s1", status: "queued" }, a = api(() => [200, run]);
  await a.startRun({ task: "t", schema: {}, model: "bu-4.0", maxUsd: 1.5, keepAlive: 900, proxyCountry: null, record: true });
  assert.deepEqual([a.seen[0].method, a.seen[0].path], ["POST", "/runs"]); assert.equal(a.seen[0].headers["X-Browser-Use-API-Key"], "clave-sintetica");
  // Sin proxy se pide null de forma explícita: si se omite, Browser Use sale por Estados Unidos.
  assert.deepEqual(a.seen[0].body, { task: "t", outputSchema: {}, model: "bu-4.0", maxCostUsd: 1.5, keepAlive: 900, browserSettings: { proxyCountryCode: null, record: true } });
  await a.startRun({ task: "sigue", schema: {}, sessionId: "s1", model: "bu-4.0" }); assert.deepEqual(a.seen[1].body, { task: "sigue", outputSchema: {}, sessionId: "s1" });
  const down = api(() => [500, { detail: "clave-sintetica" }]); await assert.rejects(down.startRun({ task: "t" }), e => e.uncertain && !e.message.includes("clave-sintetica")); assert.equal(down.seen.length, 1);
  await assert.rejects(api(() => [401, {}]).getRun("r1"), e => !e.uncertain && /BROWSER_USE_API_KEY/.test(e.message));
  await assert.rejects(api(() => [402, { detail: { message: "monthly spend limit reached" } }]).startRun({ task: "t" }), /402.*monthly spend/);
  const b = api((m, p) => [200, /status$/.test(p) ? { status: "completed" } : /events/.test(p) ? { events: [{ type: "run.started", data: {} }, { type: "browser.ready", data: { browser_session_id: "n1", live_view_url: "https://live.browser-use.com/?t=1" } }] } : { status: "completed", output: { estado: "x" }, error: null, stepCount: 7 }]);
  assert.deepEqual(await b.getRun("r1"), { status: "completed", output: { estado: "x" }, failure_reason: "", steps: 7 }); assert.deepEqual(await b.runBrowser("r1"), { id: "n1", liveUrl: "https://live.browser-use.com/?t=1" });
  assert.equal(await api((m, p) => [200, p.startsWith("/sessions") ? { totalCostUsd: "0.120000" } : { browserCost: "0.01", proxyCost: "0.02" }]).cost({ sessions: ["s"], browsers: ["n"] }), 0.15);
});

test("cliente: solo se conecta a navegadores de Browser Use, por conexión cifrada y sin mostrar el token", async () => {
  for (const cdpUrl of ["https://browser-use.com.malo.invalid/x?token=SECRETO", "http://a.cdp.browser-use.com/?token=SECRETO", "ws://a.cdp.browser-use.com"]) await assert.rejects(api(() => [200, { status: "active", cdpUrl }]).readPage("n"), e => /no válida/.test(e.message) && !/SECRETO/.test(e.message));
  assert.equal(await api(() => [200, { status: "active", cdpUrl: "https://a.cdp.browser-use.com/?token=1" }])._address("n"), "wss://a.cdp.browser-use.com/?token=1");
  await assert.rejects(api(() => [200, { status: "active", cdpUrl: null }]).readPage("n"), /acceso completo/); await assert.rejects(api(() => [200, { status: "stopped" }]).readPage("n"), /ya se cerró/);
});

test("cliente: detener exige la confirmación «stopped» y la prueba de conexión siempre detiene el navegador", async () => {
  await assert.rejects(api(() => [200, { status: "active" }]).stopBrowser("n"), /no confirmó/);
  const c = api((m) => [200, m === "PATCH" ? { status: "stopped" } : { id: "n", status: "active", cdpUrl: "https://malo.invalid" }]), r = await c.selfCheck();
  assert.equal(r.ok, false); assert.equal(r.stopped, true); assert.deepEqual(c.seen.at(-1).body, { action: "stop" }); assert.equal(c.seen.filter(x => x.method === "POST").length, 1);
  // Vale cualquier texto de example.com; no vale otra dirección ni una página vacía.
  const check = async (urls, text) => { const c = api((m) => [200, { id: "n", status: m === "PATCH" ? "stopped" : "active" }]); c.driver = () => ({ goto: async () => ({}) }); let n = 0; c.readPage = async () => { if (n++) throw new Error("no se leyó"); return { fields: [], text, urls }; }; return c.selfCheck(); };
  assert.equal((await check(["https://example.com/"], "Otro texto")).ok, true); const [x, y] = await Promise.all([check(["https://otro.invalid/"], "Example Domain"), check(["https://example.com/"], " ")]); assert.equal(x.ok, false); assert.equal(y.ok, false); assert.equal(x.stopped, true);
  const lost = api((m) => m === "POST" ? [504, {}] : [200, { items: [{ id: "n9", status: "active", startedAt: "hoy" }] }]); await assert.rejects(lost.selfCheck(), /n9 \(hoy\)/); assert.deepEqual(lost.seen.map(x => x.method), ["POST", "GET"]);
});

test("si no se confirma el cierre, se reintenta solo el cierre y se avisa con el identificador", async () => {
  let n = 0; const { job, client } = await filled([ready], { stopBrowser: async () => { n++; throw new BrowserUseError("x", { status: 500, uncertain: true }); } });
  assert.equal(n, 3); assert.equal(client.calls.presses.length, 1); assert.match(job.events.map(e => e.message).join(" "), /nav_ses_1.*siga cobrando/);
});

test("lectura independiente: conecta con encabezado, solo lee y junta los campos", async () => {
  const methods = []; let key;
  const server = http.createServer();
  server.on("upgrade", (req, sock) => {
    key = req.headers["x-api-key"];
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64")}\r\n\r\n`);
    let buf = Buffer.alloc(0); sock.on("error", () => {});
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (buf.length < 2) return; let len = buf[1] & 127, o = 2; if (len === 126) { len = buf.readUInt16BE(2); o = 4; }
        if (buf.length < o + 4 + len) return;
        const op = buf[0] & 15, mask = buf.subarray(o, o + 4), data = Buffer.from(buf.subarray(o + 4, o + 4 + len).map((b, i) => b ^ mask[i % 4])); buf = buf.subarray(o + 4 + len);
        if (op === 8) return sock.end(); if (op !== 1) continue;
        const m = JSON.parse(data); methods.push(m.method);
        const result = { "Target.getTargets": { targetInfos: [{ type: "page", targetId: "T", url: "https://facturas.example.invalid/" }, { type: "page", targetId: "B", url: "about:blank" }] }, "Target.attachToTarget": { sessionId: "S" }, "Runtime.evaluate": { result: { value: { fields: [{ label: "RFC", value: "XAXX010101000" }], text: "hola", url: "https://facturas.example.invalid/" } } } }[m.method] || {};
        const out = Buffer.from(JSON.stringify({ id: m.id, result }));
        sock.write(Buffer.concat([out.length < 126 ? Buffer.from([0x81, out.length]) : Buffer.from([0x81, 126, out.length >> 8, out.length & 255]), out]));
      }
    });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  try {
    const p = await readPageOverCdp(`ws://127.0.0.1:${server.address().port}/`, { "x-api-key": "k" });
    assert.equal(key, "k"); assert.equal(p.fields[0].value, "XAXX010101000");
    assert.deepEqual(methods, ["Target.getTargets", "Target.attachToTarget", "Runtime.evaluate", "Target.detachFromTarget"]);
  } finally { server.closeAllConnections(); server.close(); }
});

test("servidor: exige contraseña, bloquea otros sitios y ya no expone la lista de trabajos", async () => {
  const listen = async (env) => { const s = createApp({ env, flow: new BrowserUseFlow({ env, client: fake([]) }) }); await new Promise(r => s.listen(0, "127.0.0.1", r)); return [s, `http://127.0.0.1:${s.address().port}`]; };
  const [a, base] = await listen({ APP_PASSWORD: "ñandú-sintética" }), [b, open] = await listen({ RENDER: "true" });
  const auth = { authorization: "Basic " + Buffer.from("x:ñandú-sintética").toString("base64") };
  try {
    assert.equal((await fetch(base + "/live")).status, 401); assert.equal((await fetch(base + "/healthz")).status, 200);
    assert.equal((await fetch(base + "/live", { headers: { authorization: "Basic " + Buffer.from("x:otra").toString("base64") } })).status, 401);
    assert.equal((await fetch(base + "/live", { headers: auth })).status, 200); assert.equal((await fetch(base + "/api/jobs", { headers: auth })).status, 404);
    assert.equal((await fetch(base + "/api/retry", { method: "POST", headers: { ...auth, "content-type": "application/json", "sec-fetch-site": "cross-site" }, body: "{}" })).status, 403);
    assert.equal((await fetch(open + "/live")).status, 503);
  } finally { a.close(); b.close(); }
});

// Chrome real con una página sintética local. Se omite donde no hay Chrome.
const CHROME = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(p => p && existsSync(p));
test("clic final en Chrome: un solo clic, solo en el portal comprobado y solo si hay un único botón", { skip: !CHROME }, async () => {
  let hits = 0, loaded = () => {};
  const html = (extra = "", handler = "send()") => `<!doctype html><input aria-label="RFC" value="XAXX010101000"><button disabled>Facturar</button><button style="display:none">Facturar</button><button onclick="${handler}"> Facturar </button>${extra}<p id=o></p><script>async function send(){o.textContent="Cargando...";await fetch("/hit",{method:"POST"});setTimeout(()=>o.textContent="Factura generada con éxito",300)}</script>`;
  const pages = { "/ok": html(), "/confirma": html("", "if(confirm('¿Facturar?')){send()} if(confirm('¿Otra vez?')){send()}"), "/doble": html("<button onclick='send()'>Facturar</button>"), "/sin": "<p>Example Domain</p>" };
  const link = "<a href='/sin'><span>Facturar</span></a>"; pages["/menu"] = html(`<nav>${link}</nav>`); pages["/menu-doble"] = html(`<nav>${link}</nav><button onclick='send()'>Facturar</button>`); pages["/fuera"] = html(link);
  // Como OfficeMax: Facturar → vista previa → última confirmación → descarga.
  const chain = (total) => `<!doctype html><button onclick="p.classList.add('show')">Facturar</button><style>.modal{display:none}.modal.show{display:block}</style>
    <div class=modal id=p><div>Vista previa</div><div>RFC: XAXX010101000</div><div>TOTAL: MX$${total}</div><button>Cancelar</button><button onclick="p.classList.remove('show');q.classList.add('show')">Continuar</button></div>
    <div class=modal id=q><div>Favor de revisar bien sus datos y el uso del CFDI.</div><button>Cancelar</button><button onclick="q.classList.remove('show');fetch('/hit',{method:'POST'});o.textContent='Cargando...';setTimeout(()=>o.textContent='Los archivos PDF y XML de su factura se encuentran disponibles.',600)">Facturar</button></div><p id=o></p>`;
  pages["/cadena"] = chain("402.00"); pages["/otro-total"] = chain("999.00");
  // La ventana se queda abierta y cambia de texto: no debe pulsarse otra vez.
  pages["/terca"] = `<!doctype html><button onclick="d.show()">Facturar</button><dialog id=d><p>Confirme la solicitud</p><p>Revise sus datos</p><p id=k></p><button>Cancelar</button><button onclick="fetch('/hit',{method:'POST'});k.textContent='Un momento'">Confirmar</button></dialog>`;
  const site = http.createServer((q, r) => { if (q.url === "/hit") { hits++; return r.end("ok"); } if (q.url === "/loaded") { loaded(); return r.end("ok"); } r.setHeader("content-type", "text/html; charset=utf-8"); r.end(pages[q.url] ? pages[q.url] + "<script>addEventListener('load',()=>fetch('/loaded'))</script>" : ""); });
  await new Promise(r => site.listen(0, "127.0.0.1", r)); const host = `127.0.0.1:${site.address().port}`;
  const dir = mkdtempSync(join(tmpdir(), "chrome-")), chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  try {
    const ws = await new Promise((ok, bad) => { let b = ""; chrome.stderr.on("data", d => { b += d; const m = b.match(/ws:\/\/\S+/); if (m) ok(m[0]); }); chrome.on("exit", () => bad(new Error("Chrome no abrió"))); setTimeout(() => bad(new Error("Chrome tardó")), 20_000).unref(); });
    const api = `http://${new URL(ws).host}/json/`;
    const run = async (path, over = {}) => {
      const ready = new Promise(r => { loaded = r; }), t = await (await fetch(`${api}new?http://${host}${path}`, { method: "PUT" })).json(); await ready; hits = 0;
      const r = await pressFinalOverCdp(ws, {}, { label: "Facturar", hosts: [host], check: () => "", waitMs: 4000, pollMs: 250, ...over });
      await fetch(`${api}close/${t.id}`); return { ...r, hits };
    };
    const ok = await run("/ok"); assert.equal(ok.hits, 1, ok.problem); assert.equal(readOutcome(ok).result, "confirmado_por_portal");
    const c = await run("/confirma"); assert.equal(c.hits, 1, c.problem); assert.deepEqual(c.dialogs, ["¿Facturar?", "¿Otra vez?"]);
    const decide = (v) => nextStep(v, data);
    const all = await run("/cadena", { decide }); assert.equal(all.hits, 1, all.problem); assert.deepEqual(all.confirms, ["continuar", "facturar"]); assert.equal(readOutcome(all).result, "confirmado_por_portal");
    const bad = await run("/otro-total", { decide }); assert.equal(bad.hits, 0); assert.match(bad.stopped, /otro total/);
    const stuck = await run("/terca", { decide }); assert.equal(stuck.hits, 1); assert.equal(readOutcome(stuck).result, "sin_confirmacion");
    // Como gasofac.mx: el menú repite el texto del botón final. Solo se descarta la liga del menú que lleva a otra página.
    const nav = await run("/menu"); assert.equal(nav.hits, 1, nav.problem);
    for (const [path, over, why] of [["/doble", {}, /2 botones/], ["/menu-doble", {}, /2 botones/], ["/fuera", {}, /2 botones/], ["/sin", {}, /No encontré/], ["/ok", { hosts: ["otro.example.invalid"] }, /No encontré/], ["/ok", { check: () => "Los datos cambiaron" }, /cambiaron/]]) {
      const r = await run(path, over); assert.equal(r.hits, 0); assert.equal(r.pressed, false); assert.match(r.problem, why);
    }
  } finally { chrome.kill(); site.closeAllConnections(); site.close(); }
});
