// Conexión directa con el navegador (CDP) y utilidades que corren dentro de la página.
export async function withCdp(address, headers, limitMs, work) {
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

// Utilidades que corren dentro de la página: botones visibles y habilitados, y ventanas abiertas.
export const PAGE_LIB = `
  const norm = (v) => String(v || "").normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").replace(/\\s+/g, " ").trim().toLowerCase();
  const seen = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible";
  const all = (root, sel, out = []) => { for (const el of root.querySelectorAll("*")) {
    if (el.matches(sel)) out.push(el);
    if (el.shadowRoot) all(el.shadowRoot, sel, out);
    if (el.tagName === "IFRAME") { try { if (el.contentDocument) all(el.contentDocument, sel, out); } catch {} }
  } return out; };
  const labels = (el) => { if (el.tagName === "INPUT") return [norm(el.value)]; const c = el.cloneNode(true); c.querySelectorAll("mat-icon,.material-icons,i,svg").forEach(x => x.remove()); return [norm(el.innerText), norm(c.textContent)]; };
  const buttons = (root) => all(root, "button, a, input[type=submit], input[type=button], [role=button]").filter(el => seen(el) && !el.disabled && el.getAttribute("aria-disabled") !== "true");
  const dialogs = () => { const d = all(document, "[role=dialog], [role=alertdialog], dialog[open], .modal.show, .modal.in, .swal2-popup, mat-dialog-container").filter(el => seen(el) && el.innerText.trim());
    return d.filter(el => !d.some(o => o !== el && o.contains(el))); };
  const textOf = (el) => el.innerText.trim().slice(0, 6000);`;
