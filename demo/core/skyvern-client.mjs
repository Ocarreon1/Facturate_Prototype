// Factúrate · App 3 · cliente mínimo de Skyvern Cloud (REST + lectura independiente por CDP).
// Sin dependencias. La clave vive solo en el servidor y nunca se escribe en mensajes ni registros.
// Referencia: https://www.skyvern.com/docs (POST /v1/run/tasks, /v1/browser_sessions, GET /v1/runs/{id}).

const BASE = "https://api.skyvern.com";
export const TERMINAL = new Set(["completed", "failed", "terminated", "timed_out", "canceled"]);

export class SkyvernError extends Error {
  /** `uncertain`: no sabemos si Skyvern recibió la orden (red caída, tiempo agotado, 5xx). */
  constructor(message, { status = 0, uncertain = false } = {}) { super(message); this.status = status; this.uncertain = uncertain; }
}

export class SkyvernClient {
  constructor({ apiKey, baseUrl = BASE, fetchImpl = globalThis.fetch }) {
    if (!apiKey) throw new Error("Falta SKYVERN_API_KEY en el servidor.");
    this.apiKey = apiKey.trim(); this.baseUrl = baseUrl; this.fetch = fetchImpl;
  }

  /** Una sola petición, SIN reintentos: repetir una orden podría duplicar una factura. */
  async _req(method, path, body) {
    let r;
    try {
      r = await this.fetch(this.baseUrl + path, {
        method,
        headers: { "x-api-key": this.apiKey, ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(60_000),
      });
    } catch { throw new SkyvernError("No hubo respuesta de Skyvern.", { uncertain: true }); }
    const text = await r.text().catch(() => "");
    if (!r.ok) throw new SkyvernError(explain(r.status), { status: r.status, uncertain: r.status >= 500 });
    try { return text ? JSON.parse(text) : {}; }
    catch { throw new SkyvernError("Skyvern respondió algo que no se pudo leer.", { status: r.status, uncertain: true }); }
  }

  createSession({ timeoutMinutes = 60, proxyLocation } = {}) {
    return this._req("POST", "/v1/browser_sessions", {
      timeout: timeoutMinutes, needs_live_view: true,
      ...(proxyLocation ? { proxy_location: proxyLocation } : {}),
    });
  }
  getSession(id) { return this._req("GET", `/v1/browser_sessions/${encodeURIComponent(id)}`); }
  closeSession(id) { return this._req("POST", `/v1/browser_sessions/${encodeURIComponent(id)}/close`); }

  runTask({ prompt, url, sessionId, schema, title, maxSteps, engine }) {
    return this._req("POST", "/v1/run/tasks", {
      prompt, engine, title, browser_session_id: sessionId, data_extraction_schema: schema, max_steps: maxSteps,
      ...(url ? { url } : {}),
    });
  }
  getRun(id) { return this._req("GET", `/v1/runs/${encodeURIComponent(id)}`); }
  cancelRun(id) { return this._req("POST", `/v1/runs/${encodeURIComponent(id)}/cancel`); }

  /**
   * Lee lo que el navegador REALMENTE contiene, sin preguntarle al agente.
   * Devuelve { fields:[{label,value}], text, urls }. Solo lectura: no escribe ni hace clic.
   */
  async readPage(sessionId) { return readPageOverCdp(await this._address(sessionId), { "x-api-key": this.apiKey }); }

  /** Pulsa UNA vez el botón final en la página ya abierta. Ver pressFinalOverCdp. */
  async pressFinal(sessionId, opts) { return pressFinalOverCdp(await this._address(sessionId), { "x-api-key": this.apiKey }, opts); }

  async _address(sessionId) {
    const s = await this.getSession(sessionId);
    const u = new URL(s.browser_address || "invalid:");
    // La clave viaja en el encabezado: solo se entrega a un host de Skyvern por conexión cifrada.
    if (u.protocol !== "wss:" || !/(^|\.)skyvern\.com$/i.test(u.hostname)) throw new Error("Dirección de navegador no válida.");
    return u.href;
  }
}

function explain(status) {
  if (status === 401 || status === 403) return `Skyvern rechazó la clave o el permiso (${status}). Revisa SKYVERN_API_KEY y tu plan.`;
  if (status === 402) return "La cuenta de Skyvern no tiene créditos o le falta activar la prueba (402).";
  if (status === 410) return "La sesión del navegador ya terminó (410).";
  if (status === 429) return "Skyvern está recibiendo demasiadas solicitudes (429). Espera un momento.";
  if (status === 400 || status === 422) return `Skyvern no aceptó la configuración (${status}). Si es por la salida de México, prueba SKYVERN_PROXY_LOCATION=none.`;
  return `Skyvern respondió con error ${status}.`;
}

// Corre dentro de la página. Recorre shadow DOM e iframes del mismo origen; omite contraseñas.
export const READ_EXPR = `(() => {
  const fields = []; let text = "";
  const walk = (root) => {
    for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot) walk(el.shadowRoot);
      if (el.tagName === "IFRAME") { try { if (el.contentDocument) { text += "\\n" + (el.contentDocument.body?.innerText || ""); walk(el.contentDocument); } } catch {} }
      if (!/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) || /^(password|hidden|submit|button|file|image)$/i.test(el.type || "")) continue;
      if ((el.type === "checkbox" || el.type === "radio") && !el.checked) continue;
      const value = el.tagName === "SELECT" ? (el.selectedOptions[0]?.textContent || el.value) : el.value;
      const label = el.labels?.[0]?.textContent || el.getAttribute("aria-label") || el.placeholder || el.name || el.id || "";
      if (value) fields.push({ label: label.trim().slice(0, 80), value: String(value).trim().slice(0, 300) });
    }
  };
  text += document.body?.innerText || ""; walk(document);
  return { fields: fields.slice(0, 200), text: text.slice(0, 40000), url: location.href };
})()`;

async function withCdp(address, headers, limitMs, work) {
  const ws = new WebSocket(address, { headers });
  const pending = new Map(), listeners = new Set(); let seq = 0;
  const failAll = () => { for (const p of pending.values()) p.reject(new Error("Se cerró la lectura del navegador.")); pending.clear(); };
  const timer = setTimeout(() => { failAll(); try { ws.close(); } catch {} }, limitMs);
  try {
    await new Promise((ok, bad) => {
      ws.addEventListener("open", ok, { once: true });
      ws.addEventListener("error", () => bad(new Error("No se pudo leer el navegador.")), { once: true });
      ws.addEventListener("close", () => { bad(new Error("No se pudo leer el navegador.")); failAll(); }, { once: true });
    });
    ws.addEventListener("message", (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.method) { for (const l of listeners) l(m); return; }
      const p = pending.get(m.id); if (!p) return; pending.delete(m.id);
      m.error ? p.reject(new Error("El navegador rechazó la lectura.")) : p.resolve(m.result);
    });
    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      if (ws.readyState !== 1) return reject(new Error("Se cerró la lectura del navegador."));
      const id = ++seq; pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
    return await work({ send, onEvent: (l) => listeners.add(l) });
  } finally { clearTimeout(timer); try { ws.close(); } catch {} }
}

async function readAll(send) {
  const { targetInfos } = await send("Target.getTargets");
  const out = { fields: [], text: "", urls: [] };
  for (const t of targetInfos.filter(t => ["page", "iframe"].includes(t.type) && /^https?:/.test(t.url)).slice(0, 12)) {
    try {
      const { sessionId } = await send("Target.attachToTarget", { targetId: t.targetId, flatten: true });
      const r = await send("Runtime.evaluate", { expression: READ_EXPR, returnByValue: true }, sessionId);
      const v = r.result?.value;
      if (v) { out.fields.push(...v.fields); out.text += "\n" + v.text; if (t.type === "page") out.urls.push(v.url); }
      await send("Target.detachFromTarget", { sessionId });
    } catch { /* una pestaña que no se deja leer no invalida las demás */ }
  }
  if (!out.urls.length) throw new Error("No se encontró la página del portal.");
  return out;
}

export const readPageOverCdp = (address, headers) => withCdp(address, headers, 25_000, ({ send }) => readAll(send));

// Botones visibles y habilitados cuyo texto es EXACTAMENTE el esperado. Con `press`, solo pulsa si hay uno.
const buttonExpr = (label, press) => `(() => {
  const norm = (v) => String(v || "").normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").replace(/\\s+/g, " ").trim().toLowerCase();
  const want = norm(${JSON.stringify(label)}), found = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot) walk(el.shadowRoot);
      if (el.tagName === "IFRAME") { try { if (el.contentDocument) walk(el.contentDocument); } catch {} }
      if (!el.matches("button, a, input[type=submit], input[type=button], [role=button]")) continue;
      if (norm(el.tagName === "INPUT" ? el.value : el.innerText) !== want) continue;
      if (el.disabled || el.getAttribute("aria-disabled") === "true" || !el.getClientRects().length || getComputedStyle(el).visibility !== "visible") continue;
      found.push(el);
    }
  };
  walk(document);
  if (${press ? "true" : "false"} && found.length === 1) { found[0].scrollIntoView({ block: "center" }); found[0].click(); }
  return found.length;
})()`;

/**
 * Último paso, sin IA: relee la página, exige que `check(page)` la apruebe, busca un único botón
 * con el texto esperado en un sitio ya verificado (`hosts`) y lo pulsa UNA vez.
 * Devuelve { pressed, before, after, dialogs, problem }. `pressed` es true desde que se ORDENA el clic:
 * si después se corta la conexión, el resultado es incierto, nunca «no se pulsó».
 */
export async function pressFinalOverCdp(address, headers, { label, hosts, check, waitMs = 45_000, pollMs = 1500 }) {
  const out = { pressed: false, before: "", after: "", dialogs: [], problem: "" };
  try {
    await withCdp(address, headers, waitMs + 40_000, async ({ send, onEvent }) => {
      const page = await readAll(send); out.before = page.text;
      const reason = check(page); if (reason) throw new Error(reason);
      const { targetInfos } = await send("Target.getTargets"), hits = [];
      for (const t of targetInfos.filter(t => t.type === "page" && /^https?:/.test(t.url) && hosts.includes(new URL(t.url).host))) {
        const { sessionId } = await send("Target.attachToTarget", { targetId: t.targetId, flatten: true });
        const n = (await send("Runtime.evaluate", { expression: buttonExpr(label, false), returnByValue: true }, sessionId)).result?.value || 0;
        for (let i = 0; i < n; i++) hits.push(sessionId);
      }
      if (hits.length !== 1) throw new Error(hits.length ? `Hay ${hits.length} botones «${label}» y no sé cuál es el final.` : `No encontré el botón «${label}» habilitado en el portal.`);
      const sessionId = hits[0]; let accepted = false;
      onEvent((m) => {
        if (m.method !== "Page.javascriptDialogOpening" || m.sessionId !== sessionId) return;
        out.dialogs.push(String(m.params.message || "").slice(0, 300));
        // Se acepta una sola confirmación de esta misma solicitud; una segunda podría ser otro envío.
        const accept = m.params.type === "alert" || (m.params.type === "confirm" && !accepted);
        if (m.params.type === "confirm") accepted = true;
        send("Page.handleJavaScriptDialog", { accept }, sessionId).catch(() => {});
      });
      await send("Page.enable", {}, sessionId);
      out.pressed = true;
      const n = (await send("Runtime.evaluate", { expression: buttonExpr(label, true), returnByValue: true, userGesture: true }, sessionId).catch(() => null))?.result?.value;
      if (typeof n === "number" && n !== 1) { out.pressed = false; throw new Error("El botón cambió antes de pulsarlo."); }
      // Espera a que aparezca texto nuevo y deje de cambiar.
      const end = Date.now() + waitMs; let last = null;
      while (Date.now() < end) {
        await new Promise(r => setTimeout(r, pollMs));
        const text = await readAll(send).then(p => p.text).catch(() => null);
        if (text === null) continue;
        out.after = text;
        const fresh = newLines(out.before, text).filter(l => !/^(cargando|procesando|espere|loading)/i.test(l)).join("\n");
        if (fresh && fresh === last && !/^\s*(cargando|procesando)/im.test(text)) break;
        last = fresh;
      }
    });
  } catch (e) { out.problem = e.message; }
  return out;
}

/** Renglones de `after` que no estaban en `before`. */
export function newLines(before, after) {
  const old = new Set(String(before).split("\n").map(l => l.trim()));
  return [...new Set(String(after).split("\n").map(l => l.trim()))].filter(l => l && !old.has(l));
}
