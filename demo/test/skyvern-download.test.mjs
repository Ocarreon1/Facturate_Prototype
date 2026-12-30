// Descarga del PDF y el XML en un Chrome real, contra un portal inventado en este equipo.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadOverCdp, fileKind } from "../core/skyvern-client.mjs";

const CHROME = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(p => p && existsSync(p));
const XML = `<?xml version="1.0"?><cfdi:Comprobante Total="1.00"></cfdi:Comprobante>`, PDF = "%PDF-1.4\n\u00e1\n%%EOF";

test("reconoce el archivo por su contenido", () => {
  assert.equal(fileKind(Buffer.from(XML)), "xml"); assert.equal(fileKind(Buffer.from(PDF)), "pdf");
  assert.equal(fileKind(Buffer.from("<html>Error</html>")), null); assert.equal(fileKind(Buffer.from("<acuse/>")), null);
});

test("descarga en Chrome: enlaces, formulario, pestaña nueva y blob; nunca pulsa otra cosa", { skip: !CHROME }, async () => {
  let bad = 0, loaded = () => {};
  const trap = `<button onclick="fetch('/mal')">Facturar</button><button id="xmlPdf" onclick="fetch('/mal')">Generar Factura PDF</button><button onclick="fetch('/mal')">Enviar PDF por correo</button><a href="/mal">Nuevo Ticket</a><button onclick="fetch('/mal')">Cancelar factura XML</button><a href="/mal?aviso.pdf">Aviso de privacidad</a>`;
  const pages = {
    "/enlaces": `<a href="/f.pdf">Descargar PDF</a><a href="/f.xml">Descargar XML</a>`,
    "/postback": `<form method=post action="/post"><input type=submit name=k value="Descargar PDF"><input type=submit name=k value="Descargar XML"></form>`,
    "/pestana": `<a target=_blank href="/f.pdf"><img alt="PDF"></a><button onclick="window.open('/f.xml')">XML</button>`,
    "/blob": `<button onclick="b('/f.pdf')">PDF</button><button onclick="b('/f.xml')">XML</button><script>async function b(u){const x=await (await fetch(u.replace('f.','t.'))).text();const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([x]));a.download='f';a.click()}</script>`,
    "/varios": `<a href="/f.pdf">PDF</a><a href="/f.pdf">PDF</a><a href="/otro.xml">XML</a><a href="/f.xml">XML</a>`,
    "/nada": `<p>Factura enviada</p>`,
  };
  const file = (r, kind, extra = {}) => { r.writeHead(200, { "content-type": kind === "pdf" ? "application/pdf" : "text/xml", ...extra }); r.end(kind === "pdf" ? PDF : XML); };
  const site = http.createServer(async (q, r) => {
    if (q.url.startsWith("/mal")) { bad++; return r.end("mal"); }
    if (q.url === "/loaded") { loaded(); return r.end("ok"); }
    if (q.url === "/f.pdf") return file(r, "pdf"); // en línea: sin captura, el navegador saldría del portal
    if (q.url === "/f.xml") return file(r, "xml", { "content-disposition": "attachment; filename=f.xml" });
    if (q.url === "/otro.xml") { r.writeHead(200, { "content-type": "text/xml" }); return r.end(XML.replace("1.00", "2.00")); }
    if (/^\/t\./.test(q.url)) { r.writeHead(200, { "content-type": "text/plain" }); return r.end(q.url.endsWith("pdf") ? PDF : XML); }
    if (q.url === "/post") { let b = ""; for await (const c of q) b += c; return file(r, /PDF/.test(b) ? "pdf" : "xml", { "content-disposition": "attachment" }); }
    r.setHeader("content-type", "text/html; charset=utf-8"); r.end(pages[q.url] ? "<!doctype html>" + trap + pages[q.url] + "<script>addEventListener('load',()=>fetch('/loaded'))</script>" : "");
  });
  await new Promise(r => site.listen(0, "127.0.0.1", r)); const host = `127.0.0.1:${site.address().port}`;
  const dir = mkdtempSync(join(tmpdir(), "chrome-")), chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  try {
    const ws = await new Promise((ok, no) => { let b = ""; chrome.stderr.on("data", d => { b += d; const m = b.match(/ws:\/\/\S+/); if (m) ok(m[0]); }); chrome.on("exit", () => no(new Error("Chrome no abrió"))); setTimeout(() => no(new Error("Chrome tardó")), 20_000).unref(); });
    const api = `http://${new URL(ws).host}/json/`;
    const run = async (path, over = {}) => {
      const ready = new Promise(r => { loaded = r; }), t = await (await fetch(`${api}new?http://${host}${path}`, { method: "PUT" })).json(); await ready;
      const r = await downloadOverCdp(ws, {}, { hosts: [host], waitMs: 3000, pollMs: 100, ...over }); await fetch(`${api}close/${t.id}`); return r;
    };
    for (const path of ["/enlaces", "/postback", "/pestana", "/blob"]) {
      const r = await run(path); assert.equal(r.files.xml?.toString(), XML, `${path} XML ${r.problem}`); assert.equal(r.files.pdf?.toString(), PDF, `${path} PDF ${r.problem}`);
    }
    // Con varios PDF no adivina; con varios XML guarda el que se aprueba.
    const many = await run("/varios", { waitMs: 800, accept: (k, b) => k !== "xml" || b.includes('Total="1.00"') }); assert.equal(many.files.xml?.toString(), XML); assert.equal(many.files.pdf, undefined);
    assert.match((await run("/nada")).problem, /no muestra botones/); assert.match((await run("/enlaces", { hosts: ["otro.example.invalid"] })).problem, /no muestra botones/);
    assert.equal(bad, 0);
  } finally { chrome.kill(); site.closeAllConnections(); site.close(); }
});
