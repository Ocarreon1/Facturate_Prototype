// Factúrate · servidor de demostración (Node http, sin dependencias).
// Sirve la UI y expone la API del orquestador. Ejecuta el MOTOR REAL.
// Ejecutar: node demo/server.mjs  → http://127.0.0.1:4321
import http from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Orchestrator } from "./core/orchestrator.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4321);
const env = {
  PROMOTION_THRESHOLD: process.env.PROMOTION_THRESHOLD || "prueba",
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
  BROWSERLESS_TOKEN: process.env.BROWSERLESS_TOKEN,
  ANTHROPIC_READ_MODEL: process.env.ANTHROPIC_READ_MODEL || "claude-haiku-5-5",
  ANTHROPIC_EXPLORE_MODEL: process.env.ANTHROPIC_EXPLORE_MODEL || "claude-sonnet-5-5",
  // Vida máxima de la sesión de Browserless (ms). El plan base tope es 120000 (2 min); el
  // BrowserlessSession lo topa igualmente. Sube con BROWSERLESS_SESSION_TIMEOUT_MS si tu plan es mayor.
  BROWSERLESS_SESSION_TIMEOUT_MS: process.env.BROWSERLESS_SESSION_TIMEOUT_MS,
  DISCOVERY_MAX_LLM_CALLS: process.env.DISCOVERY_MAX_LLM_CALLS,
  DISCOVERY_MAX_NAV: process.env.DISCOVERY_MAX_NAV,
  RECIPES_FILE: process.env.RECIPES_FILE || join(__dirname, "..", ".recipes.json"),
};
const orch = new Orchestrator({ env, logFile: join(__dirname, "..", "runs", "jobs.jsonl") });

const PROFILE = { rfc: "XAXX010101000", legalName: "PERSONA DE PRUEBA", postalCode: "01000", taxRegime: "626", email: "persona@example.invalid" };

// Tickets de demostración (SINTÉTICOS). No hay datos fiscales reales.
const SCENARIOS = {
  conocido: {
    label: "Portal de prueba (receta en borrador)",
    note: "Portal sintético ya aprendido. La receta existe pero no está promovida: ruta B hasta evidenciar.",
    fields: { merchant: "Tienda de Prueba", merchantRfc: "AAA010101AAA", purchaseDate: "2026-12-01", total: "402.00", ticketNumber: "7488590946674074087479", portalUrl: "https://facturacion.example.invalid/consulta", cfdiUse: "Gastos en general" },
    captchaSolvable: false,
  },
  desconocido: {
    label: "Tienda X (comercio desconocido)",
    note: "No hay receta. El sistema la aprende con el explorador y la promueve.",
    fields: { merchant: "Tienda X", purchaseDate: "2026-12-02", total: "99.90", ticketNumber: "123456", portalUrl: "https://facturacion.tiendax.example.invalid/", cfdiUse: "Gastos en general" },
    captchaSolvable: false,
  },
};

const json = (res, data, status = 200) => { res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }); res.end(JSON.stringify(data)); };
const readBody = (req, limit = 200_000) => new Promise((resolve, reject) => { let b = ""; let n = 0; req.on("data", (c) => { n += c.length; if (n > limit) { reject(new Error("body too large")); req.destroy(); return; } b += c; }); req.on("end", () => { try { resolve(b ? JSON.parse(b) : {}); } catch { resolve({}); } }); });
/** Sanitiza las claves que trae el navegador (BYOK). Solo strings no vacías; nunca se loguean. */
const pickKeys = (keys) => {
  const out = {};
  if (keys && typeof keys === "object") {
    if (typeof keys.anthropic === "string" && keys.anthropic.trim()) out.anthropic = keys.anthropic.trim();
    if (typeof keys.browserless === "string" && keys.browserless.trim()) out.browserless = keys.browserless.trim();
  }
  return out;
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const p = url.pathname;
  try {
    // ── API ──────────────────────────────────────────────────────────────
    if (p === "/api/state" && req.method === "GET") {
      return json(res, { scenarios: SCENARIOS, profile: PROFILE, mode: orch.threshold(), threshold: orch.env.PROMOTION_THRESHOLD, store: orch.publicStore(),
        realMode: { ready: Boolean(env.ANTHROPIC_API_KEY && env.BROWSERLESS_TOKEN), hasAnthropic: Boolean(env.ANTHROPIC_API_KEY), hasBrowserless: Boolean(env.BROWSERLESS_TOKEN), readModel: env.ANTHROPIC_READ_MODEL, exploreModel: env.ANTHROPIC_EXPLORE_MODEL, byok: true } });
    }
    if (p === "/api/start-real" && req.method === "POST") {
      // Recibe { imageBase64, mime, profile?, keys? }. Perfil y claves del navegador (BYOK) pisan las del servidor.
      const body = await readBody(req, 12 * 1024 * 1024);
      if (!body.imageBase64) return json(res, { error: "falta imageBase64" }, 400);
      let profile = body.profile;
      if (!profile) { try { profile = JSON.parse(await readFile(join(__dirname, "..", "scripts", "profile.example.json"), "utf8")); } catch { profile = PROFILE; } }
      let bytes; try { bytes = new Uint8Array(Buffer.from(body.imageBase64, "base64")); } catch { return json(res, { error: "imagen inválida" }, 400); }
      const job = await orch.startReal({ bytes, mime: body.mime || "image/jpeg", profile, keys: pickKeys(body.keys) });
      return json(res, { job, store: orch.publicStore() });
    }
    if (p === "/api/start" && req.method === "POST") {
      const { scenario } = await readBody(req);
      const sc = SCENARIOS[scenario] || SCENARIOS.conocido;
      const job = await orch.start({ fields: sc.fields, profile: PROFILE, captchaSolvable: sc.captchaSolvable, scenario });
      return json(res, { job, store: orch.publicStore() });
    }
    if (p === "/api/rehearse-real" && req.method === "POST") {
      const { jobId } = await readBody(req);
      try { return json(res, { job: await orch.rehearseReal(jobId), store: orch.publicStore() }); }
      catch (e) { return json(res, { error: e.message }, 409); }
    }
    if (p === "/api/submit-real" && req.method === "POST") {
      const { jobId } = await readBody(req);
      try { return json(res, { job: await orch.submitReal(jobId), store: orch.publicStore() }); }
      catch (e) { return json(res, { error: e.message }, 409); }
    }
    if (p === "/api/verify" && req.method === "POST") {
      // La persona confirma si la factura llegó a su correo (Sí/No). "No" → feedback a Sonnet.
      const { jobId, arrived } = await readBody(req);
      try { return json(res, { job: await orch.verifySubmission(jobId, { arrived: Boolean(arrived), by: "persona (demo)" }), store: orch.publicStore() }); }
      catch (e) { return json(res, { error: e.message }, 409); }
    }
    if (p === "/api/confirm" && req.method === "POST") {
      const { jobId, by } = await readBody(req);
      try { return json(res, { job: await orch.confirmProposedPath(jobId, { by: by || "responsable (backend)" }), store: orch.publicStore() }); }
      catch (e) { return json(res, { error: e.message }, 409); }
    }
    if (p === "/api/gate" && req.method === "POST") {
      const { jobId } = await readBody(req);
      return json(res, { job: await orch.resolveGate(jobId, { by: "persona (demo)" }), store: orch.publicStore() });
    }
    if (p === "/api/captcha-done" && req.method === "POST") {
      // La persona dice "Ya lo resolví": reanuda la MISMA sesión en el paso siguiente al CAPTCHA.
      const { jobId } = await readBody(req);
      try { return json(res, { job: await orch.resumeCaptcha(jobId, { by: "persona (demo)" }), store: orch.publicStore() }); }
      catch (e) { return json(res, { error: e.message }, 409); }
    }
    if (p === "/api/human-done" && req.method === "POST") {
      // La persona dice "Ya lo hice" (puerta humana: login / bot_check / manual_field): reanuda la MISMA sesión.
      const { jobId } = await readBody(req);
      try { return json(res, { job: await orch.resumeHuman(jobId, { by: "persona (demo)" }), store: orch.publicStore() }); }
      catch (e) { return json(res, { error: e.message }, 409); }
    }
    if (p === "/api/approve" && req.method === "POST") {
      const { jobId } = await readBody(req);
      return json(res, { job: await orch.approve(jobId, { by: "revisor (demo)" }), store: orch.publicStore() });
    }
    if (p === "/api/submit" && req.method === "POST") {
      const { jobId } = await readBody(req);
      try { return json(res, { job: await orch.submit(jobId), store: orch.publicStore() }); }
      catch (e) { return json(res, { error: e.message }, 409); }
    }
    if (p === "/api/recipe" && req.method === "GET") {
      const rec = orch.store.get(url.searchParams.get("id"));
      return rec ? json(res, { recipe: rec }) : json(res, { error: "no encontrada" }, 404);
    }
    if (p === "/api/review" && req.method === "GET") {
      return json(res, { review: orch.reviewList() });
    }
    if (p === "/api/retry" && req.method === "POST") {
      const { jobId } = await readBody(req);
      try { return json(res, { job: await orch.retryFromWall(jobId), store: orch.publicStore() }); }
      catch (e) { return json(res, { error: e.message }, 409); }
    }
    if (p === "/api/jobs" && req.method === "GET") {
      const jobs = [...orch.jobs.values()].map(j => ({ id: j.id, state: j.state, recipeId: j.recipeId || null, updatedAt: j.updatedAt || j.createdAt || null })).reverse();
      return json(res, { jobs });
    }
    if (p === "/api/job" && req.method === "GET") {
      const id = url.searchParams.get("id");
      try { await orch.autoResumeIfCleared(id); } catch {}
      const job = orch.jobs.get(id);
      return job ? json(res, { job: orch.publicJob(job) }) : json(res, { error: "no encontrado" }, 404);
    }

    // ── UI ───────────────────────────────────────────────────────────────
    if (p === "/review" || p === "/review.html") {
      const html = await readFile(join(__dirname, "review.html"), "utf8");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end(html);
    }
    if (p === "/live" || p === "/live.html") {
      const html = await readFile(join(__dirname, "live.html"), "utf8");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end(html);
    }
    if (p === "/" || p === "/index.html") {
      const html = await readFile(join(__dirname, "ui.html"), "utf8");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end(html);
    }
    res.writeHead(404, { "content-type": "text/plain" }); res.end("404");
  } catch (e) {
    json(res, { error: e?.message || "error" }, 500);
  }
});

server.on("error", (e) => {
  if (e.code === "EADDRINUSE") {
    console.error(`FALLO: ya hay un servidor Factúrate demo escuchando en :${PORT} — mátalo antes de reiniciar (proceso obsoleto).`);
    process.exit(1);
  }
  throw e;
});
server.listen(PORT, () => { console.log(`Factúrate demo en http://127.0.0.1:${PORT}  (modo ${orch.threshold()})`); });
