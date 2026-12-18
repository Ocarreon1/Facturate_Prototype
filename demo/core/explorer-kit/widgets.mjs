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
  // Normaliza texto de opción/label: sin acentos, sin códigos, sin palabras vacías.
  const norm = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/\b(clave|personas|fisica|moral(es)?|de la|del|de|el|la|los|las)\b/g, " ")
    .replace(/\d{2,3}\s*[·.\-–]\s*/g, " ")
    .replace(/\([a-z0-9]{2,4}\)/g, " ") // códigos tipo (G03)
    .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  const want = norm(t);
  const wt = new Set(want.split(" ").filter((w) => w.length > 2));
  const scoreOf = (text) => { const words = new Set(norm(text).split(" ").filter((w) => w.length > 2)); let shared = 0; for (const w of wt) if (words.has(w)) shared++; return wt.size ? shared / wt.size : 0; };
  const el = document.querySelector(selector);

  // (A) <select> NATIVO: sus <option> NO son "visibles" (no tienen layout), así que no se pueden
  // clickear como un overlay. Se elige por texto normalizado y se fija value + change.
  if (el && el.tagName === "SELECT") {
    const opts = [...el.options];
    let best = null, bs = 0;
    for (const o of opts) { const s = scoreOf(o.textContent || o.innerText || ""); if (s > bs) { bs = s; best = o; } }
    if (best && bs >= 0.5) {
      el.value = best.value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }
    return false;
  }

  // (B) Combo/overlay custom (mat-option, rol=option, .dx-list-item, li, option…): click.
  const SEL = "[role=option],mat-option,li,option,.dx-list-item,.dx-list-item-content,.dx-item-content";
  const visible = (e) => e && (e.offsetParent !== null || e.getClientRects().length > 0);
  const opts = [...document.querySelectorAll(SEL)].filter((e) => visible(e) && (e.innerText || "").trim());
  let best = null, bs = 0;
  for (const o of opts) { const s = scoreOf(o.innerText || o.textContent || ""); if (s > bs) { bs = s; best = o; } }
  if (!best || bs < 0.5) return false;
  best.click();
  return true;
};

/**
 * Script Puppeteer autocontenido para selectOption (para incrustar en /function).
 * Hace click para abrir, espera, y reintenta la evaluación (cubre overlays que animan).
 */
export function selectOptionScript() {
  return `const pickOption = async (selector, label) => {
    const pickFn = ${SELECT_OPTION_EVAL.toString()};
    for (let attempt = 0; attempt < 3; attempt++) {
      const el = await page.$(selector);
      if (el) { await el.click().catch(() => {}); }
      await new Promise(r => setTimeout(r, attempt === 0 ? 1100 : 1500));
      const ok = await page.evaluate(pickFn, selector, label).catch(() => false);
      if (ok) { await new Promise(r => setTimeout(r, 800)); return true; }
    }
    return false;
  };`;
}
