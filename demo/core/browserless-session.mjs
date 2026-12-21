// Factúrate · SESIÓN de navegador real (Browserless, CDP sobre WebSocket, sin dependencias).
// Una SESIÓN viva por trabajo: se crea una vez, se conduce por "fases" (run / resume / liveURL /
// stop). Es la pieza que permite que un CAPTCHA sea un paso HUMANO: la MISMA pestaña que muestra
// el CAPTCHA se entrega en vivo a la persona y, cuando ella dice "ya lo resolví", seguimos en ESA
// pestaña (nada de sesiones nuevas → con CAPTCHAs de imagen rotatoria ya no falla).

const ORIGIN = "https://production-sfo.browserless.io";
// Máximo de sesión que acepta el plan (browserless: 1..120000 ms). Se puede subir por env si el plan es mayor.
const PLAN_MAX_SESSION_MS = 120_000;

export class BrowserlessSession {
  /**
   * @param {{ token: string, baseUrl?: string, timeoutMs?: number }} opts
   *   timeoutMs = cuánto puede vivir la sesión. Topado al máximo del plan (120 s por defecto;
   *   Browserless rechaza >120000 con un 400). Si tu plan permite más, pásalo en `timeoutMs`.
   */
  constructor({ token, baseUrl = ORIGIN, timeoutMs = PLAN_MAX_SESSION_MS }) {
    if (!token) throw new Error("BROWSERLESS_TOKEN ausente");
    this.token = token; this.baseUrl = baseUrl;
    // Nunca pedir más de lo que el plan permite (y al menos 1 ms).
    this.timeoutMs = Math.max(1, Math.min(Number(timeoutMs) || PLAN_MAX_SESSION_MS, PLAN_MAX_SESSION_MS));
    this.id = null; this.connectPath = null; this.stopPath = null; this.targetId = null;
    this.ws = null; this._seq = 0; this._pending = new Map(); this._closed = false;
    this._startedAt = 0;
  }

  get connected() { return Boolean(this.ws) && !this._closed; }

  /** Arranca un navegador en el proveedor. Paths relativos (sin token) se guardan para reconectar. */
  async start() {
    if (this.id) return this.id;
    // Si el plan rechaza por timeout (400 con "timeout ... between 1 and N"), reintentamos al N.
    let want = this.timeoutMs; let lastErr = "";
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = await fetch(`${this.baseUrl}/session?timeout=${want}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.token.trim()}`, "content-type": "application/json" },
        body: JSON.stringify({ ttl: want }),
        signal: AbortSignal.timeout(30_000),
      });
      if (r.ok) {
        const j = await r.json();
        if (!j || !j.connect) throw new Error(`Browserless /session no devolvió connect: ${JSON.stringify(j).slice(0, 200)}`);
        this.timeoutMs = want; // el máximo que SÍ aceptó el plan
        this.id = j.id || null;
        this._startedAt = Date.now();
        const connectUrl = new URL(j.connect);
        // Guardamos solo el path (sin token) — el token se añade al conectar.
        this.connectPath = connectUrl.pathname + (connectUrl.search || "");
        this.stopPath = j.stop ? new URL(j.stop).pathname : null;
        return this.id;
      }
      lastErr = (await r.text().catch(() => "")).slice(0, 200);
      // ¿rechazo por timeout? -> baja al máximo indicado (p.ej. "between 1 and 120,000") y reintenta.
      const m = lastErr.match(/between\s+1\s+and\s+([\d,]+)/i);
      const max = m ? Number(m[1].replace(/,/g, "")) : 0;
      if (r.status === 400 && max && max < want) { want = Math.max(1, Math.min(max, want)); continue; }
      break;
    }
    throw new Error(`Browserless /session: ${lastErr}`);
  }

  /** Lo que queda de vida de la sesión (ms). */
  remainingMs() { return this._startedAt ? Math.max(0, this.timeoutMs - (Date.now() - this._startedAt)) : this.timeoutMs; }

  /**
   * Abre el WebSocket CDP de la sesión (igual que lib/server/browserless-profiles.ts de Diego).
   * Se intenta en este orden:
   *  1) La clase `ws` (npm) si está instalada (permite cabecera Authorization).
   *  2) `WebSocket` nativo de Node 22+ con el token en la query (?token=).
   *  3) Upgrade vía `fetch(Upgrade: websocket)` si el runtime lo expone (response.webSocket).
   * Si ninguno funciona se reporta un error claro para que el llamador use el fallback.
   */
  async connect() {
    if (this.connected) return;
    const token = this.token.trim();
    const wsBase = `${this.baseUrl.replace(/^https:/, "wss:")}`;
    const wsUrl = `${wsBase}${this.connectPath}${this.connectPath.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`;
    let socket = null;

    // 1) `ws` npm (dynamic import, opcional).
    try {
      const { default: WS } = await import("ws");
      socket = new WS(wsUrl, { headers: { Authorization: `Bearer ${token}` } });
      await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); socket.once("unexpected-response", (_req, res) => reject(new Error(`ws unexpected response ${res.statusCode}`))); });
      socket.addEventListener = socket.addEventListener?.bind(socket);
    } catch { socket = null; }

    // 2) WebSocket nativo de Node (token en query).
    if (!socket && typeof globalThis.WebSocket === "function") {
      try {
        socket = new WebSocket(wsUrl);
        await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
      } catch { socket = null; }
    }

    // 3) Upgrade vía fetch (response.webSocket), como en browserless-profiles.ts.
    if (!socket) {
      try {
        const response = await fetch(wsUrl.replace(/^wss:/, "https:").split("?")[0], { headers: { Upgrade: "websocket", Authorization: `Bearer ${token}` }, redirect: "manual" });
        const s = response.webSocket || (typeof response.webSocket === "function" ? response.webSocket() : null);
        if (s) { try { s.accept?.(); } catch {} socket = s; }
      } catch { socket = null; }
    }
    if (!socket) throw new Error("Browserless no aceptó la conexión WebSocket (¿token/plan/timeout?).");

    this.ws = socket; this._closed = false; this._pending = new Map();
    const onMessage = (raw) => {
      let v; try { v = JSON.parse(typeof raw === "string" ? raw : (raw?.data !== undefined ? (Buffer.isBuffer(raw.data) ? raw.data.toString("utf8") : String(raw.data)) : String(raw))); } catch { return; }
      const p = this._pending.get(v.id); if (!p) return;
      this._pending.delete(v.id); clearTimeout(p.timer);
      if (v.error) p.reject(new Error(v.error.message || "CDP command rejected")); else p.resolve(v.result);
    };
    const abort = () => { this._closed = true; this.ws = null; for (const p of this._pending.values()) { clearTimeout(p.timer); p.reject(new Error("CDP session closed")); } this._pending.clear(); };
    // `ws` usa on("message"), WebSocket nativo usa addEventListener("message").
    if (typeof socket.on === "function" && typeof socket.off === "function" && !socket.addEventListener) {
      socket.on("message", onMessage); socket.on("close", abort); socket.on("error", abort);
    } else {
      socket.addEventListener("message", onMessage); socket.addEventListener("close", abort); socket.addEventListener("error", abort);
    }
    this._onMessage = onMessage;
  }

  send(method, params = {}, sessionId) {
    if (!this.ws) throw new Error("sesión no conectada");
    return new Promise((resolve, reject) => {
      const id = ++this._seq, timer = setTimeout(() => { this._pending.delete(id); reject(new Error("CDP command timed out")); }, 30_000);
      this._pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  /** Adjunta la pestaña (la primera "page" o una nueva) y devuelve su sessionId CDP. */
  async attach() {
    if (!this.ws) await this.connect();
    const targets = await this.send("Target.getTargets");
    const target = targets.targetInfos.find(t => (this.targetId ? t.targetId === this.targetId : t.type === "page"))
      || targets.targetInfos.find(t => t.type === "page");
    let tid = target?.targetId;
    if (!tid) tid = (await this.send("Target.createTarget", { url: "about:blank" })).targetId;
    this.targetId = tid;
    const att = await this.send("Target.attachToTarget", { targetId: tid, flatten: true });
    this.sessionId = att.sessionId;
    await this.send("Page.enable", {}, this.sessionId).catch(() => {});
    await this.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, this.sessionId).catch(() => {});
    return this.sessionId;
  }

  /** Enlace en vivo para que UNA persona resuelva el CAPTCHA en la MISMA pestaña. */
  async liveURL() {
    if (!this.sessionId) await this.attach();
    // El enlace en vivo dura lo que quede de la sesión (el plan tope es 120 s). Al menos 1 ms.
    const ttl = Math.max(1, Math.min(this.remainingMs() || this.timeoutMs, PLAN_MAX_SESSION_MS));
    // Browserless.liveURL necesita el targetId de la pestaña cuando se pide en la sesión del navegador.
    const live = await this.send("Browserless.liveURL", { timeout: ttl, ...(this.targetId ? { targetId: this.targetId } : {}) });
    if (!live || !live.liveURL) throw new Error("Browserless no devolvió un enlace en vivo: " + JSON.stringify(live || {}).slice(0, 200));
    const u = new URL(live.liveURL);
    if (u.protocol !== "https:" || !/^(?:[a-z0-9-]+\.)*browserless\.io$/i.test(u.hostname) || u.searchParams.has("token")) throw new Error("Browserless devolvió un enlace en vivo inválido.");
    return { liveUrl: u.href, expiresAt: new Date(Date.now() + ttl).toISOString() };
  }

  /**
   * Ejecuta un script de "fase" en la pestaña viva. `script` es un texto ESM (default export
   * async ({page}) => ...) igual que en /function, pero sobre ESTA pestaña (no una nueva).
   * En Browserless CDP remoto no hay `page`: se usa `Runtime.evaluate`/`Page.navigate` aquí.
   */
  async evaluate(expression, { awaitPromise = true, returnByValue = true } = {}) {
    if (!this.sessionId) await this.attach();
    const res = await this.send("Runtime.evaluate", { expression, awaitPromise, returnByValue, userGesture: true }, this.sessionId);
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text || "evaluation failed");
    return res.result?.value;
  }

  /**
   * Llena un campo con TECLAS REALES (CDP Input.insertText). Enfoca el elemento, selecciona su
   * texto y luego inserta el texto como si lo tecleara una persona: los frameworks modernos
   * (DevExtreme/React/Vue) ignoran `e.value=` + eventos sintéticos, pero SÍ honran este input
   * real. SOLO para <input type=date/time> (y pickers HTML5) se cae al fallback `e.value=`+eventos,
   * porque esos campos no aceptan texto libre. Devuelve el valor leído de vuelta (null si no existe).
   */
  async typeValue(selector, value) {
    if (!this.sessionId) await this.attach();
    const tag = await this.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)}); if(!e) return null; try{ e.focus(); if(typeof e.select==="function") e.select(); else { const r=document.createRange(); r.selectNodeContents(e); const s=getSelection(); s.removeAllRanges(); s.addRange(r); } }catch{} return e.tagName+":"+(e.type||"");})()`).catch(() => null);
    if (!tag) return null;
    const m = /:(.*)$/.exec(String(tag));
    const type = (m ? m[1] : "").toLowerCase();
    const isPicker = ["date", "time", "datetime-local", "month", "week"].includes(type);
    if (isPicker) {
      // Fallback SOLO para pickers: no aceptan texto libre; se fija value + eventos sintéticos.
      return this.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)}); if(!e) return null; e.focus(); e.value=${JSON.stringify(String(value))}; e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true})); return e.value;})()`).catch(() => null);
    }
    // Texto real vía CDP: reemplaza el texto seleccionado (input de confianza que todo framework honra).
    await this.send("Input.insertText", { text: String(value) }, this.sessionId);
    return this.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)}); return e ? e.value : null;})()`).catch(() => null);
  }

  /**
   * Captura la página actual como PNG (base64) con un viewport acotado para no inflar el
   * costo de tokens de visión (1280×800 @1x queda debajo del ~1.15 MP que Anthropic usa de
   * tope de reescalado, así el costo por imagen es predecible). Devuelve { base64, mime }.
   * NUNCA loguear la imagen.
   */
  async screenshot({ width = 1280, height = 800 } = {}) {
    if (!this.sessionId) await this.attach();
    await this.send("Page.enable", {}, this.sessionId).catch(() => {});
    await this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, this.sessionId).catch(() => {});
    const shot = await this.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false, fromSurface: true }, this.sessionId);
    if (!shot || !shot.data) throw new Error("Page.captureScreenshot no devolvió datos");
    return { base64: shot.data, mime: "image/png" };
  }

  async navigate(url) {
    if (!this.sessionId) await this.attach();
    await this.send("Page.enable", {}, this.sessionId).catch(() => {});
    this._lastUrl = url;
    await this.send("Page.navigate", { url }, this.sessionId);
    // espera domcontentloaded (y un respiro para hidratación de SPAs)
    for (let i = 0; i < 80; i++) {
      const state = await this.evaluate("document.readyState").catch(() => "loading");
      if (state === "complete" && await this.evaluate("location.href").catch(() => "")) { this._lastUrl = await this.evaluate("location.href"); await sleep(1200); return; }
      await sleep(150);
    }
  }

  async detectGateCleared(gateType = "captcha") {
    try {
      const text = await this.evaluate("document.body.innerText").catch(() => "");
      const t = String(text || "").toLowerCase();
      if (gateType === "bot_check") return !/verifying you are human|just a moment|checking your browser/.test(t) && t.trim().length > 0;
      if (gateType === "captcha") return !/captcha|recaptcha|hcaptcha|not a robot|no soy un robot|turnstile|escriba el c[oó]digo/.test(t) && t.trim().length > 0;
      return false;
    } catch { return false; }
  }

  async close() {
    try { if (this.stopPath) await fetch(`${this.baseUrl}${this.stopPath}`, { method: "DELETE", headers: { Authorization: `Bearer ${this.token.trim()}` } }); }
    catch { /* el proveedor cierra solo por timeout */ }
    try { this.ws?.close?.(); } catch {}
    this.ws = null; this._closed = true;
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
