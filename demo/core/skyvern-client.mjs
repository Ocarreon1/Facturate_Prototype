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
  async readPage(sessionId) {
    const s = await this.getSession(sessionId);
    const u = new URL(s.browser_address || "invalid:");
    // La clave viaja en el encabezado: solo se entrega a un host de Skyvern por conexión cifrada.
    if (u.protocol !== "wss:" || !/(^|\.)skyvern\.com$/i.test(u.hostname)) throw new Error("Dirección de navegador no válida.");
    return readPageOverCdp(u.href, { "x-api-key": this.apiKey });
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

export async function readPageOverCdp(address, headers) {
  const ws = new WebSocket(address, { headers });
  const pending = new Map(); let seq = 0;
  const failAll = () => { for (const p of pending.values()) p.reject(new Error("Se cerró la lectura del navegador.")); pending.clear(); };
  const timer = setTimeout(() => { failAll(); try { ws.close(); } catch {} }, 25_000);
  try {
    await new Promise((ok, bad) => {
      ws.addEventListener("open", ok, { once: true });
      ws.addEventListener("error", () => bad(new Error("No se pudo leer el navegador.")), { once: true });
      ws.addEventListener("close", () => { bad(new Error("No se pudo leer el navegador.")); failAll(); }, { once: true });
    });
    ws.addEventListener("message", (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      const p = pending.get(m.id); if (!p) return; pending.delete(m.id);
      m.error ? p.reject(new Error("El navegador rechazó la lectura.")) : p.resolve(m.result);
    });
    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const id = ++seq; pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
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
  } finally { clearTimeout(timer); try { ws.close(); } catch {} }
}
