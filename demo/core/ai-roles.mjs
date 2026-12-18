// Factúrate · roles de IA — lectura de ticket y exploración de portal.
//
// Contrato común: dos cadenas por rol (lectura barata / exploración fuerte),
// configurables por entorno, agnósticas al proveedor. Aquí se ofrecen STUBS
// deterministas que imitan la forma de la respuesta, para que el bucle corra
// sin claves. En producción: OpenAI Responses / Anthropic Messages.

/**
 * LECTOR (rol A). Devuelve valores TAL COMO están impresos + metadatos.
 * Cadena: [{provider,model}, ...]; fallback por transporte y escalamiento por calidad.
 */
export async function readTicket({ file, env }) {
  const chain = extractionChain(env);
  // Stub determinista: los "tickets" de la demo ya vienen como texto estructurado.
  const raw = file?.demoFields || {};
  const fields = {
    merchant: raw.merchant ?? null,
    merchantRfc: raw.merchantRfc ?? null,
    purchaseDate: raw.purchaseDate ?? null,
    total: raw.total ?? null,
    ticketNumber: raw.ticketNumber ?? null,
    folio: raw.folio ?? null,
    portalUrl: raw.portalUrl ?? null,
    cfdiUse: raw.cfdiUse ?? null,
  };
  const missing = ["merchant", "purchaseDate", "total"].filter(k => !fields[k]);
  return { fields, missing, chain, model: chain[0]?.model ?? "stub" };
}

export function extractionChain(env = {}) {
  const fromEnv = String(env.EXTRACTION_MODELS || "").split(",").map(s => s.trim()).filter(Boolean).map(s => {
    const [provider, ...rest] = s.split(":"); const model = rest.join(":");
    return (provider === "openai" || provider === "anthropic") && model ? { provider, model } : null;
  }).filter(Boolean);
  if (fromEnv.length) return fromEnv;
  return [{ provider: "stub", model: "reader-deterministic-v1" }];
}
export function explorationChain(env = {}) {
  const fromEnv = String(env.EXPLORATION_MODELS || "").split(",").map(s => s.trim()).filter(Boolean).map(s => {
    const [provider, ...rest] = s.split(":"); const model = rest.join(":");
    return (provider === "openai" || provider === "anthropic") && model ? { provider, model } : null;
  }).filter(Boolean);
  if (fromEnv.length) return fromEnv;
  return [{ provider: "stub", model: "explorer-deterministic-v1" }];
}

/**
 * EXPLORADOR (rol B). Recibe un puerto navegador y DEVUELVE UNA PROPUESTA DE RECETA.
 * Nunca da el clic final; solo observa y anota. En producción el modelo fuerte
 * conduce el navegador con visión y emite el JSON de receta.
 *
 * Stub: para un portal "desconocido" de la demo, deriva una receta a partir de
 * lo que el portal simulado expone. Reproduce la MISMA FORMA que daría la IA.
 */
export async function explorePortal({ browser, ticket, profile, env, learnFrom }) {
  const chain = explorationChain(env);
  // Simula que el agente recorre el portal y observa su estructura.
  const observed = await browser.goto(ticket.portalUrl).then(() => browser.readText()).catch(() => "");
  const host = new URL(ticket.portalUrl).hostname.toLowerCase().replace(/^www\./, "");
  const recipe = learnFrom
    ? structuredClone(learnFrom)              // "aprendió" de un portal gemelo ya conocido
    : buildGenericRecipe(host, ticket, observed);
  return {
    recipe,
    model: chain[0]?.model ?? "stub",
    chain,
    notes: [
      `El explorador observó ${host} y propuso una receta de ${recipe.steps.length} pasos.`,
      "La receta es DATO NO CONFIABLE: se valida en servidor antes de ejecutarse.",
      "El explorador no dio el clic final; la primera solicitud real requiere aprobación humana.",
    ],
  };
}

function buildGenericRecipe(host, ticket, observed) {
  // Receta genérica "aprendida": el agente infiere campos/portales típicos del texto.
  const id = host || "desconocido";
  return {
    id,
    version: 1,
    status: "draft",
    name: `Portal ${id} (aprendido)`,
    match: { hosts: [id], brands: [String(ticket.merchant || "")], issuerRfcs: [String(ticket.merchantRfc || "")] },
    entryUrl: ticket.portalUrl,
    allowedHosts: [id],
    fields: [
      { key: "rfc", portalLabel: "RFC", sources: [{ from: "profile", field: "rfc" }], transforms: ["upper", "trim"], required: true },
      { key: "ticket", portalLabel: "Ticket", sources: [{ from: "ticket", field: "ticketNumber" }], transforms: ["digits"], required: true },
    ],
    steps: [
      { op: "goto", url: ticket.portalUrl },
      { op: "fill", selector: "#rfc", value: "{{rfc}}", verify: "exact" },
      { op: "fill", selector: "#ticket", value: "{{ticket}}", verify: "digits" },
      { op: "final", selector: "#facturar" },
      { op: "result", timeoutMs: 6000 },
    ],
    signals: [
      { id: "ok", kind: "success", match: "factura generada", message: "Factura generada." },
      { id: "rej", kind: "rejected", match: "no facturable", message: "Ticket no facturable." },
    ],
    gates: { accountRequired: false, captcha: /captcha/i.test(observed), savedDataSource: false, singleClickEmits: false },
    evidence: { cleanRehearsals: 0, mismatches: 0, approvals: [], lastVerifiedAt: null, successCount: 0, failureCount: 0 },
    verified: { on: new Date().toISOString().slice(0, 10), what: ["Exploración automática"], notVerified: ["Clic final real", "Portal real de producción"] },
  };
}
