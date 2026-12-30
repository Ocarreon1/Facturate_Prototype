// App 3 · Skyvern simulado, datos sintéticos. Ninguna prueba sale a internet.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkyvernFlow, verifyFill, sameValue, safePortalUrl, fillPrompt } from "../core/skyvern-flow.mjs";
import { SkyvernClient, SkyvernError, readPageOverCdp } from "../core/skyvern-client.mjs";
import { createApp } from "../server.mjs";

const profile = { rfc: "XAXX010101000", legalName: "PERSONA DE PRUEBA", postalCode: "06600", taxRegime: "626 · Régimen Simplificado de Confianza", cfdiUse: "G03 · Gastos en general", email: "pruebas@example.invalid" };
const ticket = { portalUrl: "https://facturas.example.invalid/", merchant: "Tienda Demo", ticketNumber: "000010105", total: "402.00", purchaseDate: "2026-12-02" };
const campos = [["rfc", "XAXX010101000"], ["ticketNumber", "10105"], ["total", "$402.00"], ["purchaseDate", "02/12/2026"]].map(([dato, valor]) => ({ dato, valor }));
const page = { fields: ["XAXX010101000", "10105", "402.00", "02/12/2026"].map(value => ({ label: "", value })), text: "", urls: ["https://facturas.example.invalid/"] };
const ready = { status: "completed", output: { estado: "listo_para_enviar", mensaje: "Listo", boton_final: "Facturar", campos } };
const sent = { status: "completed", output: { resultado: "confirmado_por_portal", mensaje: "Solicitud recibida" } };

function fake(results, over = {}) {
  const calls = { runs: [], cancel: 0, close: 0 };
  return { calls,
    createSession: async () => ({ browser_session_id: "pbs_1", app_url: "https://app.skyvern.com/browser-session/pbs_1" }),
    runTask: async (o) => { calls.runs.push(o); return { run_id: "tsk_" + calls.runs.length, status: "queued" }; },
    getRun: async () => { const r = results[calls.runs.length - 1]; if (r instanceof Error) throw r; return r; },
    cancelRun: async () => { calls.cancel++; }, closeSession: async () => { calls.close++; },
    readPage: async () => page, ...over };
}
async function setup(results, over, opts = {}) {
  const client = fake(results, over);
  const flow = new SkyvernFlow({ env: { ANTHROPIC_API_KEY: "x" }, client, pollMs: 0, sleep: async () => {}, readTicket: async () => ({ fields: { ...ticket } }), ...opts });
  const { id } = flow.start({ bytes: new Uint8Array([1]), mime: "image/jpeg", profile });
  const wait = async () => { await flow.jobs.get(id).task; return flow.get(id); };
  await wait();
  return { client, flow, id, wait };
}
const filled = async (...a) => { const s = await setup(...a); s.flow.confirm(s.id, { ticket }); s.job = await s.wait(); return s; };

test("leer el ticket no abre Skyvern: primero revisa la persona", async () => {
  const { flow, id, client } = await setup([]);
  assert.equal(flow.get(id).state, "revisar_datos"); assert.equal(client.calls.runs.length, 0);
});

test("llena, se detiene y NO envía sin autorización", async () => {
  const { flow, id, client, job } = await filled([ready]);
  assert.equal(job.state, "listo_para_enviar"); assert.equal(job.submissionLocked, false);
  assert.equal(client.calls.runs.length, 1); assert.match(client.calls.runs[0].prompt, /NO pulses el botón/);
  assert.throws(() => flow.verify(id, { arrived: true }), /no corresponde/);
});

test("envía una vez aunque se pulse dos veces, y no declara éxito por la confirmación del portal", async () => {
  const { flow, id, client, wait } = await filled([ready, sent]);
  flow.submit(id); assert.throws(() => flow.submit(id), /no corresponde/);
  const job = await wait();
  assert.equal(client.calls.runs.length, 2); assert.equal(client.calls.runs[1].url, undefined); assert.equal(client.calls.runs[1].sessionId, "pbs_1");
  assert.equal(job.state, "pendiente_verificacion"); assert.equal(client.calls.close, 1);
  assert.equal(flow.verify(id, { arrived: true }).state, "factura_recibida");
});

test("resultado incierto: no se reintenta, y «no llegó» tampoco reenvía", async () => {
  const { flow, id, client, wait } = await filled([ready, new SkyvernError("caído", { uncertain: true })]);
  flow.submit(id); const job = await wait();
  assert.equal(job.state, "pendiente_verificacion"); assert.equal(job.submission.result, "sin_confirmacion");
  assert.equal(flow.verify(id, { arrived: false }).state, "sin_factura"); assert.equal(client.calls.runs.length, 2);
  assert.throws(() => flow.submit(id));
});

test("la orden de envío sin respuesta queda incierta; la rechazada con claridad queda como no pulsada", async () => {
  for (const [err, expected] of [[new SkyvernError("sin red", { uncertain: true }), "sin_confirmacion"], [new SkyvernError("sesión terminada", { status: 410 }), "no_se_pulso"]]) {
    const s = await filled([ready]); let n = 0; s.client.runTask = async () => { n++; throw err; };
    s.flow.submit(s.id); const job = await s.wait();
    assert.equal(n, 1); assert.equal(job.submission.result, expected); assert.equal(job.submissionLocked, true);
  }
});

test("un valor distinto bloquea el envío", async () => {
  const bad = { ...ready, output: { ...ready.output, campos: campos.map(c => c.dato === "purchaseDate" ? { ...c, valor: "03/12/2026" } : c) } };
  const { flow, id, job } = await filled([bad]);
  assert.equal(job.state, "necesita_persona"); assert.match(job.needs.message, /Fecha de compra/); assert.throws(() => flow.submit(id));
});

test("detecta el ticket recortado aunque Skyvern diga que está completo", () => {
  const expected = { ...ticket, ...profile };
  const cut = { ...page, fields: page.fields.map(f => f.value === "10105" ? { ...f, value: "0000101" } : f) };
  assert.equal(verifyFill({ expected, reported: campos, page }).ok, true);
  const r = verifyFill({ expected, reported: campos, page: cut });
  assert.equal(r.ok, false); assert.equal(r.rows.find(x => x.key === "ticketNumber").status, "distinto");
  const total = { ...page, fields: page.fields.map(f => f.value === "402.00" ? { ...f, value: "02.00" } : f) };
  assert.equal(verifyFill({ expected, reported: campos, page: total }).ok, false);
  assert.equal(verifyFill({ expected, reported: [], page: null }).ok, false);
});

test("el RFC del comercio no se envía a Skyvern y, si aparece como receptor, bloquea", () => {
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

test("si Skyvern envió sin permiso, se bloquea y se avisa", async () => {
  const { flow, id, job } = await filled([{ status: "completed", output: { estado: "ya_se_envio", mensaje: "Factura generada", campos: [] } }]);
  assert.equal(job.state, "pendiente_verificacion"); assert.equal(job.submissionLocked, true);
  assert.match(job.events.at(-1).message, /sin tu autorización/); assert.throws(() => flow.submit(id));
});

test("CAPTCHA: pide ayuda y continúa en la misma sesión", async () => {
  const { flow, id, client, job, wait } = await filled([{ status: "completed", output: { estado: "necesita_persona", mensaje: "CAPTCHA de imagen", campos: [] } }, ready]);
  assert.equal(job.state, "necesita_persona"); assert.match(job.liveUrl, /^https:\/\/app\.skyvern\.com/); assert.equal(client.calls.close, 0);
  flow.resume(id, { note: "ya lo resolví" }); assert.equal((await wait()).state, "listo_para_enviar");
  assert.equal(client.calls.runs[1].url, undefined); assert.equal(client.calls.runs[1].sessionId, "pbs_1");
});

test("el rechazo del portal termina el trabajo sin envío", async () => {
  const { client, job } = await filled([{ status: "completed", output: { estado: "rechazado", mensaje: "Ticket no facturable", campos: [] } }]);
  assert.equal(job.state, "rechazada"); assert.equal(client.calls.close, 1); assert.equal(client.calls.runs.length, 1);
});

test("un ticket ya enviado se reconoce tras reiniciar, sin guardar datos fiscales", async () => {
  const ledgerFile = join(mkdtempSync(join(tmpdir(), "fac-")), "envios.jsonl");
  const a = await filled([ready, sent], {}, { ledgerFile }); a.flow.submit(a.id); await a.wait();
  assert.doesNotMatch(readFileSync(ledgerFile, "utf8"), /XAXX|10105|example/);
  const b = await setup([ready], {}, { ledgerFile });
  assert.throws(() => b.flow.confirm(b.id, { ticket: { ...ticket, ticketNumber: "10105", purchaseDate: "02/12/2026" } }), e => e.duplicate === true);
  assert.equal(b.client.calls.runs.length, 0);
});

test("detener durante el llenado cancela; durante el envío queda por verificar", async () => {
  const a = await setup([{ status: "running" }], {}, { sleep: () => new Promise(r => setTimeout(r, 2)) });
  a.client.cancelRun = async () => { a.client.calls.cancel++; a.client.getRun = async () => ({ status: "canceled" }); };
  a.flow.confirm(a.id, { ticket }); await new Promise(r => setTimeout(r, 15));
  assert.equal((await a.flow.cancel(a.id)).state, "cancelada"); await a.wait();
  assert.equal(a.flow.get(a.id).state, "cancelada"); assert.ok(a.client.calls.cancel >= 1);

  const b = await filled([ready, { status: "running" }], {}, { sleep: () => new Promise(r => setTimeout(r, 2)) });
  b.client.cancelRun = async () => { b.client.getRun = async () => ({ status: "canceled" }); };
  b.flow.submit(b.id); await new Promise(r => setTimeout(r, 15));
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

test("cliente: usa las rutas documentadas, no reintenta y no filtra la clave", async () => {
  const seen = []; let status = 200;
  const c = new SkyvernClient({ apiKey: "clave-sintetica", fetchImpl: async (u, o) => { seen.push([o.method, u, o]); return new Response(status === 200 ? '{"run_id":"tsk_1","status":"queued"}' : "clave-sintetica", { status }); } });
  await c.runTask({ prompt: "p", url: "https://example.invalid", sessionId: "pbs_1", schema: {}, title: "t", maxSteps: 24, engine: "skyvern-3.0" });
  const body = JSON.parse(seen[0][2].body);
  assert.deepEqual([seen[0][0], seen[0][1], body.browser_session_id, body.engine], ["POST", "https://api.skyvern.com/v1/run/tasks", "pbs_1", "skyvern-3.0"]);
  assert.equal(body.webhook_url, undefined); assert.equal(seen[0][2].headers["x-api-key"], "clave-sintetica");
  status = 500; seen.length = 0;
  await assert.rejects(c.getRun("tsk_1"), e => e.uncertain && !e.message.includes("clave-sintetica")); assert.equal(seen.length, 1);
  status = 401; await assert.rejects(c.getRun("tsk_1"), e => !e.uncertain);
});

test("cliente: no entrega la clave a un navegador fuera de Skyvern", async () => {
  for (const address of ["wss://skyvern.com.malo.invalid/x", "ws://session-router.skyvern.com/x", null]) {
    const c = new SkyvernClient({ apiKey: "k", fetchImpl: async () => new Response(JSON.stringify({ browser_address: address })) });
    await assert.rejects(c.readPage("pbs_1"), /no válida/);
  }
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
  const listen = async (env) => { const s = createApp({ env, flow: new SkyvernFlow({ env, client: fake([]) }) }); await new Promise(r => s.listen(0, "127.0.0.1", r)); return [s, `http://127.0.0.1:${s.address().port}`]; };
  const [a, base] = await listen({ APP_PASSWORD: "ñandú-sintética" }), [b, open] = await listen({ RENDER: "true" });
  const auth = { authorization: "Basic " + Buffer.from("x:ñandú-sintética").toString("base64") };
  try {
    assert.equal((await fetch(base + "/live")).status, 401); assert.equal((await fetch(base + "/healthz")).status, 200);
    assert.equal((await fetch(base + "/live", { headers: { authorization: "Basic " + Buffer.from("x:otra").toString("base64") } })).status, 401);
    assert.equal((await fetch(base + "/live", { headers: auth })).status, 200); assert.equal((await fetch(base + "/api/jobs", { headers: auth })).status, 404);
    assert.equal((await fetch(base + "/api/submit", { method: "POST", headers: { ...auth, "content-type": "application/json", "sec-fetch-site": "cross-site" }, body: "{}" })).status, 403);
    assert.equal((await fetch(open + "/live")).status, 503);
  } finally { a.close(); b.close(); }
});
