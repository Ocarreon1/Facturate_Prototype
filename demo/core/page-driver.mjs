// Controles de página para el agente explorador: ver, escribir, elegir, pulsar y abrir.
// Cada acción usa su propia conexión CDP. No ejecuta código que proponga la IA.
import { withCdp, PAGE_LIB } from "./cdp.mjs";

// Cada elemento conserva su referencia mientras no cambie el documento.
const LIB = `${PAGE_LIB}
  const F = window.__fac ||= { t: Math.random().toString(36).slice(2, 5), n: 0, ids: new WeakMap(), els: new Map() };
  const ref = (el) => { let i = F.ids.get(el); if (!i) { i = ++F.n; F.ids.set(el, i); F.els.set(i, el); } return F.t + "-" + i; };
  const clean = (v, n = 90) => String(v || "").replace(/\\s+/g, " ").trim().slice(0, n);
  const near = (el) => { for (let p = el.parentElement, i = 0; p && i < 5; p = p.parentElement, i++) { const c = p.cloneNode(true); c.querySelectorAll("select,script,style,option,button").forEach(x => x.remove()); const t = clean(c.textContent); if (t.length > 1) return t; } return ""; };
  const isField = (el) => /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && !/^(submit|button|image|reset)$/.test(el.type) || el.isContentEditable;
  const label = (el) => isField(el)
    ? clean([...(el.labels || [])].map(l => l.textContent).join(" ") || el.getAttribute("aria-label") || (el.getAttribute("aria-labelledby") || "").split(" ").map(i => i && document.getElementById(i)?.textContent || "").join(" ") || el.placeholder || near(el) || el.name || el.id)
    : clean(el.innerText || el.value || el.title || el.getAttribute("aria-label") || el.alt || [...el.querySelectorAll("img,[title]")].map(x => x.alt || x.title).join(" ") || el.id);
  const valueOf = (el) => el.type === "checkbox" || el.type === "radio" ? (el.checked ? "marcado" : "sin marcar") : el.tagName === "SELECT" ? clean(el.selectedOptions[0]?.textContent, 120) : el.isContentEditable ? clean(el.innerText, 200) : String(el.value || "").slice(0, 200);
  const shown = (el) => seen(el) || ((el.type === "checkbox" || el.type === "radio") && [...(el.labels || [])].some(seen));`;

const OBSERVE = `(() => {${LIB}
  const list = [...new Set(all(document, "input, select, textarea, [contenteditable=true], button, a, [role=button], [role=option], [role=combobox], [role=checkbox], [role=radio], [role=tab], [role=menuitem], [onclick], label"))]
    .filter(el => el.type !== "hidden" && el.type !== "file" && shown(el) && !(el.tagName === "LABEL" && (el.control || !el.onclick)));
  const items = list.slice(0, 160).map(el => ({ ref: ref(el), kind: isField(el) ? (el.tagName === "SELECT" ? "lista" : el.type === "checkbox" || el.type === "radio" ? "casilla" : el.type === "password" ? "contraseña" : "campo") : el.tagName === "A" ? "enlace" : "botón",
    label: label(el), value: isField(el) && el.type !== "password" ? valueOf(el) : "", max: el.maxLength > 0 && el.maxLength < 500 ? el.maxLength : 0, type: el.type || "",
    options: el.tagName === "SELECT" ? [...el.options].slice(0, 45).map(o => clean(o.textContent, 70)) : [], off: Boolean(el.disabled || el.readOnly || el.getAttribute("aria-disabled") === "true"), href: el.tagName === "A" && /^https?:/.test(el.href) ? el.href : "" }))
    .filter(x => x.label || x.kind !== "enlace");
  let text = document.body?.innerText || ""; for (const f of all(document, "iframe")) { try { text += "\\n" + (f.contentDocument?.body?.innerText || ""); } catch {} }
  return { token: F.t, url: location.href, title: document.title, text: text.replace(/[ \\t]+/g, " ").replace(/\\n\\s*\\n+/g, "\\n").slice(0, 5000), items, busy: document.readyState !== "complete",
    captcha: all(document, "iframe").some(f => /recaptcha|hcaptcha|turnstile|captcha/i.test(f.src) && seen(f)) };
})()`;

const find = (n) => `const el = F.els.get(${Number(n)}); if (!el || !el.isConnected) return null;`;
const INFO = (n) => `(() => {${LIB} ${find(n)}
  const d = dialogs().find(x => x.contains(el));
  return { labels: [...labels(el), norm(label(el))].filter(Boolean), hint: norm([el.id, el.name, el.title, el.value && !isField(el) ? el.value : ""].join(" ")), field: isField(el), kind: el.type || el.tagName, off: Boolean(el.disabled || el.getAttribute("aria-disabled") === "true"), dialog: d ? textOf(d).slice(0, 1500) : "", href: el.tagName === "A" ? el.href : "" };
})()`;
const POINT = (n) => `(() => {${LIB} ${find(n)}
  el.scrollIntoView({ block: "center", inline: "center" }); if (!seen(el)) return { fallback: true };
  const r = el.getClientRects()[0]; let x = r.left + r.width / 2, y = r.top + r.height / 2; const top = el.ownerDocument.elementFromPoint(x, y);
  if (!top || !(el === top || el.contains(top) || top.contains(el) && top.closest("a,button,label") === el.closest("a,button,label"))) return { fallback: true };
  for (let w = el.ownerDocument.defaultView; w !== window && w.frameElement; w = w.parent) { const f = w.frameElement.getBoundingClientRect(); x += f.left; y += f.top; }
  return { x, y };
})()`;
const CLICK = (n) => `(() => {${LIB} ${find(n)} el.click(); return true; })()`;
const FOCUS = (n) => `(() => {${LIB} ${find(n)} if (el.disabled || el.readOnly) return { off: true }; el.scrollIntoView({ block: "center" }); el.focus(); if (el.select) el.select(); else document.execCommand("selectAll"); return { tag: el.tagName, type: el.type || "" }; })()`;
const SET = (n, v) => `(() => {${LIB} ${find(n)} const w = el.ownerDocument.defaultView; Object.getOwnPropertyDescriptor(w[el.tagName === "TEXTAREA" ? "HTMLTextAreaElement" : "HTMLInputElement"].prototype, "value").set.call(el, ${JSON.stringify(v)}); for (const e of ["input", "change"]) el.dispatchEvent(new w.Event(e, { bubbles: true })); return true; })()`;
const VALUE = (n, blur) => `(() => {${LIB} ${find(n)} ${blur ? "el.blur();" : ""} return { value: valueOf(el), label: label(el) }; })()`;
const CHOOSE = (n, option) => `(() => {${LIB} ${find(n)}
  if (el.tagName !== "SELECT") return { error: "No es una lista. Púlsala y elige la opción como botón." };
  const want = norm(${JSON.stringify(option)}), opts = [...el.options], o = opts.filter(x => norm(x.textContent) === want || norm(x.value) === want), hit = o.length ? o : opts.filter(x => norm(x.textContent).includes(want));
  if (hit.length !== 1) return { error: hit.length ? "Hay varias opciones parecidas; copia el texto completo." : "No existe esa opción." };
  el.focus(); el.value = hit[0].value; hit[0].selected = true; const w = el.ownerDocument.defaultView; for (const e of ["input", "change"]) el.dispatchEvent(new w.Event(e, { bubbles: true })); el.blur();
  return { value: valueOf(el), label: label(el) };
})()`;

const wait = (ms) => new Promise(r => setTimeout(r, ms));

export class PageDriver {
  constructor(address, headers = {}, { settleMs = 1200 } = {}) { Object.assign(this, { address, headers, settleMs }); this.targets = new Map(); this.dialogs = []; }

  async _with(work) {
    return withCdp(await this.address(), this.headers, 45_000, async ({ send, onEvent }) => {
      const sessions = new Map(), attach = async (targetId) => {
        if (sessions.has(targetId)) return sessions.get(targetId);
        const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true }); sessions.set(targetId, sessionId);
        await send("Page.enable", {}, sessionId).catch(() => {}); return sessionId;
      };
      // Los avisos se cierran; las preguntas del navegador se cancelan, porque podrían ser el envío final.
      onEvent((m) => { if (m.method !== "Page.javascriptDialogOpening") return; const { type, message } = m.params, accept = type === "alert" || type === "beforeunload";
        this.dialogs.push(`${accept ? "Aviso" : "Pregunta que cancelé"}: ${String(message || "").slice(0, 300)}`); send("Page.handleJavaScriptDialog", { accept }, m.sessionId).catch(() => {}); });
      const run = async (expression, sessionId) => { const r = await send("Runtime.evaluate", { expression, returnByValue: true, userGesture: true }, sessionId); if (r.exceptionDetails) throw new Error("La página no permitió esa acción."); return r.result?.value; };
      return work({ send, attach, run });
    });
  }
  async _pages(send) { return (await send("Target.getTargets")).targetInfos.filter(t => ["page", "iframe"].includes(t.type) && /^(https?:|chrome-error:)/.test(t.url)).slice(0, 10); }
  _locate(ref) { const [token, n] = String(ref || "").split("-"), t = this.targets.get(token); if (!t || !/^\d+$/.test(n || "")) throw new Error("Ese elemento ya no existe: la página cambió."); return { ...t, n }; }

  async goto(url) {
    return this._with(async ({ send, attach }) => {
      const { targetInfos } = await send("Target.getTargets"); const t = targetInfos.filter(t => t.type === "page" && !/^(devtools|chrome-extension):/.test(t.url)).at(0);
      const id = t?.targetId || (await send("Target.createTarget", { url: "about:blank" })).targetId, s = await attach(id);
      let timer; const late = new Promise(r => { timer = setTimeout(() => r({ errorText: "net::ERR_TIMED_OUT" }), 35_000); });
      const r = await Promise.race([send("Page.navigate", { url }, s), late]).finally(() => clearTimeout(timer));
      // ERR_ABORTED es una descarga o una redirección, no una falla de conexión.
      if (r.errorText && r.errorText !== "net::ERR_ABORTED") return { error: r.errorText };
      await wait(this.settleMs); return {};
    });
  }
  /** Lo que se ve ahora. Con `shot`, incluye una captura de la pestaña principal. */
  async observe({ shot = false } = {}) {
    return this._with(async ({ send, attach, run }) => {
      let pages = [];
      for (const end = Date.now() + 12_000; ;) {
        pages = []; for (const t of await this._pages(send)) { const v = await attach(t.targetId).then(s => run(OBSERVE, s)).catch(() => null); if (v) pages.push({ ...v, targetId: t.targetId, frame: t.type === "iframe" }); }
        if (Date.now() > end || (pages.length && !pages.some(p => p.busy && !p.frame))) break; await wait(500);
      }
      this.targets = new Map(pages.map(p => [p.token, { targetId: p.targetId, frame: p.frame }])); const dialogs = this.dialogs.splice(0);
      const main = pages.filter(p => !p.frame).at(-1); let image = null;
      if (shot && main) image = (await send("Page.captureScreenshot", { format: "jpeg", quality: 55 }, await attach(main.targetId)).catch(() => null))?.data || null;
      return { pages, dialogs, image };
    });
  }
  info(ref) { const { targetId, n } = this._locate(ref); return this._with(async ({ attach, run }) => run(INFO(n), await attach(targetId))); }
  /** `forbid(info)` se consulta con el elemento tal como está en este momento; si devuelve un motivo, no se pulsa. */
  press(ref, forbid = () => "") {
    const { targetId, frame, n } = this._locate(ref);
    return this._with(async ({ send, attach, run }) => {
      const s = await attach(targetId), info = await run(INFO(n), s); if (!info) throw new Error("Ese elemento ya no existe: la página cambió.");
      const no = info.off ? "Está deshabilitado." : forbid(info); if (no) return { refused: no, label: info.labels[0] || "" };
      // En un marco de otro sitio las coordenadas no son las de la ventana.
      const p = frame ? null : await run(POINT(n), s);
      if (p && !p.fallback) for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1 }, s);
      else await run(CLICK(n), s);
      await wait(this.settleMs); return { label: info.labels[0] || info.hint };
    });
  }
  choose(ref, option) { const { targetId, n } = this._locate(ref); return this._with(async ({ attach, run }) => { const r = await run(CHOOSE(n, option), await attach(targetId)); await wait(this.settleMs / 2); return r || { error: "Ese elemento ya no existe." }; }); }
  /** Escribe y relee. Si el portal perdió teclas, lo repite tecla por tecla. */
  type(ref, value) {
    const { targetId, n } = this._locate(ref);
    return this._with(async ({ send, attach, run }) => {
      const s = await attach(targetId); await send("Page.bringToFront", {}, s).catch(() => {}); await send("Emulation.setFocusEmulationEnabled", { enabled: true }, s).catch(() => {});
      const same = (a) => String(a ?? "").toLowerCase() === value.toLowerCase();
      const f = await run(FOCUS(n), s); if (!f) return { error: "Ese elemento ya no existe." }; if (f.off) return { error: "El portal no deja escribir en ese campo." };
      if (f.type === "password") return { error: "No se escriben contraseñas." };
      if (/^(date|month|time)$/.test(f.type)) await run(SET(n, value), s);
      else {
        await send("Input.insertText", { text: value }, s);
        if (!same((await run(VALUE(n), s))?.value)) {
          await run(FOCUS(n), s); await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, s); await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, s);
          for (const c of value) { await send("Input.dispatchKeyEvent", { type: "keyDown", text: c, key: c }, s); await send("Input.dispatchKeyEvent", { type: "keyUp", key: c }, s); await wait(25); }
        }
      }
      await wait(150); await run(VALUE(n, true), s); await wait(this.settleMs / 2);
      return await run(VALUE(n), s).catch(() => null) || { error: "La página cambió al escribir." };
    });
  }
}
