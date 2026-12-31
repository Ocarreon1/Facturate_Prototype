// Factúrate · App 4 · cliente mínimo de Browser Use Cloud (API v4 + lectura independiente por CDP).
// Sin dependencias. La clave vive solo en el servidor. Ni ella ni la dirección CDP (que lleva un token) se escriben en mensajes ni registros.
// Referencia: https://docs.browser-use.com/llms.txt (POST /runs, GET /runs/{id}/events, POST y PATCH /browsers).

import { inflateRawSync } from "node:zlib";
import { withCdp, PAGE_LIB } from "./cdp.mjs";
import { PageDriver } from "./page-driver.mjs";

const BASE = "https://api.browser-use.com/api/v4";
export const TERMINAL = new Set(["completed", "failed", "cancelled"]);

export class BrowserUseError extends Error {
  /** `uncertain`: no sabemos si Browser Use recibió la orden (red caída, tiempo agotado, 5xx). */
  constructor(message, { status = 0, uncertain = false } = {}) { super(message); this.status = status; this.uncertain = uncertain; }
}

const browserUseUrl = (u) => { try { const x = new URL(u); return x.protocol === "https:" && /(^|\.)browser-use\.com$/i.test(x.hostname) ? x.href : null; } catch { return null; } };

export class BrowserUseClient {
  constructor({ apiKey, baseUrl = BASE, fetchImpl = globalThis.fetch }) {
    if (!apiKey) throw new Error("Falta BROWSER_USE_API_KEY en el servidor.");
    this.apiKey = apiKey.trim(); this.baseUrl = baseUrl; this.fetch = fetchImpl; this.cdp = new Map();
  }

  /** Una sola petición, SIN reintentos: repetir una orden podría duplicar una factura o dejar dos navegadores cobrando. */
  async _req(method, path, body, limitMs = 60_000) {
    let r;
    try {
      r = await this.fetch(this.baseUrl + path, {
        method, headers: { "X-Browser-Use-API-Key": this.apiKey, ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(limitMs),
      });
    } catch { throw new BrowserUseError("No hubo respuesta de Browser Use.", { uncertain: true }); }
    const text = await r.text().catch(() => "");
    if (!r.ok) throw new BrowserUseError(explain(r.status, text), { status: r.status, uncertain: r.status >= 500 });
    try { return text ? JSON.parse(text) : {}; }
    catch { throw new BrowserUseError("Browser Use respondió algo que no se pudo leer.", { status: r.status, uncertain: true }); }
  }

  /** Navegador suelto, sin agente: lo usa el explorador. `proxyCountry` null = sin proxy. */
  async openBrowser({ timeoutMinutes = 60, proxyCountry = null, record = false, limitMs } = {}) {
    const b = await this._req("POST", "/browsers", { timeout: timeoutMinutes, proxyCountryCode: proxyCountry, enableRecording: record }, limitMs);
    if (!b.id) throw new Error("Browser Use no devolvió el navegador.");
    if (b.cdpUrl) this.cdp.set(b.id, b.cdpUrl);
    return { id: b.id, liveUrl: browserUseUrl(b.liveUrl) };
  }
  /** Cerrar la conexión no basta: el navegador cobra hasta que la API lo detiene. */
  async stopBrowser(id) {
    const b = await this._req("PATCH", `/browsers/${encodeURIComponent(id)}`, { action: "stop" }, 15_000); this.cdp.delete(id);
    if (b.status !== "stopped") throw new BrowserUseError("Browser Use no confirmó que el navegador se detuvo.", { uncertain: true });
  }

  /** Tarea para el agente. Con `sessionId` continúa en el mismo navegador y la misma página. */
  async startRun({ task, schema, sessionId = null, model, maxUsd, keepAlive, proxyCountry = null, record = false }) {
    const r = await this._req("POST", "/runs", { task, outputSchema: schema, ...(sessionId ? { sessionId } : { model, maxCostUsd: maxUsd, keepAlive, browserSettings: { proxyCountryCode: proxyCountry, record } }) });
    if (!r.id || !r.sessionId) throw new Error("Browser Use no devolvió el identificador de la tarea.");
    return { id: r.id, sessionId: r.sessionId, status: r.status };
  }
  async getRun(id) {
    const path = `/runs/${encodeURIComponent(id)}`, { status } = await this._req("GET", path + "/status");
    if (!TERMINAL.has(status)) return { status };
    const r = await this._req("GET", path);
    return { status: r.status, output: r.output, failure_reason: r.error || "", steps: r.stepCount ?? null };
  }
  /** Navegador de una tarea: solo se conoce por sus eventos. */
  async runBrowser(id) {
    const { events = [] } = await this._req("GET", `/runs/${encodeURIComponent(id)}/events?include_output=false`);
    const e = events.filter(e => ["browser.ready", "browser.reattached"].includes(e.type) && e.data?.browser_session_id).at(-1);
    return e ? { id: e.data.browser_session_id, liveUrl: browserUseUrl(e.data.live_view_url) } : null;
  }
  cancelRun(id) { return this._req("POST", `/runs/${encodeURIComponent(id)}/cancel`); }

  /** Costo registrado en dólares: tareas del agente (modelo, navegador y proxy) más navegadores sueltos. */
  async cost({ sessions = [], browsers = [] }) {
    let usd = 0;
    for (const id of sessions) usd += Number((await this._req("GET", `/sessions/${encodeURIComponent(id)}/cost`)).totalCostUsd) || 0;
    for (const id of browsers) { const b = await this._req("GET", `/browsers/${encodeURIComponent(id)}`); usd += (Number(b.browserCost) || 0) + (Number(b.proxyCost) || 0); }
    return usd;
  }

  /**
   * Lee lo que el navegador REALMENTE contiene, sin preguntarle al agente.
   * Devuelve { fields:[{label,value}], text, urls }. Solo lectura: no escribe ni hace clic.
   */
  async readPage(id) { return readPageOverCdp(await this._address(id), {}); }

  /** Pulsa UNA vez el botón final en la página ya abierta. Ver pressFinalOverCdp. */
  async pressFinal(id, opts) { return pressFinalOverCdp(await this._address(id), {}, opts); }

  /** Descarga el XML y el PDF que el portal ya ofrece. Ver downloadOverCdp. */
  async downloadInvoice(id, opts) { return downloadOverCdp(await this._address(id), {}, opts); }

  /** Controles de página para el agente explorador. Ver page-driver.mjs. */
  driver(id) { return new PageDriver(() => this._address(id), {}); }

  /** Browser Use intenta resolver los CAPTCHA por su cuenta. Aquí solo se espera a que termine. */
  async waitCaptcha(id, opts) { return waitCaptchaOverCdp(await this._address(id), {}, opts); }

  /** Prueba de la conexión, sin datos ni tickets: abre example.com y detiene el navegador. */
  async selfCheck() {
    let b, read = false, problem = "", stopped = false;
    try { b = await this.openBrowser({ timeoutMinutes: 5, limitMs: 15_000 }); }
    catch (e) {
      if (!e.uncertain) throw e;
      // Pudo abrirse sin avisar. No se abre otro ni se detiene ninguno: se dice cuáles están abiertos.
      const open = (await this._req("GET", "/browsers", null, 15_000).catch(() => null))?.items?.filter(x => x.status === "active").map(x => `${x.id} (${x.startedAt})`);
      throw new Error(`${e.message} No sé si el navegador se abrió. ${open ? `Abiertos ahora: ${open.join(", ") || "ninguno"}.` : "Revísalo en su panel."}`);
    }
    try {
      const d = this.driver(b.id), r = await d.goto("https://example.com/"); if (r.error) throw new Error("La página de prueba no abrió: " + r.error);
      // Se comprueba la dirección y que haya texto, no las palabras: example.com ya cambió su contenido una vez.
      for (let i = 0; i < 5 && !read; i++) { if (i) await new Promise(r => setTimeout(r, 1000)); const p = await this.readPage(b.id); read = Boolean(p.text.trim()) && p.urls.some(u => { try { return new URL(u).hostname === "example.com"; } catch { return false; } }); }
    } catch (e) { problem = e.message; }
    for (let i = 0; i < 3 && !stopped; i++) try { await this.stopBrowser(b.id); stopped = true; } catch (e) { if (e.status === 403) break; }
    if (!problem && !read) problem = "La página de prueba no mostró lo esperado.";
    return { ok: !problem && stopped, stopped, problem: problem || (stopped ? "" : `No pude confirmar que el navegador ${b.id} se detuvo. Deténlo en el panel de Browser Use.`) };
  }

  async _address(id) {
    if (!this.cdp.has(id)) {
      const b = await this._req("GET", `/browsers/${encodeURIComponent(id)}`);
      if (b.status === "stopped") throw new Error("El navegador ya se cerró.");
      if (!b.cdpUrl) throw new Error("Browser Use no dio acceso al navegador. La clave debe ser de acceso completo, no restringida.");
      this.cdp.set(id, b.cdpUrl);
    }
    const url = browserUseUrl(this.cdp.get(id).replace(/^wss:/, "https:"));
    if (!url) throw new Error("Dirección de navegador no válida.");
    return url.replace(/^https:/, "wss:");
  }
}

function explain(status, text = "") {
  let detail = ""; try { const d = JSON.parse(text).detail; detail = typeof d === "string" ? d : Array.isArray(d) ? d.map(x => `${(x.loc || []).at(-1)}: ${x.msg}`).join("; ") : d?.message || ""; } catch { /* sin detalle */ }
  detail = detail ? ` Detalle: ${detail.slice(0, 200)}` : "";
  if (status === 401) return "Browser Use rechazó la clave (401). Revisa BROWSER_USE_API_KEY.";
  if (status === 403) return `Browser Use no dio permiso (403). Usa una clave de acceso completo y revisa que tu plan incluya el modelo elegido.${detail}`;
  if (status === 402) return `La cuenta de Browser Use no tiene saldo o llegó a su límite de gasto (402).${detail}`;
  if (status === 404) return "Browser Use ya no encuentra ese navegador o tarea (404).";
  if (status === 422 || status === 400) return `Browser Use no aceptó la configuración (${status}).${detail}`;
  if (status === 429) return "Browser Use tiene demasiados navegadores o solicitudes a la vez (429). Espera un momento.";
  return `Browser Use respondió con error ${status}.`;
}

const SOLVED_EXPR = `(() => { const v = [...document.querySelectorAll("[name=g-recaptcha-response],[name=h-captcha-response],[name=cf-turnstile-response]")].map(e => e.value); return v.some(Boolean); })()`;
/** Espera a que el navegador avise que resolvió el CAPTCHA, o a que la página ya tenga la respuesta. */
export async function waitCaptchaOverCdp(address, headers, { waitMs = 90_000, idleMs = 25_000, pollMs = 1500, cancelled = () => false } = {}) {
  let started = false, finished = null;
  try {
    return await withCdp(address, headers, waitMs + 20_000, async ({ send, onEvent }) => {
      onEvent(m => { if (m.method === "BrowserUse.captchaSolverStarted") { started = true; finished = null; } if (m.method === "BrowserUse.captchaSolverFinished") finished = Boolean(m.params?.success); });
      const { targetInfos } = await send("Target.getTargets"), ids = [];
      for (const t of targetInfos.filter(t => t.type === "page" && /^https?:/.test(t.url))) ids.push((await send("Target.attachToTarget", { targetId: t.targetId, flatten: true })).sessionId);
      await send("BrowserUse.setCaptchaSolverEnabled", { enabled: true }).catch(() => {});
      // Si el servicio ni siquiera empieza (por ejemplo, una imagen con letras), no se espera todo el plazo.
      for (const t0 = Date.now(); Date.now() - t0 < (started ? waitMs : idleMs) && !cancelled();) {
        if (finished) return { ok: true, message: "" };
        for (const s of ids) if ((await send("Runtime.evaluate", { expression: SOLVED_EXPR, returnByValue: true }, s).catch(() => null))?.result?.value) return { ok: true, message: "" };
        if (finished === false) return { ok: false, message: "Browser Use no pudo resolverlo" };
        await new Promise(r => setTimeout(r, pollMs));
      }
      return { ok: false, message: "Browser Use no lo resolvió a tiempo" };
    });
  } catch (e) { return { ok: false, message: e.message }; }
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

const buttonExpr = (label, press) => `(() => {${PAGE_LIB}
  let found = buttons(document).filter(el => labels(el).includes(norm(${JSON.stringify(label)})));
  // Con textos repetidos se descartan solo las ligas del menú, que llevan a otra página (gasofac.mx). Si queda más de uno, no se adivina.
  if (found.length > 1) found = found.filter(el => !(el.tagName === "A" && el.closest("nav,[role=navigation]") && /^(?!#|javascript:)./i.test((el.getAttribute("href") || "").trim())));
  if (${press ? "true" : "false"} && found.length === 1) { found[0].scrollIntoView({ block: "center" }); found[0].click(); }
  return found.length;
})()`;
const DIALOGS_EXPR = `(() => {${PAGE_LIB} return dialogs().map(d => ({ text: textOf(d), buttons: buttons(d).map(b => labels(b).at(-1)).filter(Boolean) })); })()`;
const dialogPressExpr = ({ text, label }) => `(() => {${PAGE_LIB}
  const d = dialogs().filter(el => textOf(el) === ${JSON.stringify(text)}); if (d.length !== 1) return 0;
  const b = buttons(d[0]).filter(el => labels(el).includes(norm(${JSON.stringify(label)}))); if (b.length === 1) b[0].click(); return b.length;
})()`;

const BUSY = /^\s*(cargando|procesando|espere|por favor espere|loading)/im;
/** ¿Es la misma ventana que ya se confirmó, aunque su texto haya cambiado un poco? */
const sameDialog = (a, b) => { const x = a.split("\n").map(l => l.trim()).filter(Boolean), y = new Set(b.split("\n").map(l => l.trim())); return x.filter(l => y.has(l)).length >= x.length * 0.6; };

/**
 * Último tramo, sin IA: relee la página, exige que `check(page)` la apruebe, pulsa UNA vez el único
 * botón con el texto esperado en un sitio ya verificado (`hosts`) y sigue las confirmaciones del portal.
 * `decide({ dialogs, fresh })` responde { press: { text, label } }, { done: true }, { stop: motivo } o {} (esperar).
 * Cada ventana se confirma una sola vez y hay un máximo de `maxConfirms`.
 * `pressed` es true desde que se ORDENA el primer clic: si después se corta la conexión, el resultado
 * es incierto, nunca «no se pulsó».
 */
export async function pressFinalOverCdp(address, headers, { label, hosts, check, decide = () => ({}), onStep = () => {}, waitMs = 60_000, pollMs = 1500, maxConfirms = 4 }) {
  const out = { pressed: false, confirms: [], before: "", after: "", dialogs: [], problem: "", stopped: "" };
  try {
    await withCdp(address, headers, waitMs * (maxConfirms + 1) + 40_000, async ({ send, onEvent }) => {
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
      const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true, userGesture: true }, sessionId).catch(() => null))?.result?.value;
      onEvent((m) => {
        if (m.method !== "Page.javascriptDialogOpening" || m.sessionId !== sessionId) return;
        out.dialogs.push(String(m.params.message || "").slice(0, 300));
        // Se acepta una sola confirmación nativa; una segunda podría ser otro envío.
        const accept = m.params.type === "alert" || (m.params.type === "confirm" && !accepted);
        if (m.params.type === "confirm") accepted = true;
        send("Page.handleJavaScriptDialog", { accept }, sessionId).catch(() => {});
      });
      await send("Page.enable", {}, sessionId);
      // Las ventanas que ya estaban abiertas (cookies, avisos) no son confirmaciones de esta solicitud.
      const handled = (await evaluate(DIALOGS_EXPR) || []).map(d => d.text);
      out.pressed = true;
      const n = await evaluate(buttonExpr(label, true));
      if (typeof n === "number" && n !== 1) { out.pressed = false; throw new Error("El botón cambió antes de pulsarlo."); }
      let end = Date.now() + waitMs, last = null, same = 0;
      while (Date.now() < end) {
        await new Promise(r => setTimeout(r, pollMs));
        const text = await readAll(send).then(p => p.text).catch(() => null), open = await evaluate(DIALOGS_EXPR);
        if (text === null) continue;
        out.after = text;
        if (BUSY.test(text)) { last = null; same = 0; continue; }
        const fresh = newLines(out.before, text).join("\n"), dialogs = (open || []).filter(d => !handled.some(h => sameDialog(h, d.text)));
        const step = decide({ dialogs, fresh });
        if (step.stop) { out.stopped = step.stop; return; }
        if (step.done) return;
        if (step.press) {
          if (out.confirms.length >= maxConfirms) { out.stopped = "El portal pidió demasiadas confirmaciones."; return; }
          // Se anota ANTES de pulsar: si se pierde la respuesta, esa ventana no se vuelve a pulsar.
          handled.push(step.press.text); out.confirms.push(step.press.label);
          if (await evaluate(dialogPressExpr(step.press)) === 0) { handled.pop(); out.confirms.pop(); continue; }
          onStep(step.press.label); if (step.press.info) out.dialogs.push(step.press.text);
          end = Date.now() + waitMs; last = null; same = 0; continue;
        }
        same = fresh && fresh === last ? same + 1 : 0; last = fresh;
        if (same >= 6 && !dialogs.length) return; // la página dejó de cambiar
      }
    });
  } catch (e) { out.problem = e.message; }
  return out;
}

/** Reconoce el archivo por su contenido, no por lo que diga el portal. */
export function fileKind(bytes) {
  if (bytes.subarray(0, 1024).includes("%PDF-")) return "pdf";
  return /<(\w+:)?Comprobante[\s>]/.test(bytes.subarray(0, 4000).toString("utf8")) ? "xml" : null;
}

/** Archivos XML y PDF dentro de un ZIP (hasta 10, de 10 MB cada uno). Un ZIP dañado devuelve lo que se pueda leer. */
export function unzip(b) {
  const out = [];
  try {
    const end = b.lastIndexOf(Buffer.from("PK\x05\x06", "latin1")); if (end < 0) return out;
    for (let i = 0, p = b.readUInt32LE(end + 16); i < Math.min(b.readUInt16LE(end + 10), 10) && b.readUInt32LE(p) === 0x02014b50; i++) {
      const method = b.readUInt16LE(p + 10), size = b.readUInt32LE(p + 20), at = b.readUInt32LE(p + 42), start = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28), raw = b.subarray(start, start + size);
      if (method === 0) out.push(Buffer.from(raw)); else if (method === 8) out.push(inflateRawSync(raw, { maxOutputLength: 1e7 }));
      p += 46 + b.readUInt16LE(p + 28) + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
    }
  } catch { /* lo ya leído sigue sirviendo */ }
  return out;
}

// Botones de descarga visibles. `press` pulsa el que ocupa ese lugar, sin abrir otra pestaña:
// así la respuesta pasa por esta página y podemos guardarla.
const downloadExpr = (kind, press = -1) => `(() => {${PAGE_LIB}
  const own = (el) => norm([el.innerText, el.tagName === "INPUT" ? el.value : "", el.title, el.getAttribute("aria-label"), el.alt, ...[...el.querySelectorAll("img,[title]")].flatMap(x => [x.alt, x.title])].join(" "));
  const file = (el) => norm([el.getAttribute("href"), el.id, el.getAttribute("src"), ...[...el.querySelectorAll("img")].map(x => x.getAttribute("src"))].join(" "));
  let hits = [...new Set([...buttons(document), ...all(document, "input[type=image]").filter(seen)])].filter(el => {
    // Edicom llama «fuente» al XML.
    const t = own(el).replace(/\\b(descargar|download) (archivo |fichero )?(fuente|source)\\b/, "$& xml"); if (/cancel|elimin|correo|e-?mail|enviar|reenvi|nuev|refactur|privacidad|manual|ayuda|guia|terminos/.test(t + " " + file(el))) return false;
    if (/facturar|generar|emitir|timbrar|solicitar|confirmar|aceptar/.test(t)) return false; // nada que pueda pedir otra factura
    return /\\b(xml|pdf)\\b/.test(t) ? new RegExp("\\\\b${kind}\\\\b").test(t) : (!t || /descarg|download/.test(t)) && file(el).includes("${kind}");
  });
  hits = hits.filter(el => !hits.some(o => o !== el && el.contains(o)));
  const el = hits[${press}];
  if (el) {
    if (!window.__facBlobs) {
      window.__facBlobs = [];
      const make = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (b) => { if (b instanceof Blob && b.size < 1e7) { const r = new FileReader(); r.onload = () => window.__facBlobs.push(String(r.result).split(",")[1] || ""); r.readAsDataURL(b); } return make(b); };
      const go = (u) => { if (u && !/^(blob:|about:)/.test(u)) location.href = u; };
      window.open = (u) => { go(u && String(u)); return { closed: false, focus() {}, close() {}, document: { write() {}, close() {} }, get location() { return { set href(v) { go(v); }, replace: go, assign: go }; }, set location(v) { go(v); } }; };
    }
    const href = el.getAttribute("href") || "";
    if (/^data:[^,]*;base64,/.test(href)) { window.__facBlobs.push(href.split(",")[1]); return hits.length; }
    document.querySelectorAll("form[target], a[target], base[target]").forEach(x => x.removeAttribute("target")); el.removeAttribute("target");
    el.scrollIntoView({ block: "center" }); el.click();
  }
  return hits.length;
})()`;
const BLOBS_EXPR = "(window.__facBlobs || []).splice(0)";

/**
 * Con la factura YA emitida, pulsa los botones de descarga del portal y captura los archivos al vuelo.
 * Nunca pulsa otra cosa. `accept(kind, bytes)` decide si el archivo es el de esta factura.
 * Devuelve { files: { xml?, pdf? }, problem }; si algo falla, entrega lo que haya conseguido.
 */
export async function downloadOverCdp(address, headers, { hosts, accept = () => true, waitMs = 45_000, pollMs = 500 }) {
  const files = {}, out = { files, problem: "" }, odd = new Set(), pressed = [];
  const take = (base64) => {
    const bytes = Buffer.from(base64, "base64"); if (bytes.length > 1e7) return null;
    let found = null;
    for (const b of bytes.subarray(0, 2).toString("latin1") === "PK" ? unzip(bytes) : [bytes]) { const kind = fileKind(b); if (!kind) continue; found = kind; if (!files[kind] && accept(kind, b)) files[kind] = b; }
    // Solo tipo y tamaño, nunca el contenido: sirve para saber qué entregó el portal.
    if (!found) odd.add(`${bytes.subarray(0, 4).toString("latin1").replace(/[^\x20-\x7e]/g, ".")} (${bytes.length} bytes)`);
    return found;
  };
  try {
    await withCdp(address, headers, waitMs * 5 + 20_000, async ({ send, onEvent }) => {
      const { targetInfos } = await send("Target.getTargets"); let sessionId = null;
      const run = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true, userGesture: true }, sessionId).catch(() => null))?.result?.value;
      for (const t of targetInfos.filter(t => t.type === "page" && /^https?:/.test(t.url) && hosts.includes(new URL(t.url).host)).reverse()) {
        ({ sessionId } = await send("Target.attachToTarget", { targetId: t.targetId, flatten: true }));
        if (await run(downloadExpr("xml")) || await run(downloadExpr("pdf"))) break;
        sessionId = null;
      }
      if (!sessionId) throw new Error("El portal no muestra botones para descargar el PDF o el XML.");
      const mine = sessionId;
      onEvent(async (m) => {
        if (m.sessionId !== mine) return;
        if (m.method === "Page.javascriptDialogOpening") return void send("Page.handleJavaScriptDialog", { accept: m.params.type === "alert" }, mine).catch(() => {});
        if (m.method !== "Fetch.requestPaused") return;
        const { requestId, resourceType, responseStatusCode: status, responseHeaders = [] } = m.params;
        const head = (n) => responseHeaders.find(h => h.name.toLowerCase() === n)?.value || "";
        let kind = null;
        if (status === 200 && (/attachment/i.test(head("content-disposition")) || /pdf|xml|octet-stream|download/i.test(head("content-type"))) && !(Number(head("content-length")) > 1e7)) {
          const body = await send("Fetch.getResponseBody", { requestId }, mine).catch(() => null);
          if (body) kind = take(body.base64Encoded ? body.body : Buffer.from(body.body, "utf8").toString("base64"));
        }
        // Con 204 el navegador se queda en la página del portal y el otro botón sigue disponible.
        (kind && resourceType === "Document" ? send("Fetch.fulfillRequest", { requestId, responseCode: 204 }, mine) : send("Fetch.continueRequest", { requestId }, mine)).catch(() => {});
      });
      await send("Page.enable", {}, mine);
      await send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Response" }] }, mine);
      for (const kind of ["xml", "pdf"]) {
        if (files[kind]) continue; // ya venía en el ZIP
        // Mientras prepara un archivo, el portal puede esconder los botones.
        let n = 0;
        for (const end = Date.now() + (pressed.length ? waitMs / 3 : 0); !(n = await run(downloadExpr(kind)) || 0) && Date.now() < end;) await new Promise(r => setTimeout(r, pollMs));
        // El XML se puede comprobar; el PDF no, así que con varios PDF no se adivina cuál es.
        for (let i = 0; i < Math.min(n, kind === "xml" ? 3 : 1) && !files[kind]; i++) {
          if (kind === "pdf" && n > 1) break;
          pressed.push(kind); await run(downloadExpr(kind, i));
          for (const end = Date.now() + waitMs; Date.now() < end && !files[kind];) { await new Promise(r => setTimeout(r, pollMs)); for (const b of await run(BLOBS_EXPR) || []) take(b); }
        }
      }
    });
    if (!files.xml || !files.pdf) out.problem = `Pulsé: ${pressed.join(", ") || "nada"}.` + (odd.size ? ` Recibí algo que no reconozco: ${[...odd].slice(0, 3).join(", ")}.` : "");
  } catch (e) { out.problem = e.message; }
  return out;
}

/** Renglones de `after` que no estaban en `before`. */
export function newLines(before, after) {
  const old = new Set(String(before).split("\n").map(l => l.trim()));
  return [...new Set(String(after).split("\n").map(l => l.trim()))].filter(l => l && !old.has(l));
}
