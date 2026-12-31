// Factúrate · App 4 (Browser Use) · servidor Node http.
// Las claves viven SOLO en variables de entorno del servidor. Browserless no participa.
// Ejecutar: npm start  → http://127.0.0.1:4321/live
import http from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { BrowserUseFlow } from "./core/browser-use-flow.mjs";
import { openMemory } from "./core/memory.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const sha = (s) => createHash("sha256").update(String(s)).digest();

export function createApp({ env = process.env, flow, memory } = {}) {
  flow ||= new BrowserUseFlow({ env, memory, ledgerFile: join(here, "..", "runs", "envios.jsonl") });

  /** Con APP_PASSWORD se pide contraseña. Sin ella, solo responde a este mismo equipo. */
  function denied(req) {
    if (!env.APP_PASSWORD) {
      const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress) && !req.headers["x-forwarded-for"] && !env.RENDER;
      return local ? null : { status: 503, message: "Falta configurar APP_PASSWORD en el servidor." };
    }
    const m = /^Basic (.+)$/i.exec(req.headers.authorization || "");
    const pass = m ? Buffer.from(m[1], "base64").toString("utf8").split(":").slice(1).join(":") : "";
    return m && timingSafeEqual(sha(pass), sha(env.APP_PASSWORD)) ? null : { status: 401, message: "Contraseña requerida." };
  }
  const json = (res, data, status = 200) => { res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }); res.end(JSON.stringify(data)); };
  const body = async (req, limit) => {
    const parts = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > limit) throw new Error("El archivo es demasiado grande (máximo 8 MB)."); parts.push(c); }
    try { return JSON.parse(Buffer.concat(parts).toString("utf8") || "{}"); } catch { throw new Error("Solicitud no válida."); }
  };

  const actions = {
    "/api/start": (b) => {
      if (!["image/jpeg", "image/png", "image/webp", "application/pdf"].includes(b.mime)) throw new Error("Usa una foto JPG, PNG o WebP, o un PDF.");
      const bytes = new Uint8Array(Buffer.from(String(b.imageBase64 || ""), "base64"));
      if (!bytes.length) throw new Error("Falta la foto del ticket.");
      return flow.start({ bytes, mime: b.mime, profile: b.profile });
    },
    "/api/confirm": (b) => flow.confirm(b.jobId, { ticket: b.ticket, allowDuplicate: b.allowDuplicate === true }),
    "/api/resume": (b) => flow.resume(b.jobId, { note: b.note, profile: b.profile }),
    "/api/retry": (b) => flow.retry(b.jobId, { profile: b.profile }),
    "/api/verify": (b) => { if (typeof b.arrived !== "boolean") throw new Error("Indica si la factura llegó."); return flow.verify(b.jobId, { arrived: b.arrived }); },
    "/api/cancel": (b) => flow.cancel(b.jobId),
  };

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost"), p = url.pathname;
    res.setHeader("x-content-type-options", "nosniff"); res.setHeader("referrer-policy", "no-referrer"); res.setHeader("x-frame-options", "DENY");
    if (p === "/healthz") { res.writeHead(200); return res.end("ok"); }
    const no = denied(req);
    if (no) { res.writeHead(no.status, { "content-type": "text/plain; charset=utf-8", ...(no.status === 401 ? { "www-authenticate": 'Basic realm="Facturate", charset="UTF-8"' } : {}) }); return res.end(no.message); }
    try {
      if (req.method === "POST" && (Object.hasOwn(actions, p) || p === "/api/check")) {
        // Evita que otra página web dispare acciones con la contraseña guardada en el navegador.
        if (!/^application\/json\b/i.test(req.headers["content-type"] || "") || !["same-origin", "none", undefined].includes(req.headers["sec-fetch-site"])) return json(res, { error: "Solicitud no permitida." }, 403);
        if (p === "/api/check") return json(res, await flow.checkKeys());
        return json(res, { job: await actions[p](await body(req, p === "/api/start" ? 12e6 : 50_000)) });
      }
      if (req.method === "GET" && p === "/api/state") return json(res, { ready: flow.ready, hasAnthropic: Boolean(env.ANTHROPIC_API_KEY), hasBrowserUse: Boolean(env.BROWSER_USE_API_KEY) });
      if (req.method === "GET" && p === "/api/job") return json(res, { job: flow.get(url.searchParams.get("id")) });
      if (req.method === "GET" && p === "/api/memory") { await flow.memory.load().catch(() => { throw new Error("No pude abrir la memoria (base de datos)."); }); return json(res, flow.memory.view()); }
      if (req.method === "GET" && p === "/api/file") {
        const f = flow.file(url.searchParams.get("id"), url.searchParams.get("kind"));
        res.writeHead(200, { "content-type": f.type, "content-disposition": `attachment; filename="${f.name}"`, "cache-control": "no-store" }); return res.end(f.bytes);
      }
      if (req.method === "GET" && p === "/") { res.writeHead(302, { location: "/live" }); return res.end(); }
      if (req.method === "GET" && p === "/live") { const html = await readFile(join(here, "live.html")); res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); return res.end(html); }
      res.writeHead(404, { "content-type": "text/plain" }); res.end("404");
    } catch (e) { json(res, { error: e?.message || "Error", duplicate: Boolean(e?.duplicate) }, 409); }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4321);
  const memory = await openMemory({ env: process.env, file: join(here, "..", "runs", "memoria.jsonl") });
  memory.load().catch(e => console.error("Memoria: no se pudo abrir la base de datos:", e?.code || e?.name || "Error"));
  const server = createApp({ memory });
  server.on("error", (e) => { console.error(e.code === "EADDRINUSE" ? `El puerto ${port} ya está en uso.` : e.message); process.exit(1); });
  // Sin contraseña ni Render, solo se escucha en este equipo.
  server.listen(port, process.env.APP_PASSWORD || process.env.RENDER ? "0.0.0.0" : "127.0.0.1", () => console.log(`Factúrate App 4 (Browser Use) en http://127.0.0.1:${port}/live`));
}
