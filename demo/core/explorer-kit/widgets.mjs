// Factúrate · explorer-kit · WIDGET ADAPTERS
// Capacidad genérica para ELEGIR UNA OPCIÓN en widgets comunes de combobox/select,
// sin lógica por-portal. Devuelve el script Puppeteer (string) que:
//   1) abre el control, 2) espera a que aparezcan opciones, 3) elige por coincidencia de texto.
// Soporta: <select> nativo, ARIA role=option, Material mat-option, DevExtreme .dx-list-item,
// y listas genéricas (li/option) en overlays visibles. La coincidencia ignora acentos, códigos
// tipo "(G03)" y palabras vacías, y usa solapamiento de palabras (≥ 0.5).
//
// Uso (dentro de una función de Browserless): const r = await page.evaluate(selectOptionFn, selector, label)

export const SELECT_OPTION_EVAL = function (selector, t) {
  // Matcher determinista: 1) código canónico exacto primero, 2) precisión+recall (F1),
  // 3) desempate por texto más corto (más específico), 4) ambigüedad rechazada (no se elige a ciegas).
  // Devuelve true (elegido), false (no encontrado) o "ambiguous" (varias coinciden).
  const norm = (s) => String(s == null ? "" : s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const codeOf = (s) => {
    const tokens = norm(s).split(/[^a-z0-9]+/).filter(Boolean);
    if (!tokens.length) return null;
    const f = tokens[0];
    if (/^\d{2,4}$/.test(f)) return f;          // 626, 28, 01030
    if (/^[a-z]{1,2}\d{2,3}$/.test(f)) return f; // G03, D060, TC123
    return null;
  };
  const STOP = new Set(["clave", "persona", "personas", "fisica", "fisicas", "moral", "morales", "del", "los", "las"]);
  const words = (s) => {
    const set = new Set();
    for (const w of norm(s).split(/[^a-z0-9]+/)) {
      if (!w) continue;
      if (w === "no" || w === "si") { set.add(w); continue; } // negación es significativa
      if (w.length <= 2 || STOP.has(w)) continue;
      set.add(w);
    }
    return set;
  };
  const qCode = codeOf(t), qWords = words(t), qExact = norm(t);
  const score = (text) => {
    const n = norm(text);
    let code = 0;
    if (qCode) { const oc = codeOf(text); if (oc === qCode) code = 3; else if (oc) code = -3; }
    const oWords = words(text);
    let shared = 0; for (const w of qWords) if (oWords.has(w)) shared++;
    const precision = oWords.size ? shared / oWords.size : 0;
    const recall = qWords.size ? shared / qWords.size : 0;
    const f1 = (precision + recall) > 0 ? (2 * precision * recall) / (precision + recall) : 0;
    const exact = (qExact && n === qExact) ? 1.5 : 0;
    return { total: code + f1 + exact, len: n.length };
  };
  const pick = (opts, getText) => {
    let best = null, bestTotal = -Infinity, tie = false;
    for (const o of opts) {
      const s = score(getText(o));
      if (s.total < 0) continue; // el query pide un código y éste difiere
      if (s.total > bestTotal + 1e-9) { bestTotal = s.total; best = o; tie = false; }
      else if (s.total >= bestTotal - 1e-9) { tie = true; }
    }
    if (!best) return false;
    if (tie) return "ambiguous";
    if (bestTotal < 0.55) return false;
    return best;
  };

  const el = document.querySelector(selector);
  if (el && el.tagName === "SELECT") {
    const r = pick([...el.options], (o) => o.textContent || o.innerText || "");
    if (r === false) return false;
    if (r === "ambiguous") return "ambiguous";
    el.value = r.value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }

  const SEL = "[role=option],mat-option,li,option,.dx-list-item,.dx-list-item-content,.dx-item-content";
  const visible = (e) => e && (e.offsetParent !== null || e.getClientRects().length > 0);
  const opts = [...document.querySelectorAll(SEL)].filter((e) => visible(e) && (e.innerText || "").trim());
  const r = pick(opts, (o) => o.innerText || o.textContent || "");
  if (r === false) return false;
  if (r === "ambiguous") return "ambiguous";
  r.click();
  return true;
};

/**
 * Script Puppeteer autocontenido para selectOption (para incrustar en /function).
 * Hace click para abrir, espera, y reintenta la evaluación (cubre overlays que animan).
 */
export function selectOptionScript() {
  return `const pickOption = async (selector, label) => {
    const pickFn = ${SELECT_OPTION_EVAL.toString()};
    let sawAmbiguous = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const el = await page.$(selector);
      if (el) { await el.click().catch(() => {}); }
      await new Promise(r => setTimeout(r, attempt === 0 ? 1100 : 1500));
      const ok = await page.evaluate(pickFn, selector, label).catch(() => false);
      if (ok === true) { await new Promise(r => setTimeout(r, 800)); return true; }
      if (ok === "ambiguous") sawAmbiguous = true;
    }
    return sawAmbiguous ? "ambiguous" : false;
  };`;
}

export const CLICKABLE_SELECTOR = "a,button,input[type=submit],input[type=button],[role=button],[role=tab],[role=menuitem],[role=link],[class*=clickable],[class*=btn],[onclick],ion-button,ion-segment-button,ion-fab-button,ion-item[button],ion-chip,mat-button,[mat-button],[mat-raised-button],[mat-flat-button],[mat-stroked-button]";

/** Snapshot genérico (Light + Shadow DOM abiertos, Ionic, [class*=btn], img[alt], aria-label). */
export const SNAP_PAGE_EVAL = function () {
  const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const roots = [];
  const collectRoots = (r) => {
    if (!r || typeof r.querySelectorAll !== "function") return;
    roots.push(r);
    for (const e of r.querySelectorAll("*")) if (e && e.shadowRoot) collectRoots(e.shadowRoot);
  };
  collectRoots(document);
  const qAll = (sel) => {
    const out = [], seen = new Set();
    for (const r of roots) {
      let list; try { list = r.querySelectorAll(sel); } catch { continue; }
      for (const e of list) if (!seen.has(e)) { seen.add(e); out.push(e); }
    }
    return out;
  };
  const isVisible = (e) => {
    if (!e) return false;
    try {
      const cs = typeof getComputedStyle === "function" ? getComputedStyle(e) : null;
      if (cs && (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) === 0)) return false;
    } catch {}
    if (e.offsetParent != null) return true;
    try {
      const rects = typeof e.getClientRects === "function" ? e.getClientRects() : [];
      for (const r of rects) if (r.width > 0 && r.height > 0) return true;
    } catch {}
    return false;
  };
  const attr = (e, k) => (e && typeof e.getAttribute === "function" ? e.getAttribute(k) || "" : "");
  const labelOf = (e) => {
    if (!e) return "";
    const direct = clean(e.innerText || e.value || "");
    if (direct) return direct;
    const aria = clean(attr(e, "aria-label") || attr(e, "title") || e.title || attr(e, "alt") || e.alt || "");
    if (aria) return aria;
    if (typeof e.querySelector === "function") {
      const img = e.querySelector("img[alt]");
      if (img) { const alt = clean(attr(img, "alt") || img.alt || ""); if (alt) return alt; }
      const lab = e.querySelector("[aria-label],[title]");
      if (lab) { const al = clean(attr(lab, "aria-label") || attr(lab, "title") || ""); if (al) return al; }
    }
    if (e.shadowRoot) {
      const st = clean(e.shadowRoot.textContent || "");
      if (st) return st;
      if (typeof e.shadowRoot.querySelector === "function") {
        const simg = e.shadowRoot.querySelector("img[alt]");
        if (simg) { const alt = clean(attr(simg, "alt") || simg.alt || ""); if (alt) return alt; }
        const slab = e.shadowRoot.querySelector("[aria-label],[title]");
        if (slab) { const al = clean(attr(slab, "aria-label") || attr(slab, "title") || ""); if (al) return al; }
      }
    }
    return clean(e.textContent || "");
  };
  let text = clean(document.body ? document.body.innerText : "");
  if (text.length < 300 && roots.length > 1) {
    const extra = roots.slice(1).map((r) => clean(r.textContent || "")).filter(Boolean).join(" ");
    if (extra) text = clean(text + " " + extra);
  }
  text = text.slice(0, 4000);
  const allA = qAll("a[href]").filter((a) => a.href && /^https?:/.test(a.href));
  const visA = allA.filter(isVisible);
  const seenHref = new Set(), links = [];
  for (const a of (visA.length ? visA : allA)) {
    const t = labelOf(a).slice(0, 60), key = a.href + "|" + t.toLowerCase();
    if (seenHref.has(key)) continue;
    seenHref.add(key);
    links.push({ i: links.length, text: t, href: a.href });
    if (links.length >= 25) break;
  }
  const BTN_SEL = "button,input[type=submit],input[type=button],a[role=button],ion-button,ion-segment-button,ion-fab-button,mat-button,[mat-button],[mat-raised-button],[mat-flat-button],[mat-stroked-button]";
  const seenBtn = new Set(), buttons = [];
  for (const e of qAll(BTN_SEL)) {
    if (!isVisible(e)) continue;
    const t = labelOf(e).slice(0, 50), k = t.toLowerCase();
    if (!t || seenBtn.has(k)) continue;
    seenBtn.add(k);
    buttons.push({ i: buttons.length, text: t });
    if (buttons.length >= 25) break;
  }
  const CLICK_SEL = "[class*=clickable],[class*=btn],[onclick],[role=button],[role=tab],[role=menuitem],ion-item[button],ion-chip";
  const seenClick = new Set(), clickables = [];
  for (const e of qAll(CLICK_SEL)) {
    if (!isVisible(e)) continue;
    const tag = String(e.tagName || "").toUpperCase();
    if (!["A", "BUTTON", "INPUT", "ION-BUTTON", "ION-SEGMENT-BUTTON", "ION-FAB-BUTTON", "ION-ITEM", "ION-CHIP"].includes(tag) && typeof e.querySelector === "function" && e.querySelector("button,a[href],ion-button,ion-segment-button,input[type=submit],input[type=button]")) continue;
    const t = labelOf(e).slice(0, 60), k = t.toLowerCase();
    if (!t || t.length >= 80 || seenClick.has(k)) continue;
    seenClick.add(k);
    clickables.push({ text: t });
    if (clickables.length >= 25) break;
  }
  const frames = qAll("iframe").map((f) => f.src).filter(Boolean).slice(0, 10);
  const inputEls = qAll("input:not([type=hidden]),select,textarea").filter(isVisible);
  const fieldHints = inputEls.slice(0, 12).map((e) => {
    let containerId = "", p = e.parentElement;
    for (let i = 0; i < 4 && p; i++) { if (p.id) { containerId = p.id; break; } p = p.parentElement; }
    const cls = (typeof e.className === "string" ? e.className : "").split(/\s+/).filter(Boolean).slice(0, 2).join(".");
    const tag = String(e.tagName || "input").toLowerCase();
    const safeId = (id) => (/^[A-Za-z_][A-Za-z0-9_-]*$/.test(id) ? ("#" + id) : ('[id="' + String(id).replace(/"/g, '\\"') + '"]'));
    const safeName = (nm) => (tag + '[name="' + String(nm).replace(/"/g, '\\"') + '"]');
    return { tag, id: e.id || "", name: e.name || "", cls, type: e.type || "", ph: e.placeholder || "", aria: attr(e, "aria-label"), containerId, hint: containerId ? (safeId(containerId) + " " + tag) : (e.id ? safeId(e.id) : (e.name ? safeName(e.name) : (cls ? (tag + "." + cls) : ""))) };
  });
  return { url: typeof location !== "undefined" ? location.href : "", text, links, buttons, clickables, frames, inputs: inputEls.length, fieldHints };
};

/** Clic genérico por texto (Light + Shadow DOM, Ionic, [class*=btn], img[alt], aria-label). */
export const CLICK_TEXT_EVAL = function (targetText) {
  const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  const want = norm(targetText);
  if (!want) return false;
  const roots = [];
  const collectRoots = (r) => {
    if (!r || typeof r.querySelectorAll !== "function") return;
    roots.push(r);
    for (const e of r.querySelectorAll("*")) if (e && e.shadowRoot) collectRoots(e.shadowRoot);
  };
  collectRoots(document);
  const SEL = "a,button,input[type=submit],input[type=button],[role=button],[role=tab],[role=menuitem],[role=link],[class*=clickable],[class*=btn],[onclick],ion-button,ion-segment-button,ion-fab-button,ion-item[button],ion-chip,mat-button,[mat-button],[mat-raised-button],[mat-flat-button],[mat-stroked-button]";
  const seen = new Set(), all = [];
  for (const r of roots) {
    let list; try { list = r.querySelectorAll(SEL); } catch { continue; }
    for (const e of list) if (!seen.has(e)) { seen.add(e); all.push(e); }
  }
  const isVisible = (e) => {
    if (!e) return false;
    try {
      const cs = typeof getComputedStyle === "function" ? getComputedStyle(e) : null;
      if (cs && (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) === 0)) return false;
    } catch {}
    if (e.offsetParent != null) return true;
    try {
      const rects = typeof e.getClientRects === "function" ? e.getClientRects() : [];
      for (const r of rects) if (r.width > 0 && r.height > 0) return true;
    } catch {}
    return false;
  };
  const attr = (e, k) => (e && typeof e.getAttribute === "function" ? e.getAttribute(k) || "" : "");
  const candidatesOf = (e) => {
    const out = [], add = (v) => { const n = norm(v); if (n) out.push(n); };
    add(e.innerText); add(e.value);
    add(attr(e, "aria-label")); add(attr(e, "title") || e.title); add(attr(e, "alt") || e.alt);
    if (typeof e.querySelectorAll === "function") {
      for (const img of e.querySelectorAll("img[alt]")) add(attr(img, "alt") || img.alt);
      for (const lab of e.querySelectorAll("[aria-label]")) add(attr(lab, "aria-label"));
    }
    if (e.shadowRoot) {
      add(e.shadowRoot.textContent);
      if (typeof e.shadowRoot.querySelectorAll === "function") {
        for (const img of e.shadowRoot.querySelectorAll("img[alt]")) add(attr(img, "alt") || img.alt);
        for (const lab of e.shadowRoot.querySelectorAll("[aria-label]")) add(attr(lab, "aria-label"));
      }
    }
    add(e.textContent);
    return out;
  };
  const isNative = (e) => ["A", "BUTTON", "INPUT", "ION-BUTTON", "ION-SEGMENT-BUTTON", "ION-FAB-BUTTON"].includes(String(e.tagName || "").toUpperCase());
  const matches = [];
  for (const e of all) {
    if (!isVisible(e)) continue;
    let bestLen = Infinity, exact = false;
    for (const c of candidatesOf(e)) {
      if (c === want) { exact = true; bestLen = Math.min(bestLen, c.length); }
      else if (c.includes(want)) { bestLen = Math.min(bestLen, c.length); }
    }
    if (bestLen < Infinity) matches.push({ e, exact, bestLen, native: isNative(e) });
  }
  if (!matches.length) return false;
  matches.sort((a, b) => (a.exact !== b.exact ? (a.exact ? -1 : 1) : a.bestLen !== b.bestLen ? a.bestLen - b.bestLen : (a.native !== b.native ? (a.native ? -1 : 1) : 0)));
  const best = matches[0].e;
  const inner = best.shadowRoot && typeof best.shadowRoot.querySelector === "function" ? best.shadowRoot.querySelector("button,a,input[type=submit],input[type=button]") : null;
  const e = inner || best;
  e.click(); return true;
};

/** Expresión CDP (string) que devuelve el snapshot serializado en JSON. */
export function buildSnapExpr() {
  return `JSON.stringify((${SNAP_PAGE_EVAL.toString()})())`;
}

/** Expresión CDP (string) que ejecuta clickText sobre el texto dado. */
export function buildClickTextExpr(text) {
  return `(${CLICK_TEXT_EVAL.toString()})(${JSON.stringify(String(text || ""))})`;
}

