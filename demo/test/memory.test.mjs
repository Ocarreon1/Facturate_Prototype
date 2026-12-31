// Memoria por comercio y agente explorador. Datos sintéticos; la IA está simulada y los portales son inventados.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Memory, fileBackend, postgresBackend, aliasOf, routeText } from "../core/memory.mjs";
import { BrowserUseFlow, ticketFrom, ticketKey, sameValue, safePortalUrl, TICKET_LABELS, PROFILE_LABELS } from "../core/browser-use-flow.mjs";
import { explore, forbidPress, isNotice } from "../core/explorer.mjs";
import { PageDriver } from "../core/page-driver.mjs";

const profile = { rfc: "XAXX010101000", legalName: "PERSONA DE PRUEBA", postalCode: "06600", taxRegime: "626 · Régimen Simplificado de Confianza", cfdiUse: "G03 · Gastos en general", email: "pruebas@example.invalid" };
const ticket = { portalUrl: "https://facturas.example.invalid/", merchant: "Tienda Demo", ticketNumber: "000010105", total: "402.00", purchaseDate: "2026-12-02" };
const campos = [["rfc", "XAXX010101000"], ["ticketNumber", "10105"]].map(([dato, valor]) => ({ dato, valor }));
const page = { fields: ["XAXX010101000", "10105", "402.00", "02/12/2026"].map(value => ({ label: "", value })), text: "", urls: ["https://facturas.example.invalid/"] };
const ready = { estado: "listo_para_enviar", mensaje: "Listo", boton_final: "Facturar", campos };
const steps = [{ accion: "escribir", campo: "Ticket", dato: "ticketNumber", formato: "sin ceros a la izquierda" }, { accion: "pulsar", texto: "Buscar" }];
const PRIVATE = /XAXX010101000|PERSONA DE PRUEBA|06600|pruebas@example|10105|402\.00/;

async function run({ memory, explorer, agent = [], over = {}, env = {}, t = ticket }) {
  const calls = { explore: [], tasks: [], sessions: [], stopped: [], presses: 0 };
  const client = { openBrowser: async (o) => { calls.sessions.push(o.proxyCountry); return { id: "suelto" + calls.sessions.length, liveUrl: null }; }, stopBrowser: async (id) => { calls.stopped.push(id); }, runBrowser: async () => ({ id: "del_agente", liveUrl: null }), waitCaptcha: async () => ({ ok: false, message: "no pudo" }), cancelRun: async () => {}, driver: () => ({}),
    startRun: async (o) => { calls.tasks.push(o); calls.sessions.push(o.proxyCountry); return { id: "t" + calls.tasks.length, sessionId: o.sessionId || "s" + calls.tasks.length, status: "queued" }; }, getRun: async () => agent[calls.tasks.length - 1], readPage: async () => page,
    pressFinal: async (_, o) => { const problem = o.check(page); if (problem) return { pressed: false, problem }; calls.presses++; return { pressed: true, before: "", after: "Su factura ha sido enviada", dialogs: [] }; }, downloadInvoice: async () => ({ files: {}, problem: "" }), ...over };
  const flow = new BrowserUseFlow({ env: { ANTHROPIC_API_KEY: "x", ...env }, client, memory, pollMs: 0, sleep: async () => {}, readTicket: async () => ({ fields: { ...t } }), runExplorer: async (o) => { calls.explore.push(o); return typeof explorer === "function" ? explorer(o, calls) : explorer; } });
  const { id } = flow.start({ bytes: new Uint8Array([1]), mime: "image/jpeg", profile }); await flow.jobs.get(id).task;
  const go = async () => { flow.confirm(id, { ticket: t }); await flow.jobs.get(id).task; return flow.get(id); };
  return { flow, id, calls, go, job: await go() };
}
const learned = (extra = {}) => ({ output: ready, route: { steps, notes: "El folio está abajo.", entryUrl: null, captcha: false, ...extra }, usage: { turns: 5, usd: 0.2 } });
const file = () => join(mkdtempSync(join(tmpdir(), "mem-")), "m.jsonl");

test("primer ticket: explora; segundo ticket: Browser Use sigue el camino, y sobrevive a un reinicio", async () => {
  const path = file(), a = await run({ memory: new Memory(fileBackend(path), []), explorer: learned() });
  assert.equal(a.calls.explore.length, 1); assert.equal(a.calls.tasks.length, 0); assert.equal(a.calls.presses, 1); assert.equal(a.job.state, "pendiente_verificacion"); assert.equal(a.job.explorer.usd, 0.2);
  assert.doesNotMatch(readFileSync(path, "utf8"), PRIVATE);
  const memory = new Memory(fileBackend(path), []), t = { ...ticket, ticketNumber: "000020206" }, p2 = { ...page, fields: [{ label: "", value: "XAXX010101000" }, { label: "", value: "20206" }] };
  const b = await run({ memory, t, agent: [{ status: "completed", output: { ...ready, campos: [] } }], over: { readPage: async () => p2, pressFinal: async () => ({ pressed: true, before: "", after: "Su factura ha sido enviada", dialogs: [] }) } });
  assert.equal(b.calls.explore.length, 0); assert.match(b.calls.tasks[0].task, /ya produjo 1 factura[^]*En «Ticket» va ticketNumber \(sin ceros a la izquierda\)[^]*Pulsar «Buscar»[^]*NO debes pulsar: «Facturar»/);
  const [p] = memory.view().portals; assert.deepEqual([p.status, p.ok, p.fail], ["confiable", 2, 0]); assert.equal(memory.view().attempts.length, 2);
  // Tras el reinicio también reconoce el ticket que ya se solicitó.
  await assert.rejects(run({ memory: new Memory(fileBackend(path), []), explorer: learned() }), /ya tuvo un intento de envío/);
});

test("si no se puede guardar el registro contra duplicados, no se solicita la factura", async () => {
  const memory = new Memory({ all: async () => [], put: async (kind) => { if (kind === "envio") throw new Error("caída"); } }, []);
  const { job, calls } = await run({ memory, explorer: learned() }); assert.equal(calls.presses, 0); assert.equal(job.state, "error"); assert.match(job.events.at(-1).message, /duplicados.*No se solicitó/);
  const down = new Memory({ all: async () => { throw new Error("caída"); }, put: async () => {} }, []); await assert.rejects(run({ memory: down, explorer: learned() }), /no corresponde/);
});

test("Browser Use se atora: el explorador lo rescata una vez y el siguiente ticket se explora desde el inicio", async () => {
  const memory = new Memory(null, []); await memory.learnRoute(ticket.portalUrl, "Tienda Demo", { steps }); await memory.succeed(ticket.portalUrl, "Tienda Demo");
  const stuck = { status: "completed", output: { estado: "necesita_persona", mensaje: "No encuentro el botón para el ticket 000010105" } };
  const a = await run({ memory, agent: [stuck], explorer: learned() });
  assert.equal(a.calls.explore[0].resume, true); assert.equal(a.calls.presses, 1); assert.equal(a.calls.tasks.length, 1);
  const [p] = memory.view().portals; assert.equal(p.status, "revisar"); assert.equal(p.steps.length, 2); assert.doesNotMatch(JSON.stringify(memory.view()), PRIVATE);
  const b = await run({ memory, explorer: learned(), t: { ...ticket, purchaseDate: "2026-12-03" } }); assert.equal(b.calls.explore.length, 1); assert.equal(b.calls.explore[0].resume, false); assert.equal(memory.view().portals[0].status, "confiable");
  // Un CAPTCHA lo resuelve la persona: no se explora ni cuenta como falla del camino.
  const c = await run({ memory, t: { ...ticket, purchaseDate: "2026-12-04" }, agent: [{ status: "completed", output: { estado: "necesita_persona", mensaje: "No pude resolver el CAPTCHA" } }] });
  assert.equal(c.calls.explore.length, 0); assert.equal(c.job.state, "necesita_persona"); assert.equal(memory.view().portals[0].fail, 1);
  // Si la página ya parece facturada, nadie más la toca.
  const d = await run({ memory, t: { ...ticket, purchaseDate: "2026-12-05" }, agent: [stuck], over: { readPage: async () => ({ ...page, text: "Factura generada con éxito" }) } }); assert.equal(d.calls.explore.length, 0); assert.equal(d.calls.presses, 0);
});

test("si el explorador falla o está apagado, Browser Use continúa como antes", async () => {
  const sky = [{ status: "completed", output: ready }];
  const a = await run({ memory: new Memory(null, []), agent: sky, explorer: () => { throw new Error("sin saldo"); } }); assert.equal(a.calls.tasks.length, 1); assert.equal(a.calls.presses, 1);
  const b = await run({ memory: new Memory(null, []), agent: sky, env: { EXPLORER: "off" } }); assert.equal(b.calls.explore.length, 0); assert.equal(b.calls.presses, 1);
});

test("liga y conexión: usa lo aprendido solo en la misma dirección y solo tras una factura confirmada", async () => {
  const memory = new Memory(null, []), entry = "https://portal.example.invalid/tienda/", nav = learned({ entryUrl: entry });
  const bad = await run({ memory, explorer: nav, over: { pressFinal: async () => ({ pressed: true, before: "", after: "", dialogs: [] }) } }); assert.equal(bad.job.submission.result, "sin_confirmacion"); assert.equal(memory.find(ticket.portalUrl).portal.entryUrl, null);
  const ok = await run({ memory, explorer: nav, t: { ...ticket, purchaseDate: "2026-12-03" } }); assert.equal(ok.calls.explore[0].startUrl, ticket.portalUrl); assert.equal(memory.find(ticket.portalUrl).portal.entryUrl, entry);
  const c = await run({ memory, agent: [{ status: "completed", output: ready }], t: { ...ticket, purchaseDate: "2026-12-04" } }); assert.ok(c.calls.tasks[0].task.startsWith(`Abre ${entry} `)); assert.equal(c.job.ticket.portalUrl, ticket.portalUrl);
  const d = await run({ memory, agent: [{ status: "completed", output: ready }], t: { ...ticket, portalUrl: ticket.portalUrl + "?t=1", purchaseDate: "2026-12-05" } }); assert.match(d.calls.tasks[0].task, /^Abre \S+\?t=1 /);
  // Otro comercio del mismo sistema: orienta, pero no cambia la liga y se explora.
  const e = await run({ memory, explorer: learned(), t: { ...ticket, portalUrl: "https://facturas.example.invalid/otro", purchaseDate: "2026-12-07" } }); assert.equal(e.calls.explore[0].startUrl, "https://facturas.example.invalid/otro"); assert.match(e.calls.explore[0].guide, /OTRO comercio/);
  // El proxy falla: cambia de conexión y la próxima vez empieza con la que sirvió.
  const m2 = new Memory(null, []); let n = 0; const f = await run({ memory: m2, explorer: () => n++ ? learned() : { output: { estado: "necesita_persona", mensaje: "no abrió: net::ERR_SOCKS_CONNECTION_FAILED", campos: [] }, route: { steps: [] }, usage: { turns: 0, usd: 0 }, failed: "conexion" } });
  assert.deepEqual(f.calls.sessions, ["mx", null]); assert.equal(f.calls.presses, 1);
  const g = await run({ memory: m2, agent: [{ status: "completed", output: ready }], t: { ...ticket, purchaseDate: "2026-12-06" } }); assert.deepEqual(g.calls.sessions, [null]);
});

test("las notas iniciales corrigen la liga de portales ya comprobados", async () => {
  const memory = new Memory(); await memory.load(); const f = (u) => memory.find(u)?.portal;
  assert.equal(f("https://www.grupotelnet.com.mx/facturar").connection, "NONE"); assert.match(f("https://mx.loccitane.com/").entryUrl, /loccitanemx/); assert.match(f("https://www.cyamoda.com").entryUrl, /facturacion/);
  assert.equal(memory.find("https://webportal.edicomgroup.com/customers/otro/search.htm"), null); assert.match(routeText(memory.find("https://mx.loccitane.com")), /Descargar fuente/);
  assert.equal(aliasOf("HTTPS://www.X.example.invalid:8080/A;jsessionid=9/?q=1"), "x.example.invalid:8080/a"); assert.equal(aliasOf("nada"), "");
});

/** Dos tablas simuladas: la propia y la de la App 3, donde nunca se debe escribir. */
function fakePool(old = null) {
  const rows = new Map(), pool = { query: async (sql, v) => {
    if (/to_regclass/.test(sql)) return { rows: [{ t: old ? "facturate_memoria" : null }] };
    if (/^insert/.test(sql)) { assert.match(sql, /into facturate_memoria_app4 /); rows.set(v[0] + v[1], { kind: v[0], id: v[1], data: JSON.parse(v[2]) }); return { rows: [] }; }
    if (/^create/.test(sql)) { assert.match(sql, /facturate_memoria_app4 /); return { rows: [] }; }
    if (/from facturate_memoria where/.test(sql)) return { rows: old.filter(r => v ? r.kind === "envio" && r.id === v[0] : r.kind !== "intento") };
    assert.match(sql, /from facturate_memoria_app4 /); return { rows: [...rows.values()] };
  } }; return { rows, pool };
}
test("hereda de la App 3 los caminos y los tickets ya solicitados, no su historial, y nunca escribe en su tabla", async () => {
  const src = new Memory(null, []); await src.learnRoute(ticket.portalUrl, "Demo", { steps }); await src.succeed(ticket.portalUrl, "Demo"); const p = src.find(ticket.portalUrl).portal;
  const old = [{ kind: "portal", id: p.id, data: p }, { kind: "envio", id: "k3", data: {} }, { kind: "envio", id: "libre", data: { released: true } }, { kind: "intento", id: "a", data: { at: "x" } }];
  const { pool } = fakePool(old), a = new Memory(postgresBackend(pool), []); await a.load();
  assert.equal(a.view().portals[0].origin, "App 3"); assert.equal(a.view().attempts.length, 0); assert.deepEqual([...a.locks], ["k3"]);
  await a.fail(ticket.portalUrl, "Demo", "x"); const b = new Memory(postgresBackend(pool), []); await b.load(); assert.equal(b.view().portals[0].fail, 1); assert.equal(old[0].data.fail, 0);
  // La App 3 solicita el ticket con esta app ya abierta: se detecta antes de abrir el navegador.
  const t = { ...ticket, purchaseDate: "2026-12-11" }; old.push({ kind: "envio", id: ticketKey(t), data: {} }); const c = await run({ memory: b, t, agent: [{ status: "completed", output: ready }] });
  assert.equal(c.job.state, "no_solicitada"); assert.match(c.job.events.at(-1).message, /App 3/); assert.equal(c.calls.sessions.length, 0); assert.equal(c.calls.presses, 0);
});

test("CAPTCHA que no se resuelve solo: pasa al agente en otro navegador, sin arrastrar lo comprobado en el primero", async () => {
  const explorer = async (o) => { await o.onCaptcha(); return { ...learned(), output: { estado: "necesita_persona", mensaje: "CAPTCHA", campos } }; };
  const a = await run({ memory: new Memory(null, []), explorer, agent: [{ status: "completed", output: ready }] });
  assert.equal(a.calls.tasks.length, 1); assert.equal(a.calls.tasks[0].sessionId, null); assert.match(a.calls.tasks[0].task, /Recorrido parcial[^]*Pulsar «Buscar»/); assert.deepEqual(a.calls.stopped, ["suelto1", "del_agente"]); assert.equal(a.calls.presses, 1);
  const blank = { fields: [], text: "Facturar", urls: page.urls }, b = await run({ memory: new Memory(null, []), explorer, agent: [{ status: "completed", output: ready }], over: { readPage: async () => blank, pressFinal: async (_, o) => ({ pressed: false, problem: o.check(blank) || "aprobó sin pruebas" }) } });
  assert.equal(b.job.state, "no_solicitada"); assert.match(b.job.submission.message, /RFC/);
});

test("costo y tiempo quedan en el historial para comparar", async () => {
  const memory = new Memory(null, []), a = await run({ memory, explorer: learned(), over: { cost: async (used) => { assert.deepEqual(used, { sessions: [], browsers: ["suelto1"] }); return 0.0123; } } }); await new Promise(r => setTimeout(r, 5));
  const [i] = memory.view().attempts; assert.equal(i.agentUsd, 0.0123); assert.equal(i.explorerUsd, 0.2); assert.ok(i.seconds >= 0);
  a.flow.jobs.get(a.id).authorizedAt = "2026-01-01T00:00:00Z"; a.flow.verify(a.id, { arrived: true }); assert.ok(memory.view().attempts[0].seconds < 60);
});

test("Postgres: guarda y recupera con la misma tabla", async () => {
  const { rows, pool } = fakePool();
  const a = new Memory(postgresBackend(pool), []); await a.load(); await a.lock("k"); await a.fail(ticket.portalUrl, "Demo", "x"); const b = new Memory(postgresBackend(pool), []); await b.load();
  assert.ok(b.locks.has("k") && b.permanent); assert.equal(b.view().portals[0].fail, 1);
});

test("botones: con RFC y ticket puestos no deja pulsar nada que emita la factura", () => {
  const b = (t, extra = {}) => ({ labels: t ? [t] : [], hint: "", field: false, dialog: "", ...extra });
  for (const t of ["facturar", "generar factura", "enviar", "emitir cfdi", "timbrar", "solicitar", "finalizar", "confirmar datos", "validar y facturar", ""]) assert.ok(forbidPress(b(t), true), t);
  for (const t of ["buscar ticket", "siguiente", "validar", "consultar factura", "regresar", "agregar otro ticket"]) assert.equal(forbidPress(b(t), true), "", t);
  assert.equal(forbidPress(b("facturar"), false), ""); assert.ok(forbidPress(b("crear cuenta"), false));
  assert.ok(forbidPress(b("aceptar", { dialog: "¿Desea generar la factura?" }), true)); assert.equal(forbidPress(b("cancelar", { dialog: "¿Desea generar la factura?" }), true), "");
});

test("avisos: cierra los que solo informan; no acepta los que preguntan o emiten", () => {
  const b = (dialog, t = "aceptar") => forbidPress({ labels: [t], hint: "", field: false, dialog }, true);
  assert.equal(b("Importante: Para garantizar la correcta emisión de sus facturas, será necesario capturar nuevamente su información fiscal en cada solicitud de facturación."), "");
  for (const t of ["Importante: ¿Desea generar la factura?", "Aviso: al aceptar se emitirá su factura", "Importante: se generará la factura", "Atención: confirme que sus datos son correctos para facturar"]) { assert.equal(isNotice(t), false, t); }
  assert.ok(b("Importante: ¿Desea generar la factura?")); assert.ok(b("Aviso: conserve su factura", "facturar"));
});

test("pantalla final sin RFC ni ticket: solicita si el código los leyó antes; si solo lo dice Browser Use, no", async () => {
  const last = { fields: [{ label: "Correo", value: profile.email }], text: "Facturar", urls: page.urls }, over = { readPage: async () => last, pressFinal: async (_, o) => { const problem = o.check(last); return problem ? { pressed: false, problem } : { pressed: true, before: "", after: "FACTURA ENVIADA, CONSERVE SU TICKET", dialogs: [] }; } };
  const a = await run({ memory: new Memory(null, []), explorer: learned(), over }); assert.equal(a.job.submission.result, "confirmado_por_portal"); assert.equal(a.job.check.rows.find(r => r.key === "rfc").status, "pantalla_anterior");
  const memory = new Memory(null, []), sky = [{ status: "completed", output: ready }];
  const b = await run({ memory, agent: sky, env: { EXPLORER: "off" }, over }); assert.equal(b.job.state, "no_solicitada"); assert.match(b.job.submission.message, /RFC/);
  // El código vio los datos mientras Browser Use llenaba la primera pantalla.
  let n = 0; const c = await run({ memory: new Memory(null, []), agent: sky, env: { EXPLORER: "off" }, over: { ...over, readPage: async () => n++ ? last : page } }); assert.equal(c.job.submission.result, "confirmado_por_portal");
  // Si la pantalla final muestra otro RFC o el dato recortado, se detiene.
  const cut = { ...last, fields: [{ label: "RFC", value: "XAXX01010" }] }; const d = await run({ memory: new Memory(null, []), explorer: learned(), over: { ...over, readPage: async () => cut } }); assert.equal(d.job.state, "necesita_persona");
});

test("si no se pulsó el botón, el ticket queda libre; si el resultado es incierto, sigue apartado", async () => {
  const path = file(), no = { pressFinal: async () => ({ pressed: false, problem: "no encontré el botón" }) }, unsure = { pressFinal: async () => ({ pressed: true, before: "", after: "", dialogs: [] }) };
  const load = () => new Memory(fileBackend(path), []);
  assert.equal((await run({ memory: load(), explorer: learned(), over: no })).job.state, "no_solicitada");
  assert.equal((await run({ memory: load(), explorer: learned(), over: unsure })).job.submission.result, "sin_confirmacion");
  await assert.rejects(run({ memory: load(), explorer: learned() }), /ya tuvo un intento/);
  // Un intento repetido a propósito que no pulsa nada no borra la marca del intento incierto.
  const memory = load(); await memory.load(); const s = await run({ memory, explorer: learned(), over: no, t: { ...ticket, purchaseDate: "2026-12-09" } });
  const { id } = s.flow.start({ bytes: new Uint8Array([1]), mime: "image/jpeg", profile }); await s.flow.jobs.get(id).task; s.flow.confirm(id, { ticket, allowDuplicate: true }); await s.flow.jobs.get(id).task;
  assert.equal(s.flow.get(id).state, "no_solicitada"); await assert.rejects(run({ memory: load(), explorer: learned() }), /ya tuvo un intento/);
});

test("American Express se toma como tarjeta de crédito, salvo que el ticket muestre otro medio de pago", () => {
  const f = (receiptText, paymentForm = "") => ticketFrom({ merchant: "Demo", total: "10.00", billingIdentifiers: [], portalUrl: "", receiptText, paymentForm }).paymentForm || "";
  assert.equal(f("TARJETA:AMERICAN EXPRESS\nCUENTA:0000 I"), "04 · Tarjeta de crédito"); assert.equal(f("Pago AMEX"), "04 · Tarjeta de crédito");
  assert.equal(f("AMERICAN EXPRESS 50.00\nEFECTIVO 31.00"), ""); assert.equal(f("TARJETA 81.00"), ""); assert.equal(f("AMERICAN EXPRESS", "01"), "01 · Efectivo");
});

test("un camino que nunca facturó y falló se vuelve a explorar", async () => {
  const memory = new Memory(null, []); await memory.learnRoute(ticket.portalUrl, "Demo", { steps, finalButton: "Aceptar" }); await memory.fail(ticket.portalUrl, "Demo", "x");
  const a = await run({ memory, explorer: learned() }); assert.equal(a.calls.explore.length, 1); assert.match(a.calls.explore[0].guide, /se tomó «Aceptar» como botón final, sin confirmarlo/);
});

test("Walmart: usa su portal de facturación y no la encuesta, con TC y TR", async () => {
  const id = (label, value) => ({ label, value, kind: "other" }), tc = "12345678901234567890";
  const f = { merchant: "Walmart Express", merchantRfc: "XAXX010101000", portalUrl: "https://www.miopinionwmx.com", ticketNumber: "010126101010", total: "81.00", purchaseDate: "01/12/26", receiptText: "", billingIdentifiers: [id("TC#", tc), id("TR#", "01234"), id("OP#", "00000501"), id("TS#", "010126101010")] };
  const t = ticketFrom(f); assert.deepEqual([t.portalUrl, t.ticketNumber, t.otherIds], ["https://facturacion.walmartmexico.com.mx/", tc, "TR#: 01234"]);
  assert.equal(ticketFrom({ ...f, billingIdentifiers: [], receiptText: "TDA#1 TR#01234\nTC# 1234 5678 9012 3456 7890\n" }).ticketNumber, tc);
  const a = await run({ memory: new Memory(null, []), explorer: { ...learned(), output: { ...ready, campos: [] } }, t, over: { readPage: async () => ({ ...page, fields: [{ label: "", value: profile.rfc }, { label: "", value: tc }] }), pressFinal: async () => ({ pressed: true, before: "", after: "NO SE IDENTIFICÓ LA FORMA DE PAGO, POR FAVOR INTÉNTALO NUEVAMENTE", dialogs: [] }) } });
  assert.equal(a.calls.explore.length, 1); assert.match(a.calls.explore[0].guide, /«Aceptar» de este formulario NO factura/); assert.equal(a.job.state, "rechazada");
});

const CHROME = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(p => p && existsSync(p));
test("explorador en Chrome: llega desde el sitio general, corrige un campo, avanza y no puede facturar", { skip: !CHROME }, async () => {
  let issued = 0;
  const html = { "/": `<p>Tienda</p><a href="/factura">Facturación</a>`,
    "/factura": `<h1>Factura</h1><table><tr><td>RFC</td><td><input id=r></td></tr></table><label>Ticket <input id=t maxlength=7></label><label>Fecha <input id=f></label><label>Total <input id=m onkeydown="this.dataset.k=1" oninput="if(!this.dataset.k)this.value=this.value.slice(1)"></label><select aria-label="Tipo"><option>Elige<option>Tienda<option>En línea</select><button onclick="if(confirm('¿Seguro?'))fetch('/emitir')">Raro</button><button onclick="r.value&&t.value&&(location='/datos')">Siguiente</button>`,
    "/datos": `<p>RFC: XAXX010101000 Ticket 10105</p><label>Régimen<select><option>Elige<option value=601>General<option value=626>Régimen Simplificado de Confianza</select></label><label>Clave<input type=password></label><iframe srcdoc="<label>CP <input></label>"></iframe><button onclick="fetch('/emitir')">Generar factura</button>` };
  const site = http.createServer((q, r) => { if (q.url === "/emitir") issued++; r.setHeader("content-type", "text/html; charset=utf-8"); r.end("<!doctype html>" + (html[q.url] || "")); });
  await new Promise(r => site.listen(0, "127.0.0.1", r)); const base = `http://127.0.0.1:${site.address().port}`;
  const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${mkdtempSync(join(tmpdir(), "chrome-"))}`, "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  try {
    const ws = await new Promise((ok, no) => { let b = ""; chrome.stderr.on("data", d => { b += d; const m = b.match(/ws:\/\/\S+/); if (m) ok(m[0]); }); setTimeout(() => no(new Error("Chrome tardó")), 20_000).unref(); });
    const sent = [], ref = (text, name) => { const m = text.match(new RegExp(`\\[(\\S+)\\] \\S+ «[^»]*${name}[^»]*»`)); assert.ok(m, `falta ${name}`); return m[1]; };
    const turns = [
      () => [["pulsar", { elemento: "Facturación" }]],
      () => [["escribir", { elemento: "RFC", dato: "rfc" }], ["escribir", { elemento: "Ticket", dato: "ticketNumber" }], ["escribir", { elemento: "Fecha", dato: "purchaseDate", valor: "02/12/2026" }], ["escribir", { elemento: "Total", dato: "total" }], ["elegir", { elemento: "Tipo", opcion: "Tienda" }]],
      () => [["escribir", { elemento: "Ticket", dato: "ticketNumber", valor: "99999" }], ["escribir", { elemento: "Ticket", dato: "ticketNumber", valor: "10105" }], ["ir", { url: "https://otro.example.invalid/" }]],
      () => [["pulsar", { elemento: "Raro" }]],
      () => [["pulsar", { elemento: "Siguiente" }], ["pulsar", { elemento: "Siguiente" }]],
      () => [["escribir", { elemento: "Régimen", dato: "taxRegime" }], ["escribir", { elemento: "Clave", dato: "rfc" }], ["escribir", { elemento: "CP", dato: "postalCode" }]],
      () => [["pulsar", { elemento: "Generar factura" }]],
      () => [["terminar", { estado: "listo_para_enviar", mensaje: "Listo", boton_final: "Generar factura", otro_correo: true, notas: "El ticket 000010105 va sin ceros." }]],
    ];
    let usageSeen = 0;
    const client = { messages: { create: async (o) => { const text = [...o.messages].reverse().find(m => m.role === "user").content.filter(c => c.type === "text").map(c => c.text).join("\n"); sent.push(JSON.parse(JSON.stringify(o.messages.at(-1)))); usageSeen++;
      return { stop_reason: "tool_use", usage: { input_tokens: 1000, output_tokens: 100 }, content: turns[sent.length - 1]().map(([name, input], i) => ({ type: "tool_use", id: `t${sent.length}_${i}`, name, input: input.elemento ? { ...input, elemento: ref(text, input.elemento) } : input })) }; } } };
    const dateKey = (v) => String(v).split("/").length === 3 ? String(v).split("/").reverse().join("-") : String(v).slice(0, 10);
    const scrub = (t) => t.replaceAll("000010105", "[ticketNumber]");
    const r = await explore({ client, driver: new PageDriver(async () => ws, {}, { settleMs: 250 }), ticket, profile, startUrl: base + "/", helpers: { sameValue, dateKey, safePortalUrl, labels: { ...TICKET_LABELS, ...PROFILE_LABELS }, scrub }, onCaptcha: async () => ({ ok: false }) });
    const said = (n) => sent[n].content.filter(c => c.type === "tool_result").map(c => c.content), all = JSON.stringify(sent);
    assert.equal(issued, 0); assert.equal(r.failed, undefined); assert.equal(r.output.estado, "listo_para_enviar"); assert.equal(r.output.otro_correo, true);
    assert.match(said(2)[1], /«0000101», que no coincide/); assert.equal(said(2)[3], "Quedó escrito."); // el total perdía una tecla y se repitió
    assert.match(said(3)[0], /no corresponde/); assert.equal(said(3)[1], "Quedó escrito."); assert.match(said(3)[2], /Solo puedo abrir/);
    assert.match(JSON.stringify(sent[4]), /Pregunta que cancelé/); assert.match(said(5)[1], /No se hizo/); assert.equal(said(6)[0], "Quedó escrito."); assert.match(said(6)[1], /contraseñas/); assert.equal(said(6)[2], "Quedó escrito."); assert.match(said(7)[0], /botón final/);
    assert.doesNotMatch(all, /XAXX010101000|PERSONA DE PRUEBA|pruebas@example/); assert.ok(sent[0].content.some(c => c.type === "image"));
    assert.equal(r.route.entryUrl, base + "/factura"); assert.deepEqual(r.route.steps.find(s => s.dato === "ticketNumber"), { accion: "escribir", campo: "Ticket", dato: "ticketNumber", formato: "sin ceros a la izquierda" });
    assert.equal(r.route.steps.find(s => s.dato === "purchaseDate").formato, "formato dd/mm/aaaa"); assert.doesNotMatch(JSON.stringify(r.route), PRIVATE); assert.ok(r.output.campos.some(c => c.dato === "ticketNumber" && c.valor === "10105")); assert.ok(r.usage.usd > 0);
    // Un portal que no abre se reporta con el error del navegador, sin gastar en IA.
    const n = usageSeen, x = await explore({ client, driver: new PageDriver(async () => ws, {}, { settleMs: 50 }), ticket, profile, startUrl: "http://127.0.0.1:1/", helpers: { sameValue, dateKey, safePortalUrl, labels: TICKET_LABELS, scrub } }); assert.match(x.output.mensaje, /ERR_/); assert.equal(usageSeen, n);
  } finally { chrome.kill(); site.closeAllConnections(); site.close(); }
});
