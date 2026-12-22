// Factúrate · orquestador del bucle completo (la "línea de montaje").
// read → resolve → (A: ejecutar | B: explorar+proponer) → ensayo → aprobación → promoción → envío.
// Todo el estado vive en memoria/JSON; en producción en D1. La lógica es la misma.

import { RecipeStore, demoSeed } from "./store.mjs";
import { resolveMerchant } from "./resolver.mjs";
import { computeValues, runRecipe } from "./executor.mjs";
import { readTicket, explorePortal } from "./ai-roles.mjs";
import { readTicketReal, discoverAndProposeRecipe, createBrowserlessRealPort, createSessionDiscovery, repairRecipeReal, repairAfterManualVerify } from "./real-adapters.mjs";
import { decodeQr } from "./qr-decode.mjs";
import { runRecipeReal } from "./executor-real.mjs";
import { BrowserlessSession } from "./browserless-session.mjs";
import { validateRecipe, promotionStatus, recordRehearsal, recordApproval, demoteOnFailure, digestRecipe, mode, checkDeadline, injectFinalStep } from "./engine.mjs";
import { createSimulatedPortal } from "./browser-port.mjs";
import { createGenericPortal } from "./generic-portal.mjs";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export class Orchestrator {
  constructor({ env = {}, portalFactory, logFile } = {}) {
    this.env = env;
    this.logFile = logFile || null;
    // Si no se inyecta fábrica, se elige el portal simulado según el comercio.
    this.portalFactory = portalFactory || ((opts = {}) => (opts.kind === "generic" ? createGenericPortal(opts) : createSimulatedPortal(opts)));
    this.store = new RecipeStore({ file: env.RECIPES_FILE || undefined }).seed([demoSeed()]);
    this.jobs = new Map();
    this.events = [];
  }

  _portalFor(ticket, opts = {}) {
    const host = String(ticket?.portalUrl || "");
    const kind = host.includes("facturacion.example.invalid") ? "simulado" : "generic";
    return this.portalFactory({ kind, ...opts });
  }

  threshold() { return mode(this.env); }

  /**
   * Claves del trabajo en curso (BYOK): si el usuario trajo sus propias claves
   * (Anthropic + Browserless) pisan las del servidor. Nunca se loguean.
   */
  _envFor(job) {
    const k = job?.keys || {};
    return {
      ...this.env,
      ANTHROPIC_API_KEY: k.anthropic || this.env.ANTHROPIC_API_KEY,
      BROWSERLESS_TOKEN: k.browserless || this.env.BROWSERLESS_TOKEN,
    };
  }

  /** Crea y arranca un trabajo desde un "ticket" de la demo. */
  async start(ticketInput) {
    const job = { id: rid(), ticketInput, state: "recibido", steps: [], recipeId: null, ticket: null, profile: null, path: null, createdAt: nowIso() };
    this.jobs.set(job.id, job);
    this._ev(job, "recibido", "Ticket recibido.");
    await this._run(job);
    return this.publicJob(job);
  }

  /**
   * Ruta REAL, genérica (opción A): foto → leer (Anthropic) → descubrir el portal (Browserless,
   * SOLO LECTURA/navegación) → Sonnet 5 propone la receta → queda PENDIENTE DE CONFIRMACIÓN.
   * No llena campos ni envía. Nada se ejecuta hasta que el backend confirme la ruta propuesta.
   */
  /** Crea el trabajo y lo ARRANCA en segundo plano; devuelve el job (estado inicial) de inmediato.
   *  El cliente debe hacer polling de /api/job hasta que salga de "recibido"/"analizando". */
  async startReal({ bytes, mime, profile, readModel, exploreModel, keys }) {
    const job = { id: rid(), ticketInput: { profile, real: true, bytes, mime, readModel, exploreModel }, keys: keys || null, state: "recibido", steps: [], recipeId: null, ticket: null, profile, path: null, createdAt: nowIso() };
    this.jobs.set(job.id, job);
    this._ev(job, "recibido", "Ticket recibido (foto real).");
    // arranca en segundo plano; no se espera aqu�
    Promise.resolve().then(() => this._runReal(job, { bytes, mime, profile, readModel, exploreModel })).catch((e) => { job.state = "error"; this._ev(job, "error", e?.message || "error"); });
    return this.publicJob(job);
  }

  async _runReal(job, { bytes, mime, profile, readModel, exploreModel }) {
    job.state = "analizando";
    this._ev(job, "lectura", "Analizando ticket (IA)�");
    try {
      const read = await readTicketReal({ bytes, mime, env: this._envFor(job), model: readModel || this.env.ANTHROPIC_READ_MODEL });
      job.ticket = read.fields;
      // Sucursal / código de tienda vienen directamente del esquema estructurado del lector (sin regex).
      if (!job.ticket.branch) {
        job.ticket.branch = read.fields.branchName || read.fields.storeCode || "";
      }
      this._ev(job, "lectura", `Leído por ${read.model}. Emisor: ${read.fields.merchant || "?"}; portal: ${read.fields.portalUrl || "ninguno"}.`);
      if (read.fields.clientDataFound) this._ev(job, "lectura", `Propiedad de datos: hay datos fiscales de cliente en el ticket; NO se usan.`);
      const manual = detectManualChannel(read.fields);
      if (manual) { job.state = "canal_manual"; job.manual = manual; this._ev(job, "resolucion", manual.instructions); return this.publicJob(job); }
      if (!read.fields.portalUrl) { const qr = decodeQr(bytes, mime); const fromText = String(read.fields.receiptText || "").match(/(?:https?:\/\/|www\.)\S+/i); if (qr && /^https?:\/\//i.test(String(qr))) { read.fields.portalUrl = String(qr).trim(); job.ticket.portalUrl = read.fields.portalUrl; this._ev(job, "lectura", "Portal detectado por QR del ticket."); } else if (fromText) { read.fields.portalUrl = (/^https?:\/\//i.test(fromText[0]) ? "" : "https://") + fromText[0].replace(/[.,;]+$/, "").trim(); job.ticket.portalUrl = read.fields.portalUrl; this._ev(job, "lectura", "Portal tomado del texto del ticket."); } else { this._ev(job, "lectura", "Sin URL: ni lector, ni QR, ni texto dieron liga (mime " + (mime || "?") + ")."); } }
      if (!read.fields.portalUrl) { job.state = "necesita_datos"; this._ev(job, "resolucion", "El ticket no trae liga de facturación electrónica."); return this.publicJob(job); }
      if (!this._envFor(job).BROWSERLESS_TOKEN) { job.state = "sin_navegador"; this._ev(job, "resolucion", "Falta BROWSERLESS_TOKEN (escríbela en «Tu configuración» o en el entorno del servidor)."); return this.publicJob(job); }

      // ── ROUTER: ¿hace falta Sonnet? ──────────────────────────────────────────
      // 1) RESOLUCIÓN (sin IA, determinista): ¿hay receta conocida para este comercio?
      const res = resolveMerchant(read.fields, this.env, this.store.all());
      job.match = { matched: res.matched, why: res.why || [], score: res.score };
      // 2) Hay receta CONFIABLE (trusted) → NO se llama a Sonnet: se ensaya directo con la receta
      //    conocida (ruta A). Solo si esa receta FALLA se escalará a Sonnet (ver `_rehearseRealKnown`
      //    → `escalateToDiscovery`). 3) Sin receta, o en borrador (no confiable) → Sonnet.
      if (res.matched && res.trusted) {
        job.recipeId = res.recipeId;
        this._ev(job, "resolucion", `Receta conocida y promovida (${res.recipeId}) → se ejecuta SIN Sonnet (ruta A).`);
        return this._rehearseRealKnown(job, { recipe: res.recipe, ticket: read.fields, profile, readModel, exploreModel });
      }
      if (res.matched && !res.trusted) {
        job.recipeId = res.recipeId;
        this._ev(job, "resolucion", `Receta conocida en estado ${res.recipe?.status || "draft"}; no se confía aún → se explora con Sonnet para refrescarla (ruta B).`);
      } else {
        this._ev(job, "resolucion", "No hay receta para este comercio → exploración con Sonnet (ruta B).");
      }
      return this._discoverReal(job, { read: read.fields, profile, readModel, exploreModel });
    } catch (e) { job.state = "error"; this._ev(job, "error", e.message); return this.publicJob(job); }
  }

  /** Descubrimiento real (Sonnet + Browserless) y propuesta de receta. Ruta B. */
  async _discoverReal(job, { read, profile, exploreModel }) {
    try {
      let url = read.portalUrl; if (!/^https?:/.test(url)) url = "https://" + url;
      // DESCUBRIMIENTO EN UNA SESIÓN VIVA: un solo navegador para todo el recorrido (no se recarga
      // entre turnos). Así el estado de UI que NO vive en la URL (un panel/diálogo abierto por un
      // click, p.ej. 'información de tu ticket') sobrevive. Antes: /function → navegador nuevo por
      // turno → el panel se perdía → "CAMPOS_FORMULARIO vacío".
      let session;
      try { session = await this._startSession(job); } catch (e) { this._ev(job, "portal", `No se pudo abrir la sesión: ${e.message}`); session = null; }
      let st;
      let disc;
      if (session) {
        const sd = createSessionDiscovery(session);
        try { st = await sd.nav.state(url); } catch (e) { job.state = "portal_error"; this._ev(job, "portal", `No se pudo abrir el portal: ${e.message}`); return this.publicJob(job); }
        this._ev(job, "portal", `Abierto: ${st.url} (campos visibles: ${st.inputs}).`);
        disc = await discoverAndProposeRecipe({ nav: sd.nav, runSession: sd.runSession, entryUrl: st.url, ticket: read, profile, env: this._envFor(job), model: exploreModel || this.env.ANTHROPIC_EXPLORE_MODEL });
      } else {
        // Sin sesión (p.ej. sin token) → camino viejo por /function.
        const port = createBrowserlessRealPort({ token: this._envFor(job).BROWSERLESS_TOKEN, env: this._envFor(job) });
        try { st = await port.nav.state(url); } catch (e) { job.state = "portal_error"; this._ev(job, "portal", `No se pudo abrir el portal: ${e.message}`); return this.publicJob(job); }
        this._ev(job, "portal", `Abierto: ${st.url} (campos visibles: ${st.inputs}).`);
        disc = await discoverAndProposeRecipe({ nav: port.nav, runSession: port.runSession, entryUrl: st.url, ticket: read, profile, env: this._envFor(job), model: exploreModel || this.env.ANTHROPIC_EXPLORE_MODEL });
      }
      job.discoveryPath = disc.path; job.discoverySteps = disc.steps;
      this._ev(job, "descubrimiento", `Recorrido: ${disc.path.join(" → ")}`);
      for (const a of disc.steps) this._ev(job, "descubrimiento", `Acción: ${a.op} ${a.selector || a.text || a.url || ""}${a.value ? " = " + a.value : ""}`);
      // La sesión de descubrimiento ya no se necesita (la persona tarda en confirmar y el plan
      // tope es 2 min). Se cierra; el ensayo abrirá una nueva.
      await this._closeSession(job);

      if (!disc.recipe) {
        // Muro o give_up (no se pudo proponer receta): nunca muere en sin_receta; pasa a revisión humana.
        const cause = disc.wall || "give_up";
        job.state = "requiere_revision_humana";
        job.clientMessage = disc.wall
          ? "Encontramos tu ticket y dimos el primer paso; hay un tramo que estamos revisando. Te avisamos."
          : "Encontramos tu ticket, pero necesitamos revisar el portal manualmente. Te avisamos.";
        job.internalAlert = { needsLookInto: true, at: nowIso(), reason: disc.notes, lastUrl: disc.path?.at(-1) || null, cause };
        this._ev(job, "fallback", `${disc.wall ? `Muro en el descubrimiento (${disc.wall})` : "Explorador cedió (give_up)"}: "${disc.notes}". Cliente informado + alerta interna.`);
        return this.publicJob(job);
      }
      const check = validateRecipe(disc.recipe);
      this._ev(job, "exploracion", `Receta propuesta por ${disc.model}: ${disc.recipe.id} v${disc.recipe.version}. Validez: ${check.ok ? "sí" : check.errors.join("; ")}.`);
      if (check.ok) {
        this.store.put(disc.recipe); job.recipeId = disc.recipe.id;
        job.proposed = { recipeId: disc.recipe.id, digest: digestRecipe(disc.recipe), path: disc.path };
        job.state = "propuesta_pendiente_confirmar";
        this._ev(job, "confirmacion", "PENDIENTE DE CONFIRMACIÓN (backend). La ruta y la receta propuestas no se ejecutan hasta que un responsable confirme.");
      } else job.state = "rechazada";
      return this.publicJob(job);
    } catch (e) { job.state = "error"; this._ev(job, "error", e.message); return this.publicJob(job); }
  }

  /** Acción de backend: un responsable confirma la ruta propuesta. Hasta entonces no se ejecuta. */
  async confirmProposedPath(jobId, { by = "responsable" } = {}) {
    const job = this.jobs.get(jobId); if (!job) throw new Error("Trabajo no encontrado.");
    if (job.state !== "propuesta_pendiente_confirmar") throw new Error("No hay propuesta pendiente de confirmar.");
    const recipe = this.store.get(job.recipeId);
    const digest = digestRecipe(recipe);
    if (digest !== job.proposed.digest) throw new Error("La receta cambió desde la propuesta; hay que re-confirmar.");
    this._ev(job, "confirmacion", `${by} confirmó la ruta propuesta y la receta ${recipe.id} (${digest}).`);
    job.confirmedBy = { by, at: nowIso(), digest };
    // La confirmación habilita ejecutar en ENSAYO (aún no emite). El ensayo lo pide la persona aparte.
    job.state = "confirmada";
    return this.publicJob(job);
  }

  /**
   * RUTA A (sin Sonnet): hay una receta CONFIABLE (trusted). Se ejecuta directamente con ella.
   * Si FALLA (el portal cambió, un selector ya no existe, resultado incierto…), se DEGRADA la
   * receta y se ESCALA a Sonnet (descubrimiento) en el mismo trabajo: "si un intento falla,
   * se llama a Sonnet, aunque la receta fuera conocida".
   * Éxito → queda en `ensayada` como cualquier ensayo.
   */
  async _rehearseRealKnown(job, { recipe, ticket, profile, readModel, exploreModel }) {
    try {
      if (this._deadlineRefusal(job, recipe)) return this.publicJob(job);
      job.profile = profile;
      const cv = computeValues(recipe, ticket, profile || {});
      if (cv.missing.length) {
        job.state = "necesita_datos";
        this._ev(job, "valores", `Faltan para el portal: ${cv.missing.join(", ")}.`);
        return this.publicJob(job);
      }
      cv.values.profile = profile || {};
      job.values = cv.values;

      await this._startSession(job);
      const out = await this._runPhase(job, { recipe, mode: "rehearse", startIndex: 0 });
      this._ev(job, "ensayo", `Ensayo (ruta A, sin Sonnet): ${out.status} — ${out.message || ""}`);

      if (out.status === "needs_captcha") return this._afterPhase(job, out, { mode: "rehearse" });
      if (out.status === "needs_human") return this._afterPhase(job, out, { mode: "rehearse" });
      if (out.status === "ready") return this._afterPhase(job, out, { mode: "rehearse" });

      // FALLÓ la receta conocida → degradar y escalar a Sonnet.
      const failed = this.store.get(job.recipeId) || recipe;
      this.store.put(demoteOnFailure(failed, { at: nowIso(), reason: `Ensayo con receta conocida falló: ${out.status}` }));
      this._ev(job, "resolucion", `La receta conocida falló (${out.status}: ${out.message}). Se degrada y se ESCALA a Sonnet (descubrimiento).`);
      await this._closeSession(job);
      return await this._discoverReal(job, { read: ticket, profile, readModel, exploreModel });
    } catch (e) {
      job.state = "error"; this._ev(job, "error", e.message); return this.publicJob(job);
    }
  }

  /** ENSAYO real: llena el portal real y se detiene antes del clic final (no emite).
   *  Si el ensayo llega a una PÁGINA SIGUIENTE (p. ej. tras "BUSCAR TICKET"), re-descubre en
   *  solo lectura esa página y EXTIENDE la receta con sus pasos (multipágina), dentro del presupuesto.
   *  CAPTCHA = PASO HUMANO: si la receta trae un `human_captcha`, la sesión se PAUSA en ese punto
   *  (state "needs_captcha"), se entrega un enlace en vivo de ESA pestaña y `resumeCaptcha` sigue
   *  desde el paso siguiente en la MISMA sesión. */
  async rehearseReal(jobId) {
    const job = this.jobs.get(jobId); if (!job) throw new Error("Trabajo no encontrado.");
    if (!job.confirmedBy) throw new Error("Falta confirmación del backend antes de ensayar.");
    const recipe = this.store.get(job.recipeId);
    if (this._deadlineRefusal(job, recipe)) return this.publicJob(job);
    const { values, missing } = computeValues(recipe, job.ticket, job.profile || {});
    if (missing.length) { job.state = "necesita_datos"; this._ev(job, "valores", `Faltan para el portal: ${missing.join(", ")}.`); return this.publicJob(job); }
    values.profile = job.profile || {};
    job.values = values;

    await this._startSession(job);
    const out = await this._runPhase(job, { recipe, mode: "rehearse", startIndex: 0 });
    this._ev(job, "ensayo", `Ensayo: ${out.status} — ${out.message || ""}`);
    return this._afterPhase(job, out, { mode: "rehearse" });
  }

  /** ENVÍO real: UN clic final, después solo lectura. Requiere confirmación + receta promovida. */
  async submitReal(jobId) {
    const job = this.jobs.get(jobId); if (!job) throw new Error("Trabajo no encontrado.");
    if (!job.confirmedBy) throw new Error("Falta confirmación del backend. No se envía.");
    const recipe = this.store.get(job.recipeId);
    if (recipe.status !== "trusted") throw new Error("La receta no está promovida (3 ensayos + 3 aprobaciones en producción). No se permite envío real.");
    if (this._deadlineRefusal(job, recipe)) return this.publicJob(job);
    const { values } = computeValues(recipe, job.ticket, job.profile || {});
    values.profile = job.profile || {};
    job.values = values;
    job.submissionReservedAt = nowIso();
    this._ev(job, "envio", "Envío reservado (no se repetirá). Un clic final; después solo lectura.");
    await this._startSession(job);
    const out = await this._runPhase(job, { recipe, mode: "submit", startIndex: 0 });
    job.submission = out;
    if (out.status === "needs_captcha") {
      // El envío quedó en pausa humana ANTES del clic final (no se emitió nada).
      job.state = "needs_captcha"; job.mode = "submit";
      job.captcha = { liveUrl: out.liveUrl || null, expiresAt: out.expiresAt || null, hint: out.pendingCaptcha?.hint || "CAPTCHA", url: out.pendingCaptcha?.url || "" };
      this._ev(job, "captcha", `CAPTCHA en el envío: la persona lo resuelve en la sesión en vivo (${out.liveUrl || "sin enlace"}). No se emitió nada.`);
      return this.publicJob(job);
    }
    if (out.status === "needs_human") {
      // El envío quedó en una puerta humana ANTES del clic final (no se emitió nada).
      job.state = "needs_human"; job.mode = "submit";
      job.gate = { type: out.gateType || "captcha", message: out.gateMessage || out.message || "", value: out.gateValue ?? null, selector: out.gateSelector ?? null, liveUrl: out.liveUrl || null, expiresAt: out.expiresAt || null, stepIndex: out.stepIndex };
      job.pausedStepIndex = out.stepIndex;
      this._ev(job, "puerta", `${gateLabel(out.gateType || "captcha")} en el envío: la persona lo resuelve en la sesión en vivo (${out.liveUrl || "sin enlace"}). No se emitió nada.`);
      return this.publicJob(job);
    }
    this._finalizeSubmission(job, out);
    await this._closeSession(job);
    return this.publicJob(job);
  }

  // ── sesión viva + pausa CAPTCHA (una por trabajo) ───────────────────────────────
  /** Rechazo pre-vuelo por fecha: si el ticket está fuera de la ventana facturable, no se abre el navegador. */
  _deadlineRefusal(job, recipe) {
    const dl = checkDeadline(recipe, job.ticket);
    if (dl.allowed) return false;
    job.state = "fuera_de_ventana";
    this._ev(job, "valores", `Fuera de la ventana de facturación: ${dl.reason}`);
    return true;
  }

  async _startSession(job) {
    if (job.session) return job.session;
    const s = new BrowserlessSession({ token: this._envFor(job).BROWSERLESS_TOKEN, timeoutMs: this.env.BROWSERLESS_SESSION_TIMEOUT_MS || undefined });
    await s.start();
    await s.attach();
    job.session = s;
    return s;
  }
  async _closeSession(job) {
    if (job.session) { try { await job.session.close(); } catch {} job.session = null; }
  }
  /** Corre una fase de la receta en la sesión viva. `startIndex` = dónde reanudar (tras un CAPTCHA). */
  async _runPhase(job, { recipe, mode, startIndex }) {
    const session = job.session;
    const { outcome } = await runRecipeReal({ recipe, values: job.values, mode, session, startIndex, ticket: job.ticket });
    return outcome;
  }
  /**
   * Se llama con el outcome de una fase. Si PEDIR CAPTCHA → deja el trabajo en "needs_captcha"
   * con `liveUrl` para la MISMA pestaña. Si terminó bien → ensayo/resultado normal.
   */
  async _afterPhase(job, out, { mode }) {
    const recipe = this.store.get(job.recipeId);
    if (out.status === "needs_captcha") {
      job.state = "needs_captcha"; job.mode = mode;
      job.captcha = { liveUrl: out.liveUrl || null, expiresAt: out.expiresAt || null, hint: out.pendingCaptcha?.hint || "CAPTCHA", url: out.pendingCaptcha?.url || "", stepIndex: out.stepIndex };
      job.pausedStepIndex = out.stepIndex;
      // Conservar el log de lo que el ejecutor hizo ANTES de pausar (el UI lo muestra).
      job.rehearsal = { ...(job.rehearsal || {}), status: out.status, message: out.message, log: out.log || [], url: out.url || null, mismatches: out.mismatches || [] };
      this._ev(job, "captcha", `CAPTCHA: pausa humana. La persona lo resuelve en la sesión en vivo (${out.liveUrl || "sin enlace"}); después "Ya lo resolví" reanuda la MISMA sesión en el paso ${out.stepIndex + 1}. No se emitió nada.`);
      return this.publicJob(job);
    }
    if (out.status === "needs_human") {
      job.state = "needs_human"; job.mode = mode;
      job.gate = { type: out.gateType || "captcha", message: out.gateMessage || out.message || "", value: out.gateValue ?? null, selector: out.gateSelector ?? null, liveUrl: out.liveUrl || null, expiresAt: out.expiresAt || null, stepIndex: out.stepIndex };
      job.pausedStepIndex = out.stepIndex;
      job.captcha = null;
      // Conservar el log de lo que el ejecutor hizo ANTES de pausar (el UI lo muestra).
      job.rehearsal = { ...(job.rehearsal || {}), status: out.status, message: out.message, log: out.log || [], url: out.url || null, mismatches: out.mismatches || [] };
      this._ev(job, "puerta", `${gateLabel(out.gateType || "captcha")}: pausa humana. La persona lo resuelve en la sesión en vivo (${out.liveUrl || "sin enlace"}); después "Ya lo hice" reanuda la MISMA sesión en el paso ${out.stepIndex + 1}. No se emitió nada.`);
      return this.publicJob(job);
    }
    job.captcha = null;
    job.rehearsal = out;

    // ¿Llegó a una página siguiente? (el ensayo terminó en "ready" sin final y la URL cambió)
    const hasFinal = recipe.steps.some(s => s.op === "final");
    const landedUrl = out.url || out.readBackUrl;
    if (mode === "rehearse" && !hasFinal && out.status === "ready" && landedUrl && landedUrl !== recipe.entryUrl) {
      this._ev(job, "ensayo", `El ensayo llegó a una página siguiente: ${landedUrl}. Descubriendo (solo lectura) para extender la receta.`);
      try {
        // Usar la MISMA sesión viva si existe (conserva el estado que no vive en la URL).
        const port = job.session ? createSessionDiscovery(job.session) : createBrowserlessRealPort({ token: this._envFor(job).BROWSERLESS_TOKEN, env: this._envFor(job) });
        const disc = await discoverAndProposeRecipe({ nav: port.nav, runSession: port.runSession, entryUrl: landedUrl, ticket: job.ticket, profile: job.profile, env: this._envFor(job), model: this.env.ANTHROPIC_EXPLORE_MODEL });
        this._ev(job, "descubrimiento", `Página 2 recorrida: ${disc.path.join(" → ")}`);
        // Si la página 2 trae un CAPTCHA, el explorador lo habrá marcado con human_captcha en su receta.
        if (disc.recipe && disc.recipe.steps.some(s => s.op !== "goto")) {
          const extended = injectFinalStep(extendRecipe(recipe, disc.recipe, landedUrl));
          const v = validateRecipe(extended);
          if (v.ok) { this.store.put(extended); recipe = this.store.get(recipe.id); this._ev(job, "exploracion", `Receta extendida a página 2 (${extended.steps.length} pasos).`); }
          else this._ev(job, "exploracion", `Extensión inválida: ${v.errors.join("; ")}`);
        } else this._ev(job, "exploracion", `No se pudo extender la página 2: ${disc.notes || "sin propuesta"}`);
      } catch (e) { this._ev(job, "exploracion", `Extensión falló: ${e.message}`); }
    }

    if (mode === "rehearse") {
      // FALLO del ensayo → se ESCALA a Sonnet una vez (descubrimiento) si todavía no se escaló
      // en este trabajo. Si ya se escaló (evita bucles), se cae a revisión humana.
      const failed = out.status !== "ready" && out.status !== "needs_captcha";
      if (failed && !job.escalated) {
        job.escalated = true;
        this._ev(job, "ensayo", `Ensayo falló (${out.status}: ${out.message}). Se intenta REPARAR con Sonnet (error incluido).`);
        await this._closeSession(job);
        try {
          const repaired = await repairRecipeReal({ recipe, error: out, env: this._envFor(job) });
          const v = validateRecipe(repaired);
          if (v.ok) {
            this.store.put(repaired);
            this._ev(job, "ensayo", `Receta reparada por Sonnet (${repaired.id} v${repaired.version}). Re-ensayando.`);
            return await this._rehearseRealKnown(job, { recipe: repaired, ticket: job.ticket, profile: job.profile, readModel: null, exploreModel: this.env.ANTHROPIC_EXPLORE_MODEL });
          }
          this._ev(job, "ensayo", `Reparación inválida: ${v.errors.join("; ")}. Se cae a re-descubrimiento.`);
        } catch (e) {
          this._ev(job, "ensayo", `Reparación falló: ${e.message}. Se cae a re-descubrimiento.`);
        }
        return await this._discoverReal(job, { read: job.ticket, profile: job.profile, exploreModel: this.env.ANTHROPIC_EXPLORE_MODEL });
      }
      if (out.status === "ready") return await this._promoteAndSubmit(job, recipe, out, out.stepIndex ?? 0);
      job.state = "ensayada";
      this._ev(job, "ensayo", `Ensayo real: ${out.status} — ${out.message}${(out.mismatches || []).length ? " · desajustes: " + out.mismatches.map(m => m.selector).join(", ") : ""}`);
      if (out.status === "uncertain") {
        job.state = "requiere_revision_humana";
        const partial = Boolean(recipe.steps.some(s => s.op === "fill") && (out.log || []).some(l => l.status === "ok"));
        job.clientMessage = partial ? "Encontramos tu ticket y dimos el primer paso; falta un tramo que estamos revisando. Te avisamos." : "Recibimos tu solicitud; la estamos revisando. Te avisamos.";
        job.internalAlert = { needsLookInto: true, at: nowIso(), reason: out.message, recipeId: recipe.id, lastUrl: out.url || null };
        this._ev(job, "fallback", `Revisión humana requerida. Cliente: "${job.clientMessage}". Alerta interna: alerta creada.`);
      }
    }
    await this._closeSession(job);
    return this.publicJob(job);
  }

  /**
   * La persona dice "ya lo hice". Reanuda la MISMA sesión desde el paso SIGUIENTE a la puerta
   * humana que pausó (captcha | login | bot_check | manual_field), para CUALQUIER tipo de puerta.
   * Sigue el ensayo o el envío según `job.mode`.
   */
  async resumeHuman(jobId, { by = "persona" } = {}) {
    const job = this.jobs.get(jobId); if (!job) throw new Error("Trabajo no encontrado.");
    if (job.state !== "needs_human" && job.state !== "needs_captcha") throw new Error("Este trabajo no está esperando una puerta humana.");
    if (!job.session) throw new Error("La sesión en vivo se perdió; hay que re-ensayar desde cero.");
    const recipe = this.store.get(job.recipeId);
    const start = (job.pausedStepIndex ?? -1) + 1;
    const type = job.gate?.type || (job.state === "needs_captcha" ? "captcha" : "login");
    this._ev(job, "puerta", `${by} dijo "ya lo hice" (${gateLabel(type)}). Reanudando la misma sesión en el paso ${start + 1}/${recipe.steps.length} (${job.mode}).`);
    job.gate = null; job.captcha = null; job.state = job.mode === "submit" ? "enviando" : "ensayando";

    // ¿La receta era PARCIAL (la puerta era el último paso real; sólo queda el `result`)?
    // Entonces no hay "lo de después" en la receta: hay que APRENDERLO sobre la página actual de
    // la sesión (la persona acaba de pasar la puerta). No ejecutamos el `result` (daría un
    // "incierto" falso, porque aún no hay clic final ni señal de éxito).
    const remaining = recipe.steps.slice(start);
    const partialRecipe = remaining.every(s => s.op === "result");
    let out;
    if (partialRecipe) {
      out = { status: "ready", finalAttempted: false, mismatches: [], log: [], url: null };
      try { out.url = await job.session.evaluate("location.href"); } catch {}
      this._ev(job, "puerta", `Receta parcial: la puerta era el último paso. La sesión quedó en ${out.url || "(url desconocida)"}; aprendiendo lo que sigue.`);
    } else {
      out = await this._runPhase(job, { recipe, mode: job.mode, startIndex: start });
    }

    if (job.mode === "submit") {
      job.submission = out;
      if (out.status === "needs_captcha") return this._afterPhase(job, out, { mode: "submit" });
      if (out.status === "needs_human") return this._afterPhase(job, out, { mode: "submit" });
      this._finalizeSubmission(job, out);
      await this._closeSession(job);
      return this.publicJob(job);
    }

    // ensayo
    job.rehearsal = out;
    if (out.status === "needs_captcha") return this._afterPhase(job, out, { mode: "rehearse" });
    if (out.status === "needs_human") return this._afterPhase(job, out, { mode: "rehearse" });

    // TRAS LA PUERTA: aprender lo que sigue (extender la receta) si aún no tenía `final`.
    // Se descubre en la MISMA sesión viva: la persona ACABA de pasar la puerta ahí, así que
    // esta pestaña trae el estado (cookie/página) ya pasada — un navegador nuevo volvería a pedirla.
    let currentRecipe = recipe;
    const hasFinal = currentRecipe.steps.some(s => s.op === "final");
    if (!hasFinal && out.url) {
      this._ev(job, "puerta", `Tras la puerta la sesión quedó en ${out.url}. Descubriendo (solo lectura) para completar la receta.`);
      try {
        const port = job.session ? createSessionDiscovery(job.session) : createBrowserlessRealPort({ token: this._envFor(job).BROWSERLESS_TOKEN, env: this._envFor(job) });
        const disc = await discoverAndProposeRecipe({ nav: port.nav, runSession: port.runSession, entryUrl: out.url, ticket: job.ticket, profile: job.profile, env: this._envFor(job), model: this.env.ANTHROPIC_EXPLORE_MODEL });
        this._ev(job, "descubrimiento", `Continuación recorrida: ${disc.path.join(" → ")}`);
        if (disc.recipe && disc.recipe.steps.some(s => s.op !== "goto")) {
          const extended = injectFinalStep(extendRecipe(currentRecipe, disc.recipe, out.url), true);
          const v = validateRecipe(extended);
          if (v.ok) { this.store.put(extended); currentRecipe = this.store.get(currentRecipe.id); this._ev(job, "exploracion", `Receta extendida tras la puerta (${extended.steps.length} pasos): ${extended.steps.map(s => s.op).join("→")}`); }
          else this._ev(job, "exploracion", `Extensión inválida: ${v.errors.join("; ")}`);
        } else this._ev(job, "exploracion", `No se pudo extender tras la puerta: ${disc.notes || "sin propuesta"}`);
      } catch (e) { this._ev(job, "exploracion", `Extensión tras puerta falló: ${e.message}`); }
    }

    return await this._promoteAndSubmit(job, currentRecipe, out, start);
  }

  /** Alias histórico: la persona dice "ya lo resolví" tras un CAPTCHA. Delega en resumeHuman. */
  async resumeCaptcha(jobId, { by = "persona" } = {}) {
    const job = this.jobs.get(jobId); if (!job) throw new Error("Trabajo no encontrado.");
    if (job.state !== "needs_captcha") throw new Error("Este trabajo no está esperando un CAPTCHA.");
    return this.resumeHuman(jobId, { by });
  }

  async autoResumeIfCleared(jobId) {
    const job = this.jobs.get(jobId);
    if (!job || (job.state !== "needs_human" && job.state !== "needs_captcha")) return false;
    if (!job.session) return false;
    const type = job.gate?.type || (job.state === "needs_captcha" ? "captcha" : "bot_check");
    if (type !== "bot_check" && type !== "captcha") return false;
    const cleared = await job.session.detectGateCleared(type).catch(() => false);
    if (!cleared) return false;
    await this.resumeHuman(jobId, { by: "auto-detect" });
    return true;
  }

  async _run(job) {
    const ticketInput = job.ticketInput;
    // 1) LECTURA (IA por ticket)
    const reading = await readTicket({ file: { demoFields: ticketInput.fields }, env: this.env });
    job.ticket = reading.fields;
    if (reading.missing.length) {
      job.state = "necesita_datos";
      this._ev(job, "lectura", `Faltan datos del ticket: ${reading.missing.join(", ")}.`);
      return;
    }
    this._ev(job, "lectura", `Leído por ${reading.model}.`);

    // 1b) ¿El ticket pide factura SIN portal electrónico (WhatsApp / teléfono)?
    const manual = detectManualChannel(ticketInput.fields);
    if (manual) {
      job.state = "canal_manual";
      job.manual = manual;
      this._ev(job, "resolucion", `Este comercio no factura en línea. Canal: ${manual.kind} ${manual.target}. Salida asistida: la persona envía sus datos por ese canal.`);
      return;
    }

    // 2) RESOLUCIÓN (sin IA)
    const res = resolveMerchant(reading.fields, this.env, this.store.all());
    job.match = { matched: res.matched, why: res.why || [], score: res.score };
    if (!res.matched) {
      job.path = "B";
      this._ev(job, "resolucion", "No hay receta para este comercio → exploración.");
      return this._explore(job, ticketInput.profile);
    }
    job.recipeId = res.recipeId;
    job.profile = ticketInput.profile;
    if (res.trusted) { job.path = "A"; this._ev(job, "resolucion", "Receta promovida → ejecución sin IA (ruta A)."); return this._rehearse(job, "A"); }
    job.path = "B";
    this._ev(job, "resolucion", res.reason);
    // Ya hay una receta en borrador: se usa la existente para ensayar/promover.
    return this._rehearse(job, "B");
  }

  async _explore(job, profile) {
    const portal = this._portalFor(job.ticket, { captchaSolvable: true });
    const exploration = await explorePortal({ browser: portal.browser, ticket: job.ticket, profile, env: this.env });
    const check = validateRecipe(exploration.recipe);
    if (!check.ok) {
      job.state = "rechazada";
      this._ev(job, "exploracion", `La receta propuesta NO es válida: ${check.errors.join("; ")}`);
      return;
    }
    this._ev(job, "exploracion", `Receta propuesta por ${exploration.model}: ${exploration.recipe.id} v${exploration.recipe.version}.`);
    this.store.put(exploration.recipe);
    job.recipeId = exploration.recipe.id;
    job.profile = profile;
    return this._rehearse(job, "B");
  }

  async _rehearse(job, path) {
    const recipe = this.store.get(job.recipeId);
    if (!recipe) { job.state = "sin_receta"; return; }
    const { values, missing } = computeValues(recipe, job.ticket, job.profile || {});
    if (missing.length) { job.state = "necesita_datos"; this._ev(job, "valores", `Faltan para el portal: ${missing.join(", ")}.`); return; }
    values.profile = job.profile || {};
    job.values = values;

    const portal = this._portalFor(job.ticket, { captchaSolvable: job.ticketInput.captchaSolvable !== false });
    const out = await runRecipe({ recipe, values, mode: "rehearse", browser: portal.browser });
    job.rehearsal = out;

    if (out.status === "needs_human" || out.status === "needs_registration") {
      job.state = out.status === "needs_human" ? "requiere_persona" : "requiere_registro";
      job.gate = out.signals.find(s => s.kind === "need_human") || { reason: out.status };
      this._ev(job, "ensayo", `Puerta: ${job.gate.reason}. Se pide ayuda a la persona (misma sesión).`);
      return;
    }

    const clean = out.status === "ready" && out.mismatches.length === 0;
    const updated = recordRehearsal(recipe, { clean, at: nowIso() });
    this.store.put(updated);
    this._ev(job, "ensayo", clean ? "Ensayo limpio: todo capturado y verificado; falta solo el clic final (no se dio)." : `Ensayo con desajustes: ${out.mismatches.map(m => m.selector).join(", ")}.`);

    const promo = promotionStatus(updated, this.env);
    job.promotion = promo;
    if (promo.eligible) {
      // Marca promovida (simula aprobaciones ya registradas si el umbral se cumple en prueba).
      await this._maybeAutoApprove(job);
    } else {
      job.state = "listo_para_aprobar";
      this._ev(job, "promocion", `Evidencia: ${promo.cleanRehearsals}/${promo.threshold.cleanRehearsals} ensayos, ${promo.approvals}/${promo.threshold.approvals} aprobaciones (modo ${this.threshold()}).`);
    }
  }

  /** El humano resuelve la puerta (CAPTCHA/registro) y continúa la misma sesión: se re-ensaya. */
  async resolveGate(jobId, { by = "persona" } = {}) {
    const job = this.jobs.get(jobId); if (!job) throw new Error("Trabajo no encontrado.");
    this._ev(job, "puerta", `La persona resolvió la puerta (${by}). Se reanuda el ensayo en la misma sesión.`);
    job.gate = null;
    // El portal ahora deja pasar al haberse resuelto el CAPTCHA por la persona.
    const recipe = this.store.get(job.recipeId);
    const portal = this._portalFor(job.ticket, { captchaSolvable: true });
    portal.resolveCaptchaByPerson();
    const out = await runRecipe({ recipe, values: job.values, mode: "rehearse", browser: portal.browser });
    job.rehearsal = out;
    const clean = out.status === "ready" && out.mismatches.length === 0;
    const updated = recordRehearsal(recipe, { clean, at: nowIso() });
    this.store.put(updated);
    this._ev(job, "ensayo", clean ? "Ensayo limpio tras la ayuda." : "El ensayo sigue con desajustes.");
    job.promotion = promotionStatus(updated, this.env);
    if (job.promotion.eligible) await this._maybeAutoApprove(job);
    else { job.state = "listo_para_aprobar"; }
    return this.publicJob(job);
  }

  /** Aprobación humana sobre la versión exacta (digest). */
  async approve(jobId, { by = "revisor" } = {}) {
    const job = this.jobs.get(jobId); if (!job) throw new Error("Trabajo no encontrado.");
    const recipe = this.store.get(job.recipeId);
    const digest = digestRecipe(recipe);
    const approved = recordApproval(recipe, { by, digest, at: nowIso() });
    this.store.put(approved);
    this._ev(job, "aprobacion", `${by} aprobó la receta ${approved.id} v${approved.version} (${digest}).`);
    const promo = promotionStatus(approved, this.env);
    job.promotion = promo;
    if (promo.eligible) {
      const trusted = { ...approved, status: "trusted" };
      this.store.put(trusted);
      this._ev(job, "promocion", `Receta PROMOVIDA (${promo.cleanRehearsals} ensayos, ${promo.approvals} aprobaciones). Los próximos tickets usan ruta A sin IA.`);
      job.state = "promovida";
    } else {
      job.state = "listo_para_aprobar";
      this._ev(job, "promocion", promo.reason ? promo.reason : `Aún no: ${promo.cleanRehearsals}/${promo.threshold.cleanRehearsals} ensayos, ${promo.approvals}/${promo.threshold.approvals} aprobaciones.`);
    }
    return this.publicJob(job);
  }

  async _promoteAndSubmit(job, recipe, out, startIndex = 0) {
    const cv = computeValues(recipe, job.ticket, job.profile || {});
    if (!cv.missing.length) { cv.values.profile = job.profile || {}; job.values = cv.values; }
    const clean = out.status === "ready" && (out.mismatches || []).length === 0;
    const updated = recordRehearsal(recipe, { clean, at: nowIso() });
    this.store.put(updated);
    const promo = promotionStatus(updated, this.env);
    job.promotion = promo;
    if (promo.eligible) {
      const trusted = { ...updated, status: "trusted" };
      this.store.put(trusted);
      this._ev(job, "promocion", "Receta PROMOVIDA automaticamente (sin aprobacion). Enviando en la MISMA sesion...");
      job.state = "promovida";
      try {
        const sub = await this._runPhase(job, { recipe: trusted, mode: "submit", startIndex });
        job.submission = sub;
        if (sub.status === "needs_human" || sub.status === "needs_captcha") { job.state = sub.status; job.mode = "submit"; this._ev(job, "puerta", "Puerta en el envío (misma sesión): la persona la resuelve y se reanuda."); }
        else if (sub.status === "submitted" || sub.status === "uncertain") { this._finalizeSubmission(job, sub); }
        else {
          job.state = "detenida";
          this._ev(job, "envio", "Envío falló: " + sub.message + ". Se intenta reparar la receta.");
          try {
            const repaired = await repairRecipeReal({ recipe: trusted, error: sub, env: this._envFor(job) });
            const v = validateRecipe(repaired);
            if (v.ok) {
              this.store.put(repaired);
              this._ev(job, "envio", "Receta reparada. Re-intentando el envío...");
              const sub2 = await this._runPhase(job, { recipe: repaired, mode: "submit", startIndex });
              job.submission = sub2;
              if (sub2.status === "needs_captcha" || sub2.status === "needs_human") { job.state = sub2.status; job.mode = "submit"; this._ev(job, "puerta", "Puerta en el envío reparado: la persona la resuelve y se reanuda."); }
              else if (sub2.status === "submitted" || sub2.status === "uncertain") { this._finalizeSubmission(job, sub2); }
              else { job.state = "detenida"; this._ev(job, "envio", "Envío detenido (tras reparar): " + sub2.status + " — " + (sub2.message || "")); }
            } else { this._ev(job, "envio", "Reparación inválida: " + v.errors.join("; ")); }
          } catch (e2) { this._ev(job, "envio", "Reparación falló: " + e2.message); }
        }
      } catch (e) { this._ev(job, "envio", "Envio automatico fallo: " + e.message); }
      await this._closeSession(job);
      return this.publicJob(job);
    }
    job.state = "ensayada";
    this._ev(job, "ensayo", clean ? "Ensayo real limpio." : "Ensayo real: " + out.status + " — " + (out.message || "desajustes"));
    this._ev(job, "promocion", promo.reason || ("Aun no: " + promo.cleanRehearsals + "/" + promo.threshold.cleanRehearsals + " ensayos."));
    await this._closeSession(job);
    return this.publicJob(job);
  }

  async _maybeAutoApprove(job) {
    job.state = "listo_para_aprobar";
    this._ev(job, "promocion", "Ensayos suficientes. Falta aprobación humana para promover.");
  }

  /** Envío real (solo si la receta está promovida). Reserva antes; un clic; luego solo lectura. */
  async submit(jobId) {
    const job = this.jobs.get(jobId); if (!job) throw new Error("Trabajo no encontrado.");
    const recipe = this.store.get(job.recipeId);
    const promo = promotionStatus(recipe, this.env);
    if (!(recipe.status === "trusted" && promo.eligible)) throw new Error("La receta no está promovida: no se permite envío real.");
    job.submissionReservedAt = nowIso();
    this._ev(job, "envio", "Envío reservado (no se repetirá). Un clic final; después solo lectura.");
    const portal = this._portalFor(job.ticket, { captchaSolvable: true });
    const out = await runRecipe({ recipe, values: job.values, mode: "submit", browser: portal.browser });
    job.submission = out;
    if (out.status === "submitted") {
      job.state = "enviada";
      const r = this.store.get(job.recipeId); r.evidence.successCount = (r.evidence.successCount || 0) + 1; this.store.put(r);
      this._ev(job, "envio", `Solicitud enviada (ref: ${out.reference}). El portal confirmó.`);
    } else if (out.status === "uncertain") {
      job.state = "incierta";
      const demoted = demoteOnFailure(this.store.get(job.recipeId), { at: nowIso(), reason: "Resultado incierto" });
      this.store.put(demoted);
      this._ev(job, "envio", "Resultado incierto: NO se reintenta. Receta degradada a draft.");
    } else {
      job.state = "detenida";
      const demoted = demoteOnFailure(this.store.get(job.recipeId), { at: nowIso(), reason: out.message });
      this.store.put(demoted);
      this._ev(job, "envio", `Envío detenido: ${out.message}. Receta degradada.`);
    }
    return this.publicJob(job);
  }

  /**
   * Después del clic final, en vez de dar por terminado el envío, se pide a la persona que
   * VERIFIQUE en su correo si la factura llegó (el motor no puede ver el buzón). Enviado o
   * incierto → "pending_verification" (Sí/No). Cualquier otro → "detenida".
   */
  _finalizeSubmission(job, out) {
    job.submission = out;
    if (out.status === "submitted" || out.status === "uncertain") {
      job.state = "pending_verification";
      this._ev(job, "envio", out.status === "submitted"
        ? `Solicitud enviada (${out.message}). ¿Llegó la factura a tu correo?`
        : "Resultado incierto (no se vio confirmación). ¿Llegó la factura a tu correo?");
    } else {
      job.state = "detenida";
      this._ev(job, "envio", `Envío detenido: ${out.status} — ${out.message}`);
    }
  }

  /**
   * Verificación humana del envío (Sí/No). "Sí" → enviada (y se cuenta como éxito). "No" → se
   * degrada la receta y se devuelve el feedback a Sonnet (repairAfterManualVerify) para corregir
   * el paso `final` o la señal de éxito, y se deja en "confirmada" para re-ensayar.
   */
  async verifySubmission(jobId, { arrived, by = "persona" } = {}) {
    const job = this.jobs.get(jobId); if (!job) throw new Error("Trabajo no encontrado.");
    if (job.state !== "pending_verification") throw new Error("Este trabajo no está esperando verificación del envío.");
    job.verification = { arrived: Boolean(arrived), by, at: nowIso() };
    if (arrived) {
      job.state = "enviada";
      const recipe = this.store.get(job.recipeId);
      if (recipe) {
        const r = { ...recipe, evidence: { ...(recipe.evidence || {}), successCount: (recipe.evidence?.successCount || 0) + 1 } };
        this.store.put(r);
      }
      this._ev(job, "envio", `${by} confirmó que la factura SÍ llegó. Envío verificado (no se reintenta).`);
      return this.publicJob(job);
    }
    const recipe = this.store.get(job.recipeId);
    if (recipe) this.store.put(demoteOnFailure(recipe, { at: nowIso(), reason: "La factura no llegó (verificación humana)." }));
    this._ev(job, "envio", `${by} confirmó que la factura NO llegó. Se corrige la receta con Sonnet (feedback).`);
    try {
      const repaired = await repairAfterManualVerify({ recipe, outcome: job.submission, env: this._envFor(job) });
      const v = validateRecipe(repaired);
      if (v.ok) {
        this.store.put(repaired);
        job.recipeId = repaired.id;
        job.state = "confirmada";
        this._ev(job, "envio", `Receta corregida por Sonnet (${repaired.id}). Vuelve a ensayar para re-promover y re-enviar.`);
      } else {
        job.state = "requiere_revision_humana";
        job.clientMessage = "Recibimos tu solicitud, pero hubo un problema con la emisión. Lo estamos revisando; te avisamos.";
        job.internalAlert = { needsLookInto: true, at: nowIso(), reason: "Reparación tras verificación inválida: " + v.errors.join("; "), recipeId: recipe?.id || null };
        this._ev(job, "fallback", `Reparación tras verificación inválida: ${v.errors.join("; ")}.`);
      }
    } catch (e) {
      job.state = "requiere_revision_humana";
      job.clientMessage = "Recibimos tu solicitud, pero hubo un problema con la emisión. Lo estamos revisando; te avisamos.";
      job.internalAlert = { needsLookInto: true, at: nowIso(), reason: "Reparación tras verificación falló: " + e.message, recipeId: recipe?.id || null };
      this._ev(job, "fallback", `Reparación tras verificación falló: ${e.message}.`);
    }
    return this.publicJob(job);
  }

  publicJob(job) {
    const recipe = job.recipeId ? this.store.get(job.recipeId) : null;
    return {
      id: job.id, state: job.state, path: job.path,
      manual: job.manual || null,
      clientMessage: job.clientMessage || null,
      internalAlert: job.internalAlert || null,
      discoveryPath: job.discoveryPath || null,
      proposed: job.proposed || null,
      confirmedBy: job.confirmedBy || null,
      recipeId: job.recipeId, recipeStatus: recipe?.status, recipeVersion: recipe?.version,
      promotion: job.promotion || (recipe ? promotionStatus(recipe, this.env) : null),
      match: job.match, gate: job.gate || null,
      captcha: job.captcha || null,
      steps: (job.submission?.log?.length ? job.submission.log : (job.rehearsal?.log || [])).slice(-40),
      result: job.rehearsal ? { status: job.rehearsal.status, message: job.rehearsal.message, mismatches: job.rehearsal.mismatches } : null,
      submission: job.submission ? { status: job.submission.status, message: job.submission.message, reference: job.submission.reference } : null,
      verification: job.verification || null,
      events: this.events.filter(e => e.jobId === job.id),
      threshold: this.threshold(),
    };
  }

  publicStore() {
    return this.store.all().map(r => ({
      id: r.id, version: r.version, status: r.status, name: r.name,
      steps: r.steps.length, gates: r.gates, evidence: r.evidence,
      promotion: promotionStatus(r, this.env), verified: r.verified, digest: digestRecipe(r),
    }));
  }

  /** Cola de revisión humana: trabajos que quedaron en muro/fallback (con alerta interna). */
  reviewList() {
    return [...this.jobs.values()].filter(j => j.internalAlert || j.state === "requiere_revision_humana" || j.state === "canal_manual")
      .map(j => ({ id: j.id, state: j.state, clientMessage: j.clientMessage || null, internalAlert: j.internalAlert || null, recipeId: j.recipeId || null, manual: j.manual || null }))
      .reverse();
  }

  /** Reintenta desde un muro: vuelve a arrancar el descubrimiento desde la foto (un nuevo intento). */
  async retryFromWall(jobId) {
    const job = this.jobs.get(jobId); if (!job) throw new Error("Trabajo no encontrado.");
    const ti = job.ticketInput || {};
    if (!ti.bytes) throw new Error("Este trabajo no guarda la foto para reintentar (re-súbela).");
    job.state = "recibido"; job.internalAlert = null; job.clientMessage = null; job.recipeId = null; job.proposed = null;
    this._ev(job, "reintento", "Reintento manual desde revisión humana.");
    Promise.resolve().then(() => this._runReal(job, ti)).catch(e => { job.state = "error"; this._ev(job, "error", e?.message || "error"); });
    return this.publicJob(job);
  }

  _ev(job, stage, message) {
    const e = { at: nowIso(), jobId: job.id, stage, message };
    this.events.push(e);
    if (this.logFile) appendJsonl(this.logFile, e);
    console.log(`[facturate] ${e.jobId} ${stage}: ${message}`);
  }
}

function rid() { return "job_" + Math.random().toString(36).slice(2, 10); }
function nowIso() { return new Date().toISOString(); }

/** Traza durable de intentos: una línea JSON por evento (best-effort; nunca rompe el flujo). */
function appendJsonl(file, obj) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, JSON.stringify(obj) + "\n");
  } catch { /* el log nunca debe tumbar el trabajo */ }
}

function gateLabel(type) {
  return { captcha: "CAPTCHA", login: "Login", bot_check: "Verificación anti-bot", manual_field: "Campo manual" }[type] || "Puerta humana";
}

function stepKeys(s) {
  if (!s) return [];
  if (s.op === "fill" || s.op === "selectOption") {
    const out = [];
    if (s.selector) out.push("sel:" + s.selector);
    const v = String(s.op === "selectOption" ? (s.label ?? s.value ?? "") : (s.value ?? ""));
    const m = v.match(/\{\{\s*([^}]+?)\s*\}\}/);
    if (m) out.push("field:" + m[1].trim());
    return out;
  }
  if (s.op === "clickText") return s.text ? ["text:" + s.text] : [];
  if (s.op === "click") return s.selector ? ["sel:" + s.selector] : [];
  return [];
}

/**
 * Extiende la receta con los pasos de una pagina siguiente (sin duplicar goto inicial ni result final).
 * DEDUPE: si la extension RE-APRENDE un paso que ya estaba antes (mismo CONTROL o mismo CAMPO),
 * se queda SOLO con el nuevo (se elimina el viejo del tramo previo).
 */
function extendRecipe(recipe, page2, landedUrl) {
  const gateKey = (s) => { if (!s) return null; if (s.op === "human_captcha" || s.op === "captcha") return "captcha"; if (s.op === "human_gate") return s.type || "captcha"; return null; };
  const p2steps = (page2.steps || []).filter(s => s.op !== "goto" && s.op !== "result");
  const baseGateKeys = new Set((recipe.steps || []).map(gateKey).filter(Boolean));
  const p2filtered = p2steps.filter(s => !(gateKey(s) && baseGateKeys.has(gateKey(s))));
  let base = (recipe.steps || []).filter((s, i, arr) => !(s.op === "result" && i === arr.length - 1));
  const p2keys = new Set();
  for (const s of p2filtered) for (const k of stepKeys(s)) p2keys.add(k);
  if (p2keys.size) base = base.filter(s => !stepKeys(s).some(k => p2keys.has(k)));
  const fields = [...(recipe.fields || [])];
  for (const f of page2.fields || []) if (!fields.some(x => x.key === f.key)) fields.push(f);
  const signals = [...(recipe.signals || []), ...(page2.signals || []).filter(s => !(recipe.signals || []).some(x => x.match === s.match))];
  return {
    ...recipe,
    version: (recipe.version || 1) + 1,
    status: "draft",
    fields,
    steps: [...base, ...p2filtered, { op: "result", timeoutMs: 6000 }],
    signals,
    evidence: { ...(recipe.evidence || {}), cleanRehearsals: 0, mismatches: 0, approvals: [] },
    verified: { ...(recipe.verified || {}), what: [...((recipe.verified || {}).what || []), "Extendida a pagina 2 por descubrimiento"] },
  };
}

export const extendRecipeForTest = (recipe, page2, landedUrl) => extendRecipe(recipe, page2, landedUrl);

export function detectManualChannel(fields) {
  const text = String(fields?.receiptText || "");
  const phone = (text.match(/(?:\+?52\s*)?(?:\d[ .-]{0,2}){10,}/) || [])[0];
  const asksForData = /(env[ií]e|enviar|mande|mandar)[^.]{0,60}(datos|foto del ticket|su ticket)/i.test(text)
    || /factura[^.]{0,20}(al|a\s+el)\s*(n[uú]mero|whatsapp|\d)/i.test(text);
  if (!asksForData || !phone) return null;
  const target = phone.replace(/[ .-]/g, "");
  const sameDay = /factura al d[ií]a/i.test(text);
  return {
    kind: "whatsapp",
    target,
    sameDay,
    instructions: `Este comercio no tiene portal de facturación en línea: pide tus datos por WhatsApp al ${target}.${sameDay ? " Solo el mismo día." : ""}`,
    // Mensaje que la app podría preparar/enviar por WhatsApp (dato no fiscal de más).
    draft: `Hola, quiero facturar mi ticket. Datos: RFC {rfc}, {legalName}, CP {postalCode}, régimen {taxRegime}, uso {cfdiUse}. Adjunto foto del ticket.`,
  };
}

