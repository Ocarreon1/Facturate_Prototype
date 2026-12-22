// Factúrate · ejecutor de receta (ruta A, SIN IA).
// Conduce un puerto "Browser" con esperas por condición, relee cada campo,
// se detiene antes del ÚNICO clic final y clasifica por texto del portal.
// El navegador NO decide; la política vive aquí.

import { applyTransforms } from "./engine.mjs";

/** Resuelve "{{rfc}}" / "{{ticket}}" / "{{profile.legalName}}" contra valores ya calculados. */
function interpolate(spec, ctx) {
  return String(spec).replace(/\{\{([^}]+)\}\}/g, (_, path) => {
    const parts = path.trim().split(".");
    let cur = ctx;
    for (const p of parts) { cur = cur?.[p]; if (cur == null) return ""; }
    return String(cur);
  });
}

/** Calcula los valores de la receta a partir de ticket + perfil (determinista). */
export function computeValues(recipe, ticket, profile) {
  const values = {}, missing = [];
  for (const f of recipe.fields) {
    let value = null;
    for (const src of f.sources) {
      if (src.from === "ticket") value = ticket[src.field];
      else if (src.from === "profile") value = profile[src.field];
      else if (src.from === "constant") value = src.value;
      if (value != null && String(value).length) break;
    }
    value = applyTransforms(value, f.transforms);
    // Contrato de entrada: mapea el valor canónico a la representación exacta del portal.
    const er = f.expectedRepresentation;
    if (er && value != null && String(value).length) {
      const ctp = er.canonicalToPortal || {};
      const canon = String(value).trim();
      if (Object.prototype.hasOwnProperty.call(ctp, canon)) value = ctp[canon];
      else if (Object.prototype.hasOwnProperty.call(ctp, canon.toUpperCase())) value = ctp[canon.toUpperCase()];
      if (Array.isArray(er.allowedValues) && er.allowedValues.length) {
        const vals = er.allowedValues.map(a => String(typeof a === "string" ? a : a.value));
        const norm = (s) => String(s == null ? "" : s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
        const vn = norm(value);
        let hit = vals.find(a => norm(a) === vn);
        if (hit == null) hit = vals.find(a => norm(a).includes(vn) || vn.includes(norm(a)));
        if (hit != null) value = hit;
        else { missing.push(`${f.portalLabel} (valor fuera de los permitidos)`); value = null; }
      }
    }
    if (f.pattern && value != null && !new RegExp(f.pattern).test(String(value))) { missing.push(`${f.portalLabel} (no cumple formato)`); value = null; }
    if (f.required && (value == null || value === "")) { if (!missing.some(m => m.startsWith(f.portalLabel))) missing.push(f.portalLabel); value = null; }
    values[f.key] = value;
  }
  return { values, missing };
}

function matchSignal(recipe, text) {
  const norm = String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  for (const sig of recipe.signals || []) {
    const pat = String(sig.match).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    if (norm.includes(pat)) {
      let reference;
      if (sig.reference) { try { reference = (new RegExp(sig.reference)).exec(text)?.[0]; } catch {} }
      return { kind: sig.kind, message: sig.message, id: sig.id, reference };
    }
  }
  return null;
}

/**
 * Ejecuta una receta en un puerto Browser.
 * mode: "rehearse" (todo menos el clic final) | "submit" (un clic, luego solo lectura).
 * El llamador (Worker/runner) es responsable de reservar el envío ANTES de llamar en modo submit.
 */
export async function runRecipe({ recipe, values, mode, browser, now = () => new Date().toISOString(), log = () => {} }) {
  const ctx = { ...values, profile: values.profile || {} };
  const out = { status: "failed", finalAttempted: false, step: null, message: "", signals: [], readBack: {}, mismatches: [], log: [] };
  const note = (step, status, detail) => { const e = { at: now(), step, status, detail }; out.log.push(e); log(e); };

  for (const step of recipe.steps) {
    out.step = step.op;
    try {
      switch (step.op) {
        case "goto": {
          await browser.goto(step.url);
          if (step.until) await browser.waitFor(step.until);
          note(step.op, "ok", `Portal abierto: ${step.url}`);
          break;
        }
        case "dismiss": {
          const present = await browser.exists(step.selector);
          if (present) await browser.click(step.selector);
          await browser.waitFor({ selectorGone: step.selector, timeoutMs: step.timeoutMs || 5000 }).catch(() => {});
          note(step.op, present ? "ok" : "info", present ? "Aviso cerrado" : "Sin aviso inicial");
          break;
        }
        case "fill": {
          const value = interpolate(step.value, ctx);
          await browser.fill(step.selector, value);
          const kept = await browser.readInput(step.selector);
          const ok = compareField(value, kept, step.verify);
          out.readBack[step.selector] = kept;
          if (!ok) { out.mismatches.push({ selector: step.selector, intended: value, kept }); note(step.op, "rejected", `No conservó el valor: ${step.selector}`); return finish("failed", `El campo ${step.selector} no conservó el valor.`, false); }
          note(step.op, "ok", `${step.selector} conserva el valor (${String(kept).length} caracteres)`);
          break;
        }
        case "captcha": {
          const solved = await browser.solveCaptcha(step.image, step.input);
          if (!solved) {
            // Puerta: entrega a la persona en la misma sesión. No se ha enviado nada.
            const liveUrl = await browser.liveURL();
            out.signals.push({ kind: "need_human", reason: "captcha", liveUrl });
            note(step.op, "stop", "CAPTCHA no resuelto por el navegador; se pide ayuda a la persona.");
            return finish("needs_human", "CAPTCHA requiere a la persona.", false);
          }
          await browser.click(step.submit);
          if (step.until) await browser.waitFor(step.until);
          note(step.op, "ok", "CAPTCHA resuelto.");
          break;
        }
        case "compareStored": {
          for (const field of step.fields) {
            const raw = await browser.readStored(field.selector, field.join);
            const intended = interpolate(field.value, ctx);
            if (!sameText(raw, intended)) {
              out.mismatches.push({ selector: field.selector, intended, kept: raw, label: field.label });
              note(step.op, "rejected", `${field.label}: el portal tiene «${raw}» y el perfil «${intended}».`);
              return finish("rejected", `Los datos guardados en el portal no coinciden con el perfil (${field.label}). La factura saldría con los del portal; no se envió nada.`, false);
            }
          }
          note(step.op, "ok", "Los datos guardados en el portal coinciden con el perfil");
          break;
        }
        case "click": {
          await browser.click(step.selector);
          if (step.until) await browser.waitFor(step.until);
          out.readBackText = await browser.readText();
          note(step.op, "ok", `Clic en ${step.selector}`);
          break;
        }        case "chooseOption": {
          const label = interpolate(step.label, ctx);
          const chosen = await browser.chooseOption(step.open, step.options, label);
          if (!chosen) { note(step.op, "rejected", `No se ofreció «${label}»`); return finish("rejected", `El portal no ofrece la opción «${label}». Detenido antes de enviar.`, false); }
          note(step.op, "ok", `Opción elegida: ${chosen}`);
          break;
        }
        case "expectChecked": {
          const checked = await browser.isChecked(step.selector);
          note(step.op, checked ? "ok" : "rejected", checked ? `«${step.label}» marcada` : `«${step.label}» no está marcada`);
          if (!checked) return finish("failed", `La casilla «${step.label}» no está marcada.`, false);
          break;
        }
        case "checkSignals": {
          const text = await browser.readText();
          const sig = matchSignal(recipe, text);
          if (sig && sig.kind !== "success" && sig.kind !== "pending") {
            if (sig.kind === "needs_registration") { const liveUrl = await browser.liveURL(); out.signals.push({ kind: "need_human", reason: "registration", liveUrl }); return finish("needs_registration", sig.message, false); }
            note(step.op, "stop", sig.message);
            return finish(explainKind(sig.kind), sig.message, false);
          }
          note(step.op, "ok", "Sin avisos del portal");
          break;
        }
        case "final": {
          if (mode === "rehearse") { note(step.op, "ok", "Ensayo completo: falta solo el clic final, que NO se dio."); return finish("ready", "Ensayo completo: todo capturado y verificado. Falta solo el clic final, que no se dio.", false); }
          // submit: se reserva fuera; aquí se da el ÚNICO clic y después solo se observa.
          out.finalAttempted = true;
          await browser.click(step.selector);
          note(step.op, "ok", `Clic final en ${step.selector} (único).`);
          break;
        }
        case "result": {
          await browser.waitFor({ timeoutMs: step.timeoutMs || 6000 });
          const text = await browser.readText();
          out.readBackText = text;
          const sig = matchSignal(recipe, text);
          if (!sig) {
            out.status = "uncertain"; out.message = "No se vio una confirmación del portal. El envío pudo haber ocurrido: NO se reintenta.";
            note(step.op, "stop", out.message); return out;
          }
          out.signals.push(sig);
          if (sig.kind === "success") return finish("submitted", sig.message, out.finalAttempted, sig.reference);
          if (sig.kind === "pending") return finish("pending", sig.message, out.finalAttempted);
          if (sig.kind === "already_invoiced") return finish("already_invoiced", sig.message, out.finalAttempted);
          return finish("rejected_after_submit", sig.message, out.finalAttempted);
        }
        default:
          note(step.op, "info", "Paso no reconocido: se omite.");
      }
    } catch (error) {
      note(step.op, "error", error?.message || "Error en el paso.");
      out.status = out.finalAttempted ? "uncertain" : "failed";
      out.message = error?.message || "Falló un paso del navegador.";
      return out;
    }
  }
  out.status = "ready"; out.message = "Recorrido terminado sin confirmación del portal.";
  return out;

  function finish(status, message, finalAttempted, reference) {
    out.status = status; out.message = message; out.finalAttempted = finalAttempted; if (reference) out.reference = reference;
    return out;
  }
}

function explainKind(kind) {
  return ({ rejected: "rejected", captcha_wrong: "rejected", portal_error: "failed", needs_registration: "needs_registration", already_invoiced: "already_invoiced" })[kind] || "failed";
}

export function compareField(intended, kept, verify = "exact") {
  if (verify === "none") return true; // no se relee este campo
  if (kept == null) return false;
  const a = String(intended), b = String(kept);
  if (verify === "digits") return a.replace(/\D/g, "") === b.replace(/\D/g, "");
  if (verify === "upper") return a.toUpperCase() === b.toUpperCase();
  if (verify === "normalized") {
    const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
    return norm(a) === norm(b);
  }
  return a === b;
}

function sameText(a, b) {
  const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  return norm(a) === norm(b);
}
