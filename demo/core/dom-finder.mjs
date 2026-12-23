// Factúrate · LOCALIZADOR RESILIENTE de elementos para SPAs modernas.
// El ejecutor deja de asumir un DOM plano y síncrono:
//   1) atraviesa Shadow DOM ABIERTOS (Ionic sc-ion-*, etc.),
//   2) espera a que el elemento se renderice (polling en Node),
//   3) cae a coincidencia por label/name/placeholder/aria/formControlName cuando el selector
//      ya no existe (p. ej. #mat-input-0 auto-generado de Angular Material).
// Nota: Shadow DOM CERRADOS e iframes cross-origin requieren el fallback CDP
// (DOM.getFlattenedDocument + Page.getFrameTree), que no se usa aquí por simplicidad.

/**
 * Función JS que corre DENTRO de la página: encuentra un elemento (atravesando shadow DOM
 * abiertos) y ejecuta una acción sobre él. Devuelve un objeto plano serializable (nunca un nodo).
 *   action: "focus" | "click" | "set" | "read"
 */
export const DEEP_ACT = function (selector, label, action, value) {
  const norm = (s) => String(s == null ? "" : s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const roots = [];
  (function collect(r) {
    if (!r || typeof r.querySelectorAll !== "function") return;
    roots.push(r);
    let all; try { all = r.querySelectorAll("*"); } catch { return; }
    for (const e of all) if (e && e.shadowRoot) collect(e.shadowRoot);
  })(document);
  const qAll = (sel) => {
    const out = [], seen = new Set();
    for (const r of roots) {
      let list; try { list = r.querySelectorAll(sel); } catch { continue; }
      for (const e of list) if (!seen.has(e)) { seen.add(e); out.push(e); }
    }
    return out;
  };
  const desc = (e) => ({
    found: true,
    tag: String(e.tagName || "").toLowerCase(),
    type: String(e.type || ""),
    id: e.id || "",
    name: e.name || "",
    value: (e.value != null ? String(e.value) : ""),
    ph: e.placeholder || "",
    aria: (typeof e.getAttribute === "function" ? (e.getAttribute("aria-label") || "") : ""),
  });

  let el = null;
  // 1) selector CSS (atravesando shadow DOM abiertos)
  if (selector && String(selector).trim()) {
    for (const e of qAll(String(selector).trim())) { el = e; break; }
  }
  // 2) fallback por label/name/placeholder/aria/formControlName (selectores inestables)
  if (!el && label && String(label).trim()) {
    const want = norm(String(label).trim());
    for (const f of qAll("input:not([type=hidden]),select,textarea")) {
      const hints = [f.name, f.placeholder, f.id];
      if (typeof f.getAttribute === "function") hints.push(f.getAttribute("aria-label"), f.getAttribute("formcontrolname"), f.getAttribute("formControlName"));
      if (f.labels) for (const l of f.labels) hints.push(l.textContent);
      let p = f.parentElement;
      for (let d = 0; d < 3 && p; d++) {
        if (typeof p.querySelector === "function") { const lab = p.querySelector("label,mat-label,[class*=label]"); if (lab) hints.push(lab.textContent); }
        p = p.parentElement;
      }
      if (hints.some((h) => h && norm(h).includes(want))) { el = f; break; }
    }
  }
  if (!el) return { found: false };

  const out = desc(el);
  if (action === "focus") {
    try { el.focus(); if (typeof el.select === "function") el.select(); else { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } } catch {}
  } else if (action === "click") {
    try { el.click(); } catch { try { el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); } catch {} }
    out.clicked = true;
  } else if (action === "set") {
    try { el.focus(); el.value = value; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); } catch {}
    out.value = (el.value != null ? String(el.value) : "");
  }
  return out;
};

/** Expresión CDP (string) para Runtime.evaluate que ejecuta DEEP_ACT. */
export const buildDeepActExpr = (selector, label, action, value) =>
  `(${DEEP_ACT.toString()})(${JSON.stringify(selector || "")}, ${JSON.stringify(label || "")}, ${JSON.stringify(action || "read")}${value !== undefined ? ", " + JSON.stringify(value) : ""})`;

/**
 * Espera (polling en Node) hasta que la expresión sea satisfactoria, o se agote el tiempo.
 * `isReady` decide cuándo parar; por defecto, cualquier valor truthy.
 */
export async function waitFor(session, expr, { timeoutMs = 6000, intervalMs = 150, isReady = (r) => Boolean(r) } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try { last = await session.evaluate(expr); } catch { last = null; }
    if (isReady(last)) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return last;
}
