/**
 * Ejecutor de recetas de Factúrate (motor v2). JavaScript simple y AUTOCONTENIDO a propósito: la misma
 * función corre en Node con puppeteer-core (scripts/run-ticket.mjs) y dentro de Browserless /function
 * (engine/transport/function.ts la convierte en texto). No usa nada de fuera de su propio cuerpo.
 *
 * Garantías:
 *  - Solo actúa en `recipe.allowedHosts`; fuera de ellos se detiene antes de escribir.
 *  - Los valores llegan como datos (`values`), nunca se interpolan en código.
 *  - Espera condiciones de la página (selector visible o texto), no milisegundos fijos.
 *  - Relee cada campo escrito; si no conserva el valor, se detiene ANTES del clic final.
 *  - En modo "rehearse" nunca da el clic final. En modo "submit" lo da UNA vez y después solo observa.
 *  - Cualquier error después del clic final es "uncertain": quien llama no debe reintentar.
 *
 * @param {{ page: any, cdp?: any, recipe: any, values: Record<string,string>, mode: "rehearse"|"submit", resumeAtFinal?: boolean,
 *           hooks?: { readCaptcha?: (png: string, info: {length?: number}) => Promise<string|null>,
 *                     notifyHuman?: (info: {liveURL: string, reason: string, timeoutMs: number}) => Promise<void>,
 *                     onStep?: (entry: object) => void } }} input
 */
export async function runRecipe(input) {
  const { page, cdp, recipe, values, mode } = input;
  const hooks = input.hooks || {};
  const log = [];
  const readBack = {};
  let finalAttempted = false;

  const now = () => new Date().toISOString();
  const note = (step, status, detail) => { const entry = { at: now(), step, status, detail }; log.push(entry); if (hooks.onStep) { try { hooks.onStep(entry); } catch { /* el registro nunca detiene el flujo */ } } };
  const norm = (s) => String(s == null ? "" : s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  const loose = (s) => norm(s).replace(/[^a-z0-9ñ&]+/g, " ").trim();
  const ref = (text) => (typeof text === "string" && text.startsWith("$")) ? (values[text.slice(1)] ?? "") : text;
  const matches = (text, pattern) => {
    if (pattern.length > 2 && pattern.startsWith("/") && pattern.endsWith("/")) {
      const re = new RegExp(pattern.slice(1, -1), "i");
      return re.test(text) || re.test(norm(text));
    }
    return norm(text).includes(norm(pattern));
  };
  const pageText = async () => { try { return await page.evaluate(() => (document.body ? document.body.innerText : "")); } catch { return ""; } };
  const host = () => { try { return new URL(page.url()).hostname.toLowerCase(); } catch { return ""; } };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function evidence() {
    const out = { url: page.url() };
    try { out.text = (await pageText()).slice(0, 4000); } catch { /* sin texto */ }
    try { out.screenshot = await page.screenshot({ encoding: "base64", type: "jpeg", quality: 60 }); } catch { /* sin captura */ }
    return out;
  }
  async function finish(status, step, message, extra) {
    const result = Object.assign({ status, finalAttempted, step, message, readBack, log }, extra || {});
    result.evidence = await evidence();
    note(step || "fin", status === "ready" || status === "submitted" || status === "pending" ? "ok" : "stop", message);
    return result;
  }
  function guardHost(step) {
    const h = host();
    if (!recipe.allowedHosts.includes(h)) throw Object.assign(new Error(`El navegador está fuera del portal autorizado (${h || "sin dirección"}). No se escribió nada más.`), { code: "HOST", step });
  }
  async function visible(selector) {
    try {
      const el = await page.$(selector);
      if (!el) return false;
      const box = await el.boundingBox();
      return Boolean(box && box.width > 0 && box.height > 0);
    } catch { return false; }
  }
  /** Espera un selector visible o un texto. Devuelve "selector", "text" o null al vencer. */
  async function waitFor(wait) {
    const timeout = wait.timeoutMs || 20000, until = Date.now() + timeout;
    while (Date.now() < until) {
      if (wait.selector && await visible(wait.selector)) return "selector";
      if (wait.text && matches(await pageText(), wait.text)) return "text";
      await sleep(400);
    }
    return null;
  }
  function findSignal(text, kinds) {
    for (const signal of recipe.signals) if (kinds.includes(signal.kind) && matches(text, signal.match)) return signal;
    return null;
  }
  async function readValue(selector, mode) {
    return page.$eval(selector, (el, m) => (m === "text" ? (el.innerText || el.textContent || "") : (el.value != null ? el.value : (el.innerText || ""))), mode || "value");
  }
  function kept(expected, actual, verify) {
    if (verify === "digits") return String(actual).replace(/\D/g, "") === String(expected).replace(/\D/g, "");
    if (verify === "upper") return String(actual).trim().toUpperCase() === String(expected).trim().toUpperCase();
    return String(actual).trim() === String(expected).trim();
  }
  async function setDirect(selector, value) {
    await page.$eval(selector, (el, v) => {
      el.focus(); el.value = v;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      el.dispatchEvent(new Event("blur", { bubbles: true }));
    }, value);
  }
  async function usable(selector, optional) {
    if (!(await waitFor({ selector, timeoutMs: optional ? 3000 : 15000 }))) return false;
    return page.$eval(selector, (el) => !el.disabled && !el.readOnly).catch(() => false);
  }
  async function fill(step, name) {
    guardHost(name);
    const value = ref(step.value);
    if (!(await usable(step.selector, step.optional))) {
      if (step.optional) { note(name, "info", `${step.selector} no está disponible; el portal no lo pide en este caso`); return; }
      throw Object.assign(new Error(`No apareció el campo ${step.selector}.`), { code: "SELECTOR", step: name });
    }
    if (!value) throw Object.assign(new Error(`No hay valor para ${step.selector}.`), { code: "VALUE", step: name });
    if (step.method === "set") await setDirect(step.selector, value);
    else {
      await page.click(step.selector, { clickCount: 3 });
      await setDirect(step.selector, "");
      await page.type(step.selector, value, { delay: 40 });
    }
    let actual = await readValue(step.selector);
    if (!kept(value, actual, step.verify)) {
      note(name, "info", `El campo ${step.selector} no conservó el valor al teclear (${String(actual).length} de ${value.length} caracteres); se asigna directamente.`);
      await setDirect(step.selector, value);
      actual = await readValue(step.selector);
    }
    if (!kept(value, actual, step.verify)) throw Object.assign(new Error(`El campo ${step.selector} no conservó el valor (${String(actual).length} de ${value.length} caracteres). No se envió nada.`), { code: "FIELD", step: name });
    readBack[step.selector] = String(actual);
    note(name, "ok", `${step.selector} conserva el valor (${String(actual).length} caracteres)`);
  }
  async function askHuman(name, reason, until) {
    // Navegador local visible (prueba en la PC): la persona escribe en la misma ventana; no hay enlace en vivo.
    if (hooks.waitHuman) {
      const timeoutMs = hooks.humanTimeoutMs || 5 * 60 * 1000;
      note(name, "info", "Se pidió ayuda a la persona en la ventana local.");
      await hooks.waitHuman({ reason, timeoutMs });
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (until.selector && await visible(until.selector)) { note(name, "info", "La persona completó el paso."); return true; }
        const text = await pageText();
        if (until.text && matches(text, until.text)) { note(name, "info", "La persona completó el paso."); return true; }
        // Un aviso del portal (p. ej. «RFC no registrado») termina la espera; checkSignals lo reporta.
        if (findSignal(text, ["needs_registration", "rejected"])) { note(name, "info", "El portal mostró un aviso después del CAPTCHA."); return true; }
        await sleep(500);
      }
      note(name, "info", "Tiempo agotado esperando a la persona.");
      return false;
    }
    if (!cdp || !hooks.notifyHuman) return false;
    const timeoutMs = 10 * 60 * 1000;
    const completion = new Promise((resolve) => { try { cdp.once("Browserless.liveComplete", resolve); } catch { resolve({ reason: "unsupported" }); } });
    let live;
    try { live = await cdp.send("Browserless.liveURL", { timeout: timeoutMs, instructions: reason }); } catch { note(name, "error", "No se pudo abrir la sesión en vivo."); return false; }
    if (!live || !live.liveURL || live.error) { note(name, "error", "Browserless no devolvió un enlace en vivo."); return false; }
    note(name, "info", "Se pidió ayuda a la persona en la misma sesión.");
    await hooks.notifyHuman({ liveURL: live.liveURL, reason, timeoutMs });
    let timer;
    const expired = new Promise((resolve) => { timer = setTimeout(() => resolve({ reason: "timeout" }), timeoutMs); });
    const done = await Promise.race([completion, expired]);
    clearTimeout(timer);
    note(name, "info", `Sesión en vivo terminada: ${done && done.reason ? done.reason : "sin motivo"}`);
    return Boolean(await waitFor(Object.assign({}, until, { timeoutMs: 8000 })));
  }
  async function captcha(step, name) {
    guardHost(name);
    const attempts = step.maxAttempts || 3;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      let answered = false;
      if (cdp && attempt === 1) {
        try {
          const solved = await cdp.send("Browserless.solveCaptcha");
          note(name, "info", `Solucionador de Browserless: encontrado=${Boolean(solved && solved.captchaFound)}, resuelto=${Boolean(solved && solved.solved)}`);
          if (solved && solved.solved) {
            const typed = await readValue(step.input).catch(() => "");
            if (typed) { await page.click(step.submit); answered = true; }
          }
        } catch { note(name, "info", "El solucionador de Browserless no está disponible para este CAPTCHA."); }
      }
      if (!answered && hooks.readCaptcha) {
        const image = await page.$(step.image);
        if (image) {
          const png = await image.screenshot({ encoding: "base64" });
          const guess = String((await hooks.readCaptcha(png, { length: step.length })) || "").replace(/[^A-Za-z0-9]/g, "");
          if (guess && (!step.length || guess.length === step.length)) {
            await page.click(step.input, { clickCount: 3 });
            await setDirect(step.input, "");
            await page.type(step.input, guess, { delay: 60 });
            await page.click(step.submit);
            answered = true;
            note(name, "info", `Intento ${attempt}: código leído de la imagen (${guess.length} caracteres).`);
          } else note(name, "info", `Intento ${attempt}: la lectura de la imagen no dio un código válido.`);
        }
      }
      if (!answered) break;
      const deadline = Date.now() + (step.until.timeoutMs || 20000);
      while (Date.now() < deadline) {
        if (step.until.selector && await visible(step.until.selector)) { note(name, "ok", `CAPTCHA superado en el intento ${attempt}`); return true; }
        const text = await pageText();
        if (step.until.text && matches(text, step.until.text)) { note(name, "ok", `CAPTCHA superado en el intento ${attempt}`); return true; }
        if (findSignal(text, ["captcha_wrong"])) break;
        if (findSignal(text, ["needs_registration", "rejected"])) return true; // checkSignals lo reporta
        await sleep(500);
      }
      note(name, "info", `Intento ${attempt}: el portal no aceptó el código.`);
      const dismissOk = await page.$(".swal2-confirm");
      if (dismissOk) { try { await dismissOk.click(); } catch { /* sin aviso */ } }
      if (step.refresh && await visible(step.refresh)) await page.click(step.refresh);
      await sleep(1200);
    }
    return askHuman(name, "Escribe el código del CAPTCHA que ves en la imagen y da clic en «Buscar». Después elige «Done».", step.until);
  }
  async function chooseOption(step, name) {
    guardHost(name);
    const label = ref(step.label), code = step.code ? ref(step.code) : "";
    await page.click(step.open);
    if (!(await waitFor({ selector: step.options, timeoutMs: 8000 }))) throw Object.assign(new Error(`No se abrió la lista ${step.open}.`), { code: "SELECTOR", step: name });
    const options = await page.$$eval(step.options, (els) => els.map((e) => (e.innerText || e.textContent || "").trim()));
    const words = (t) => new Set(loose(t).split(" ").filter((w) => w.length > 2));
    const wanted = words(label);
    const scored = options.map((text, index) => {
      if (code && new RegExp(`(^|[^a-z0-9])${code.toLowerCase()}([^a-z0-9]|$)`).test(loose(text))) return { index, text, score: 2 };
      const have = words(text);
      let shared = 0; for (const w of wanted) if (have.has(w)) shared++;
      return { index, text, score: wanted.size ? shared / Math.max(wanted.size, have.size) : 0 };
    }).sort((a, b) => b.score - a.score);
    const best = scored[0], next = scored[1];
    if (!best || best.score < 0.6 || (next && next.score === best.score)) {
      throw Object.assign(new Error(`El portal no ofrece una opción que coincida sin ambigüedad con «${label}» (opciones: ${options.join(", ").slice(0, 300)}).`), { code: "OPTION", step: name });
    }
    const handles = await page.$$(step.options);
    await handles[best.index].click();
    await sleep(300);
    const shown = await readValue(step.verify, "text");
    if (!loose(shown).includes(loose(best.text))) throw Object.assign(new Error(`La lista no muestra «${best.text}» después de elegirla.`), { code: "OPTION", step: name });
    readBack[step.verify] = best.text;
    note(name, "ok", `Opción elegida: ${best.text}`);
  }

  let current = "inicio";
  // Continuar en la MISMA sesión de un ensayo aprobado: solo el clic final y la lectura del resultado.
  // Así se envía exactamente lo que la persona revisó, sin otro CAPTCHA.
  const finalIndex = recipe.steps.findIndex((step) => step.op === "final");
  const startIndex = input.resumeAtFinal ? finalIndex : 0;
  if (input.resumeAtFinal && (mode !== "submit" || finalIndex < 0)) return { status: "failed", finalAttempted: false, message: "Solo un envío puede continuar un ensayo.", readBack, log };
  try {
    for (let i = startIndex; i < recipe.steps.length; i++) {
      const step = recipe.steps[i];
      current = `${i + 1}:${step.op}`;
      if (step.op === "goto") {
        if (!recipe.allowedHosts.includes(new URL(step.url).hostname.toLowerCase())) throw Object.assign(new Error("La dirección de la receta no está autorizada."), { code: "HOST" });
        await page.goto(step.url, { waitUntil: "domcontentloaded", timeout: 60000 });
        if (step.until && !(await waitFor(step.until))) return await finish("failed", current, "El portal no mostró el formulario esperado. No se escribió ningún dato.");
        note(current, "ok", `Portal abierto: ${host()}`);
      } else if (step.op === "dismiss") {
        if (await waitFor({ selector: step.selector, timeoutMs: step.timeoutMs || 5000 })) {
          guardHost(current);
          await page.click(step.selector);
          await sleep(500);
          note(current, "ok", "Aviso cerrado");
        } else note(current, "info", "No apareció el aviso");
      } else if (step.op === "fill") {
        await fill(step, current);
      } else if (step.op === "select") {
        guardHost(current);
        const value = ref(step.value);
        if (!(await usable(step.selector, step.optional))) {
          if (step.optional) { note(current, "info", `${step.selector} no está disponible; el portal no lo pide en este caso`); continue; }
          throw Object.assign(new Error(`No apareció la lista ${step.selector}.`), { code: "SELECTOR" });
        }
        await page.select(step.selector, value);
        const chosen = await readValue(step.selector);
        if (String(chosen) !== value) throw Object.assign(new Error(`La lista ${step.selector} no conservó la opción ${value}.`), { code: "FIELD" });
        readBack[step.selector] = String(chosen);
        note(current, "ok", `Opción ${value} en ${step.selector}`);
      } else if (step.op === "check") {
        guardHost(current);
        if (!(await usable(step.selector, step.optional))) {
          if (step.optional) { note(current, "info", `«${step.label}» no está disponible`); continue; }
          throw Object.assign(new Error(`No apareció la casilla «${step.label}».`), { code: "SELECTOR" });
        }
        const isChecked = () => page.$eval(step.selector, (el) => Boolean(el.checked) || /checked/.test(el.className)).catch(() => false);
        if (!(await isChecked())) await page.click(step.selector);
        if (!(await isChecked())) throw Object.assign(new Error(`La casilla «${step.label}» no quedó marcada.`), { code: "FIELD" });
        note(current, "ok", `«${step.label}» marcada`);
      } else if (step.op === "waitFor") {
        if (!(await waitFor(step.until))) {
          const signal = findSignal(await pageText(), ["needs_registration", "rejected", "portal_error"]);
          if (signal) return await finish(signal.kind === "needs_registration" ? "needs_registration" : "rejected", current, signal.message, { signal: signal.id });
          return await finish("failed", current, "El portal no mostró lo esperado. No se envió nada.");
        }
        note(current, "ok", "El portal mostró lo esperado");
      } else if (step.op === "click") {
        guardHost(current);
        if (!(await waitFor({ selector: step.selector, timeoutMs: 15000 }))) throw Object.assign(new Error(`No apareció ${step.selector}.`), { code: "SELECTOR" });
        await page.click(step.selector);
        if (step.until && !(await waitFor(step.until))) {
          const signal = findSignal(await pageText(), ["needs_registration", "rejected"]);
          if (signal) return await finish(signal.kind === "needs_registration" ? "needs_registration" : "rejected", current, signal.message, { signal: signal.id });
          return await finish("failed", current, "El portal no avanzó a la siguiente pantalla. No se envió nada.");
        }
        note(current, "ok", `Clic en ${step.selector}`);
      } else if (step.op === "captcha") {
        const passed = await captcha(step, current);
        if (!passed) return await finish("needs_human", current, "El CAPTCHA necesita a una persona. No se envió nada.");
      } else if (step.op === "checkSignals") {
        const signal = findSignal(await pageText(), ["needs_registration", "rejected", "captcha_wrong"]);
        if (signal) return await finish(signal.kind === "needs_registration" ? "needs_registration" : signal.kind === "captcha_wrong" ? "needs_human" : "rejected", current, signal.message, { signal: signal.id });
        note(current, "ok", "Sin avisos del portal");
      } else if (step.op === "compareStored") {
        const wrong = [];
        for (const field of step.fields) {
          const expected = String(field.value).split("|").map(ref).filter(Boolean);
          let actual = "";
          // join: varias cajas que forman un solo dato (p. ej. persona física: Nombre + Apellido Paterno + Apellido Materno).
          const present = [];
          if (field.join) for (const selector of field.join) { try { present.push({ selector, value: String(await readValue(selector)).trim() }); } catch { /* caja ausente */ } }
          if (present.length > 1) { actual = present.map((item) => item.value).filter(Boolean).join(" "); note(current, "info", `${field.label}: se unieron ${present.length} campos`); }
          else { try { actual = await readValue(field.selector, field.mode || "value"); } catch { actual = ""; } }
          const ok = field.mode === "text" ? expected.some((value) => loose(actual).includes(loose(value))) : expected.some((value) => loose(actual) === loose(value));
          if (!ok) wrong.push(field.label);
          else readBack[field.selector] = String(actual).trim();
        }
        if (wrong.length) return await finish("rejected", current, `Los datos que el portal tiene guardados para tu RFC no coinciden con tu perfil (${wrong.join(", ")}). La factura saldría con los datos del portal: corrígelos allí o en tu perfil. No se envió nada.`, { signal: "profile_mismatch" });
        note(current, "ok", "Los datos guardados en el portal coinciden con el perfil");
      } else if (step.op === "chooseOption") {
        await chooseOption(step, current);
      } else if (step.op === "expectChecked") {
        const checked = await page.$eval(step.selector, (el) => /checked/.test(el.className) || Boolean(el.querySelector("input:checked"))).catch(() => false);
        if (!checked) return await finish("failed", current, `La casilla «${step.label}» no está marcada como espera la receta. No se envió nada.`);
        note(current, "ok", `«${step.label}» marcada`);
      } else if (step.op === "final") {
        guardHost(current);
        const enabled = await page.$eval(step.selector, (el) => !el.disabled && el.getAttribute("aria-disabled") !== "true").catch(() => false);
        if (!enabled) return await finish("failed", current, "El botón final está deshabilitado: el portal considera el formulario incompleto. No se envió nada.");
        if (mode !== "submit") return await finish("ready", current, "Ensayo completo: todo está capturado y verificado. Falta solo el clic final, que no se dio.");
        finalAttempted = true;
        note(current, "info", "Clic final (única vez)");
        await page.click(step.selector);
      } else if (step.op === "result") {
        const deadline = Date.now() + (step.timeoutMs || 45000);
        while (Date.now() < deadline) {
          const text = await pageText();
          const signal = findSignal(text, ["success", "pending", "already_invoiced", "rejected", "portal_error"]);
          if (signal) {
            let reference;
            if (signal.reference) { const m = text.match(new RegExp(signal.reference, "i")); if (m) reference = m[1] || m[0]; }
            const status = signal.kind === "success" ? "submitted" : signal.kind === "pending" ? "pending" : signal.kind === "already_invoiced" ? "already_invoiced" : signal.kind === "rejected" ? "rejected" : "uncertain";
            return await finish(status, current, signal.message, { signal: signal.id, reference });
          }
          await sleep(1000);
        }
        return await finish("uncertain", current, "No vimos una confirmación del portal después del clic final. Revisa el portal o tu correo antes de cualquier otro intento: no se reintentará.");
      }
    }
    return await finish(finalAttempted ? "uncertain" : "failed", current, "La receta terminó sin un resultado claro.");
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    return await finish(finalAttempted ? "uncertain" : "failed", (error && error.step) || current, finalAttempted ? `${message} El clic final ya se había dado: no se reintentará.` : message, { errorCode: (error && error.code) || "ERROR" });
  }
}
