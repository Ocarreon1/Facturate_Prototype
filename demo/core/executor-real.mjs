// Factúrate · ejecutor REAL de receta, sobre UNA SESIÓN VIVA de Browserless (CDP).
// Conduce una receta completa en un solo navegador: llena, relee cada campo, y en modo
// "rehearse" se detiene antes del clic final; en "submit" da UN clic y luego solo observa.
// No usa IA.
//
// CAPTCHA = PASO HUMANO. Un step `human_captcha` (o su alias `captcha`) NO se intenta resolver:
// el ejecutor PAUSA la receta ahí, devuelve { status:"needs_captcha", stepIndex } y el orquestador
// abre un enlace en vivo SOBRE ESTA MISMA SESIÓN (la pestaña que muestra el CAPTCHA). Cuando la
// persona dice "ya lo resolví", se reanuda la misma sesión desde el SIGUIENTE índice: por eso un
// CAPTCHA de imagen rotatoria (que cambia en cada carga) ya no falla — el código lo escribió la
// persona en ESA página y no la recargamos.
import { SELECT_OPTION_EVAL, buildClickTextExpr } from "./explorer-kit/widgets.mjs";
import { buildDeepActExpr, waitFor } from "./dom-finder.mjs";
import { BrowserlessSession, sleep } from "./browserless-session.mjs";
import { isCaptchaStep, isHumanGateStep, gateTypeOf, defaultGateMessage, checkDeadline } from "./engine.mjs";

export { isCaptchaStep, isHumanGateStep, gateTypeOf };

/** hostname (sin www) de una URL, o "" si no es URL válida. */
const hostOf = (u) => { try { return new URL(String(u || "")).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };

/**
 * Mensaje de fallo cuando un selector no existe: si el host actual difiere del esperado (el del
 * último `goto`), reporta el desajuste de host en vez de un "no existe el campo" pelado.
 */
function selectorMissMessage(selector, expectedHost, lastUrl) {
  const actual = hostOf(lastUrl);
  if (expectedHost && actual && actual !== expectedHost) {
    return `No existe el campo ${selector} — el flujo nunca llegó a ${expectedHost} (estás en ${actual}); recipe step order may be wrong.`;
  }
  return `No existe el campo ${selector}`;
}

/**
 * Normaliza la receta a pasos serializables para el navegador. `{{campo}}` se interpola con
 * ticket+perfil (determinista). Los `human_captcha` se conservan como MARCA (no se ejecutan).
 */
export function compileSteps(recipe, values) {
  const ctx = { ...values, profile: values.profile || {} };
  const interp = (spec) => String(spec ?? "").replace(/\{\{([^}]+)\}\}/g, (_, path) => {
    let cur = ctx; for (const p of path.trim().split(".")) { cur = cur?.[p]; if (cur == null) return ""; }
    return String(cur);
  });
  // Mapa clave → portalLabel para el fallback por label cuando el selector es inestable.
  const fieldLabel = {};
  for (const f of recipe.fields || []) if (f && f.key) fieldLabel[f.key] = f.portalLabel || f.key;
  return recipe.steps.map(s => {
    if (s.op === "human_gate") {
      const type = gateTypeOf(s);
      return {
        op: "human_gate",
        type,
        message: s.message || defaultGateMessage(type),
        value: s.value != null ? interp(s.value) : null,
        selector: s.selector || s.input || null,
        untilText: s.until?.text || s.text || null,
      };
    }
    if (isCaptchaStep(s)) return { op: "human_captcha", untilText: s.until?.text || s.text || null, hint: s.reason || "CAPTCHA" };
    if (s.op === "fill") { const name = String(s.value ?? "").replace(/^\{\{|\}\}$/g, "").trim(); return { op: "fill", selector: s.selector, value: interp(s.value), verify: s.verify || "exact", label: fieldLabel[name] || name || "" }; }
    if (s.op === "click") return { op: "click", selector: s.selector, untilText: s.until?.text || null };
    if (s.op === "clickText") return { op: "clickText", text: s.text };
    if (s.op === "selectOption") return { op: "selectOption", selector: s.selector, label: interp(s.label) };
    if (s.op === "final") return { op: "final", selector: s.selector || "", text: s.text || "" };
    if (s.op === "compareStored") return { op: "compareStored", fields: (s.fields || []).map(f => ({ selector: f.selector, value: interp(f.value), label: f.label, join: f.join || null })) };
    if (s.op === "chooseOption") return { op: "chooseOption", open: s.open, options: s.options, label: interp(s.label) };
    if (s.op === "expectChecked") return { op: "expectChecked", selector: s.selector, label: s.label };
    if (s.op === "dismiss") return { op: "dismiss", selector: s.selector };
    if (s.op === "goto") return { op: "goto", url: s.url };
    if (s.op === "result") return { op: "result", timeoutMs: s.timeoutMs || 6000 };
    if (s.op === "checkSignals") return { op: "checkSignals" };
    return { op: s.op };
  });
}

/**
 * Ejecuta la receta en la sesión `session` desde el índice `startIndex`.
 * Devuelve el outcome; si topa un paso `human_captcha`, devuelve
 *   { status:"needs_captcha", stepIndex, hint }
 * SIN haber dado el clic final y SIN cerrar la sesión (la reanudación sigue en ESA pestaña).
 */
export async function runPhaseInSession({ session, recipe, values, mode, startIndex = 0 }) {
  const steps = compileSteps(recipe, values);
  const signals = (recipe.signals || []).map(s => ({ kind: s.kind, match: s.match }));
  const out = { status: "failed", finalAttempted: false, step: null, message: "", signals: [], readBack: {}, mismatches: [], log: [], steps: steps.length };
  const note = (step, status, detail) => out.log.push({ step, status, detail });
  let expectedHost = ""; // host del último `goto` (para reportar desajustes de host en vez de "no existe el campo")
  const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const readText = async () => (await session.evaluate(`document.body?document.body.innerText:""`) || "").replace(/\s+/g, " ");
  const matchSig = (text) => { const n = norm(text); for (const s of signals) if (n.includes(norm(s.match))) return s; return null; };

  try {
    for (let i = startIndex; i < steps.length; i++) {
      const s = steps[i];
      out.step = s.op; out.stepIndex = i;

      if (s.op === "goto") { if (s.url) { await session.navigate(s.url); await sleep(1500); expectedHost = hostOf(s.url); note("goto", "ok", s.url); } continue; }

      if (s.op === "human_captcha") {
        // PAUSA HUMANA: no se intenta resolver; se entrega la MISMA pestaña en vivo.
        note("human_captcha", "stop", "CAPTCHA requiere a la persona en la sesión en vivo.");
        out.status = "needs_captcha"; out.message = "CAPTCHA: la persona lo resuelve en la sesión en vivo.";
        out.stepIndex = i; out.pendingCaptcha = { index: i, hint: s.hint, untilText: s.untilText, url: session._lastUrl || "" };
        out.gateType = "captcha";
        return out;
      }

      if (s.op === "human_gate") {
        // PUERTA HUMANA unificada (login / bot_check / manual_field / captcha): no se intenta resolver.
        // Se entrega la MISMA pestaña en vivo para que la persona la pase; nunca se da el clic final.
        note("human_gate", "stop", `${s.type}: ${s.message || ""}`);
        out.status = "needs_human";
        out.gateType = s.type;
        out.gateMessage = s.message || "";
        out.gateValue = s.value ?? null;
        out.gateSelector = s.selector || null;
        out.message = s.message || defaultGateMessage(s.type);
        out.stepIndex = i;
        out.pendingGate = { index: i, type: s.type, message: s.message || "", value: s.value ?? null, selector: s.selector || null, untilText: s.untilText, url: session._lastUrl || "" };
        return out;
      }

      if (s.op === "dismiss") { await session.evaluate(buildDeepActExpr(s.selector, "", "click")).catch(() => {}); await sleep(600); note("dismiss", "ok", "aviso manejado"); continue; }

      if (s.op === "fill") {
        // Espera a que el campo exista (shadow DOM + render timing), con fallback por label.
        const ready = await waitFor(session, buildDeepActExpr(s.selector, s.label, "read"), { isReady: (r) => Boolean(r && r.found) });
        if (!ready || !ready.found) {
          out.mismatches.push({ selector: s.selector, intended: s.value, kept: null, missing: true });
          note("fill", "rejected", "no existe " + s.selector);
          out.status = "failed";
          out.message = selectorMissMessage(s.selector, expectedHost, session._lastUrl);
          return out;
        }
        // TECLAS REALES (Input.insertText): los frameworks modernos ignoran e.value=+eventos sintéticos.
        const kept = await session.typeValue(s.selector, s.value, s.label).catch(() => null);
        out.readBack[s.selector] = kept;
        const same = kept != null && String(kept).trim() === String(s.value).trim();
        if (!same) {
          out.mismatches.push({ selector: s.selector, intended: s.value, kept });
          note("fill", "rejected", s.selector + " did NOT register (quedó '" + kept + "', se esperaba '" + s.value + "')");
          out.status = "failed";
          out.message = `El campo ${s.selector} NO registró el valor (did NOT register): quedó '${kept}', se esperaba '${s.value}'.`;
          return out;
        }
        note("fill", "ok", s.selector + " registered");
        continue;
      }

      if (s.op === "click") {
        const r = await waitFor(session, buildDeepActExpr(s.selector, s.label || "", "click"), { isReady: (r) => Boolean(r && r.found) });
        if (!r || !r.found) { note("click", "rejected", "no existe " + s.selector); out.status = "failed"; out.message = selectorMissMessage(s.selector, expectedHost, session._lastUrl); return out; }
        await sleep(2000); note("click", "ok", s.selector); continue;
      }

      if (s.op === "clickText") {
        // Espera a que el control aparezca (render timing) antes de darlo por no encontrado.
        const clicked = await waitFor(session, buildClickTextExpr(s.text), { isReady: (r) => r === true });
        if (!clicked) { note("clickText", "rejected", "no se encontró '" + s.text + "'"); out.status = "failed"; out.message = "No se encontró el control '" + s.text + "'"; return out; }
        await sleep(2000); note("clickText", "ok", s.text); continue;
      }

      if (s.op === "selectOption") {
        // Elige por texto con el matcher del explorer-kit. Cubre <select> nativo (fija value+change
        // directamente) y combos/overlays custom (click). Espera a que las opciones del overlay existan.
        const pickFn = SELECT_OPTION_EVAL.toString();
        const picked = await session.evaluate(`(async()=>{
          const pickFn = ${pickFn};
          let sawAmbiguous = false;
          for (let attempt=0; attempt<3; attempt++) {
            const el = document.querySelector(${JSON.stringify(s.selector)});
            // Solo abrir con click si NO es un <select> nativo (clickear un <select> abre el dropdown nativo).
            if (el && el.tagName !== "SELECT") { try { el.click(); } catch {} await new Promise(r=>setTimeout(r, attempt===0?1100:1500)); }
            const r = pickFn(${JSON.stringify(s.selector)}, ${JSON.stringify(s.label)});
            if (r === true) { await new Promise(r=>setTimeout(r,600)); return true; }
            if (r === "ambiguous") sawAmbiguous = true;
            if (!el) await new Promise(r=>setTimeout(r, 600));
          }
          return sawAmbiguous ? "ambiguous" : false;
        })()`).catch(() => false);
        if (picked === "ambiguous") { note("selectOption", "rejected", "opción ambigua para '" + s.label + "'"); out.status = "rejected"; out.message = "La opción '" + s.label + "' es ambigua (varias coinciden)."; return out; }
        if (picked !== true) { note("selectOption", "rejected", "no se ofreció '" + s.label + "'"); out.status = "rejected"; out.message = "El combo no ofrece '" + s.label + "'"; return out; }
        note("selectOption", "ok", s.label); continue;
      }

      if (s.op === "chooseOption") {
        await session.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(s.open)}); if(e) e.click(); return !!e;})()`).catch(() => {});
        await sleep(600);
        const clicked = await session.evaluate(`(()=>{const opts=[...document.querySelectorAll("mat-option, option, li[role=option], [role=option]")]; const o=opts.find(x=>(x.innerText||x.textContent||"").toLowerCase().includes(${JSON.stringify(String(s.label).toLowerCase())})); if(!o) return false; o.click(); return true;})()`).catch(() => false);
        if (!clicked) { note("chooseOption", "rejected", "no se ofreció " + s.label); out.status = "rejected"; out.message = "El portal no ofrece la opción " + s.label; return out; }
        await sleep(500); note("chooseOption", "ok", s.label); continue;
      }

      if (s.op === "compareStored") {
        for (const f of s.fields) {
          const raw = await session.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(f.selector)}); return e?(e.value||e.innerText||""):"";})()`).catch(() => "");
          if (norm(raw) !== norm(f.value)) { out.mismatches.push({ selector: f.selector, intended: f.value, kept: raw, label: f.label }); note("compareStored", "rejected", f.label + ": portal '" + raw + "' vs perfil '" + f.value + "'"); out.status = "rejected"; out.message = "Los datos guardados en el portal no coinciden (" + f.label + "). No se envió nada."; return out; }
        }
        note("compareStored", "ok", "datos guardados coinciden"); continue;
      }

      if (s.op === "expectChecked") {
        const checked = await session.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(s.selector)}); return e?!!e.checked:null;})()`).catch(() => null);
        note("expectChecked", checked ? "ok" : "rejected", s.label + "=" + checked);
        if (!checked) { out.status = "failed"; out.message = "La casilla " + s.label + " no está marcada."; return out; }
        continue;
      }

      if (s.op === "checkSignals") {
        const text = await readText(); const sig = matchSig(text);
        if (sig && sig.kind !== "success" && sig.kind !== "pending") { note("checkSignals", "stop", sig.kind + ":" + sig.match); out.status = sig.kind === "needs_registration" ? "needs_registration" : (sig.kind === "rejected" || sig.kind === "captcha_wrong") ? "rejected" : "failed"; out.message = "Señal del portal: " + sig.match; return out; }
        note("checkSignals", "ok", "sin avisos"); continue;
      }

      if (s.op === "final") {
        if (mode === "rehearse") { note("final", "ok", "Ensayo completo: falta solo el clic final, que NO se dio."); out.status = "ready"; out.message = "Ensayo completo: todo verificado; falta el clic final."; return out; }
        out.finalAttempted = true;
        if (s.selector) {
          const r = await waitFor(session, buildDeepActExpr(s.selector, s.label || "", "click"), { isReady: (r) => Boolean(r && r.found) });
          if (!r || !r.found) { out.status = "failed"; out.message = "No existe el botón final " + s.selector; return out; }
        } else {
          const candidates = [s.text, "emitir", "generar", "timbrar", "enviar", "confirmar", "continuar", "siguiente", "obtener", "descargar", "cfdi", "solicitar", "aceptar"].filter(Boolean);
          let clicked = false;
          for (const t of candidates) {
            clicked = await waitFor(session, buildClickTextExpr(t), { isReady: (r) => r === true, timeoutMs: 2500 });
            if (clicked) { s.text = t; break; }
          }
          if (!clicked) { out.status = "failed"; out.message = "No se encontró el botón final (probe: " + candidates.join(", ") + ")"; return out; }
        }
        await sleep(3500); note("final", "ok", s.selector || s.text); continue;
      }

      if (s.op === "result") {
        await sleep(s.timeoutMs || 6000);
        out.url = session._lastUrl;
        const text = await readText(); out.readBackText = text; const sig = matchSig(text);
        if (!sig) { out.status = "uncertain"; out.message = "No se vio confirmación del portal. El envío pudo ocurrir: NO se reintenta."; return out; }
        out.signals.push(sig);
        if (sig.kind === "success") { out.status = "submitted"; out.message = "Portal confirmó: " + sig.match; return out; }
        if (sig.kind === "pending") { out.status = "pending"; out.message = sig.match; return out; }
        if (sig.kind === "already_invoiced") { out.status = "already_invoiced"; out.message = sig.match; return out; }
        out.status = "rejected_after_submit"; out.message = sig.match; return out;
      }
    }
    out.status = "ready"; out.message = "Recorrido terminado sin confirmación del portal."; out.url = session._lastUrl; return out;
  } catch (e) {
    out.status = out.finalAttempted ? "uncertain" : "failed"; out.message = String(e && e.message || e).slice(0, 300); return out;
  }
}

/**
 * API de una sola toma con sesión persistente: usa (o crea) la sesión, corre la fase, y la deja
 * viva si devolvió `needs_captcha` (además de exponer liveUrl()).
 * Devuelve { outcome, session } — el llamador cierra la sesión si no va a reanudar.
 */
export async function runRecipeReal({ recipe, values, mode, token, baseUrl, session, startIndex = 0, sessionTimeoutMs, ticket }) {
  // Pre-flight: ticket fuera de la ventana facturable → se RECHAZA ANTES de abrir el navegador.
  const deadline = checkDeadline(recipe, ticket);
  if (!deadline.allowed) {
    return { outcome: { status: "deadline_refused", message: deadline.reason, finalAttempted: false, step: null, signals: [], readBack: {}, mismatches: [], log: [] }, session: null };
  }
  const s = session || new BrowserlessSession({ token, baseUrl, timeoutMs: sessionTimeoutMs });
  if (!s.id) await s.start();
  await s.attach();
  const outcome = await runPhaseInSession({ session: s, recipe, values, mode, startIndex });
  if (outcome.status === "needs_captcha" || outcome.status === "needs_human") {
    try { const live = await s.liveURL(); outcome.liveUrl = live.liveUrl; outcome.expiresAt = live.expiresAt; }
    catch (e) { outcome.message += ` (no se pudo abrir la sesión en vivo: ${e.message})`; }
  }
  return { outcome, session: s };
}
