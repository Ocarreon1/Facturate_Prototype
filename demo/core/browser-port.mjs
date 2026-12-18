// Factúrate · puerto de navegador — implementación "portal simulado" (sin red).
//
// Es el MISMO contrato que usará Browserless en producción (open/goto/fill/click/
// readText/.../solveCaptcha/liveURL). Aquí simula un portal de facturación genérico
// con su comportamiento típico: aviso inicial, RFC + CAPTCHA, datos guardados,
// ticket de 22 dígitos, uso de CFDI, casillas, #enviar que consulta Y factura.
// NO decide nada: solo obedece y responde como el portal.

export function createSimulatedPortal(options = {}) {
  const state = {
    page: "inicio",
    captchaOk: options.captchaSolvable !== false,
    humanResolvedCaptcha: false,
    stored: { nombre: options.storedName ?? "PERSONA DE PRUEBA", cp: options.storedCp ?? "01000" },
    fields: {},
    useList: ["Adquisición de mercancias", "Gastos en general", "Sin efectos fiscales"],
    chosenUse: null,
    checked: { "facturar-todo": true },
    invoiceGenerated: false,
    captchaChallengeSeen: false,
  };

  const textFor = () => {
    if (state.page === "ticket") return "PASO 2 Facturar Ticket\nTicket\nUSO CFDI\nEnviar Correo\nFacturar todos los artículos\nEnviar";
    if (state.page === "resultado") return state.invoiceGenerated ? "Se ha generado la factura con el número de transacción 900123" : "Estimado cliente, su solicitud está siendo atendida";
    if (state.page === "datos") return "Datos fiscales\nRazón social\nCódigo postal";
    return "Portal de facturación (sintético)\nAviso de privacidad\nRFC\nCAPTCHA\nBuscar";
  };

  const browser = {
    async goto(url) {
      if (!/example\.invalid/.test(url)) throw new Error("Dominio fuera de allowedHosts");
      state.page = "inicio";
      state.captchaChallengeSeen = true;
    },
    async exists(selector) { return selector === ".aviso-confirm" ? state.page === "inicio" : selector in state.fields || selector === "#ticket" || selector === "#enviar" || selector === "#rfc"; },
    async waitFor(cond) {
      if (cond?.text) {
        if (cond.text === "Datos fiscales" && state.page === "inicio" && (state.captchaOk || state.humanResolvedCaptcha)) state.page = "datos";
        if (cond.text === "Facturar Ticket" && state.page === "datos") state.page = "ticket";
      }
    },
    async fill(selector, value) {
      if (selector === "#rfc") state.fields.rfc = String(value).toUpperCase().replace(/\s/g, "");
      else if (selector === "#ticket") state.fields.ticket = String(value).replace(/\D/g, "").slice(0, 22);
      else state.fields[selector] = value;
    },
    async readInput(selector) { return state.fields[selector.replace("#", "")] ?? state.fields[selector] ?? ""; },
    async solveCaptcha() {
      if (state.captchaOk) return true;
      return state.humanResolvedCaptcha;
    },
    async liveURL() { return "https://live.browserless.io/session-simulada"; },
    async click(selector) {
      if (selector === ".aviso-confirm") { state.noticeDismissed = true; return; }
      if (selector === "#buscar") { if (state.captchaOk || state.humanResolvedCaptcha) state.page = "datos"; return; }
      if (selector === "#siguiente") { state.page = "ticket"; return; }
      if (selector === "#enviar") {
        if (!state.fields.ticket || state.fields.ticket.length !== 22) { state.invoiceGenerated = false; state.lastError = "Ticket no facturable"; return; }
        state.invoiceGenerated = true;
        state.page = "resultado";
        return;
      }
    },
    async readStored(selector, join) {
      if (join) return join.map(k => state.stored[k]).filter(Boolean).join(" ");
      return state.stored[selector];
    },
    async readText() { return textFor(); },
    async chooseOption(open, options, label) {
      const hit = state.useList.find(o => o.toLowerCase() === String(label).toLowerCase()) || state.useList.find(o => o.toLowerCase().includes(String(label).toLowerCase()));
      if (!hit) return null;
      state.chosenUse = hit; return hit;
    },
    async isChecked(selector) { return Boolean(state.checked[selector.replace("#", "")]); },
  };

  return { browser, state, resolveCaptchaByPerson() { state.humanResolvedCaptcha = true; } };
}

/**
 * Implementación "real" con Browserless (documental en esta demo).
 * La misma interfaz; se activa con BROWSERLESS_TOKEN. No se ejecuta aquí.
 */
export function createBrowserlessPortal(token) {
  const call = async (op, args) => {
    // En producción: POST a /function (Puppeteer) o MCP; una llamada por fase, no por comando.
    throw new Error("Browserless real no configurado en la demo (falta token/servicio).");
  };
  const browser = new Proxy({}, { get: (_, op) => (a, b) => call(op, [a, b]) });
  return { browser };
}