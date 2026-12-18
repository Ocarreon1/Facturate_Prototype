// Segundo portal simulado: uno "genérico" típico de comercio pequeño.
// Sirve para demostrar el arco completo: comercio DESCONOCIDO → explorar → receta
// → ensayo → aprobación → promoción → envío sin IA. Su forma coincide con la receta
// genérica que produce el explorador (#rfc, #ticket, #facturar).

export function createGenericPortal(options = {}) {
  const state = { page: "inicio", fields: {}, captchaRequired: Boolean(options.captcha), humanDone: false, generated: false };
  const textFor = () => {
    if (state.page === "resultado") return state.generated ? "Factura generada correctamente. Folio F-778812" : "No fue posible facturar";
    return "Portal de facturación\nDatos del receptor\nRFC\nNúmero de ticket\nFacturar" + (state.captchaRequired ? "\nCAPTCHA" : "");
  };
  const browser = {
    async goto(url) { if (!/tiendax|comercio-generico|tienda/i.test(url) && !/localhost/.test(url)) { /* se permite cualquiera en simulación genérica */ } state.page = "inicio"; },
    async exists() { return false; },
    async waitFor() { /* síncrono-en-memoria */ },
    async fill(selector, value) { state.fields[selector.replace("#", "")] = String(value); },
    async readInput(selector) { return state.fields[selector.replace("#", "")] ?? ""; },
    async solveCaptcha() { return !state.captchaRequired || state.humanDone; },
    async liveURL() { return "https://live.browserless.io/generico"; },
    async click(selector) {
      if (selector === "#facturar") {
        if (!state.fields.ticket) { state.generated = false; state.page = "resultado"; return; }
        state.generated = true; state.page = "resultado";
      }
    },
    async readStored() { return ""; },
    async readText() { return textFor(); },
    async chooseOption() { return null; },
    async isChecked() { return true; },
  };
  return { browser, state, resolveCaptchaByPerson() { state.humanDone = true; } };
}
