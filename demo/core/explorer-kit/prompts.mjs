// Factúrate · explorer-kit · PROMPTS + SCHEMAS del explorador (Sonnet 5).
// Ensambla el system prompt a partir de rules + skills, y define los JSON schemas.
import { rulesBlock } from "./rules.mjs";
import { skillsBlock, skillHints } from "./skills.mjs";

/** JSON schema del "decide" (por turno del explorador). Anthropic structured output (output_config.format). */
export function decideSchema(recipeSchema) {
  return {
    type: "object", additionalProperties: false,
    required: ["decision", "actions", "reason", "recipe"],
    properties: {
      decision: { type: "string", enum: ["continue", "propose", "give_up", "wall"] },
      actions: {
        type: "array",
        items: {
          type: "object", additionalProperties: false,
          required: ["op", "selector", "text", "value", "url"],
          properties: {
            op: { type: "string", enum: ["fill", "click", "clickText", "goto", "selectOption", "human_captcha", "human_gate"] },
            selector: { type: "string" }, text: { type: "string" }, value: { type: "string" }, url: { type: "string" },
            type: { type: "string" }, message: { type: "string" },
          },
        },
      },
      reason: { type: "string" },
      recipe: { anyOf: [{ type: "null" }, recipeSchema] },
    },
  };
}

/** JSON schema de la receta multipágina que produce el explorador. */
export function recipeSchema() {
  return {
    type: "object", additionalProperties: false,
    required: ["name", "fields", "steps", "signals", "gates", "notes"],
    properties: {
      name: { type: "string" },
      fields: {
        type: "array",
        items: {
          type: "object", additionalProperties: false,
          required: ["key", "portalLabel", "from", "ticketField", "required"],
          properties: {
            key: { type: "string" }, portalLabel: { type: "string" },
            from: { type: "string", enum: ["ticket", "profile"] }, ticketField: { type: "string" }, required: { type: "boolean" },
            pattern: { type: "string" },
            transforms: { type: "array", items: { type: "string" } },
            expectedRepresentation: {
              type: "object", additionalProperties: false,
              properties: {
                format: { type: "string" },
                allowedValues: { type: "array", items: { type: "string" } },
                
                widgetType: { type: "string" },
                readBack: { type: "string", enum: ["exact", "normalized", "none"] },
              },
            },
          },
        },
      },
      steps: {
        type: "array",
        items: {
          type: "object", additionalProperties: false,
          required: ["op", "selector", "valueOrLabel", "text"],
          properties: {
            op: { type: "string", enum: ["fill", "click", "clickText", "selectOption", "human_captcha", "human_gate", "final"] },
            selector: { type: "string" }, valueOrLabel: { type: "string" }, text: { type: "string" },
            type: { type: "string" }, message: { type: "string" }, value: { type: "string" },
          },
        },
      },
      signals: {
        type: "array",
        items: {
          type: "object", additionalProperties: false, required: ["kind", "match"],
          properties: { kind: { type: "string", enum: ["success", "pending", "rejected", "already_invoiced", "needs_registration"] }, match: { type: "string" } },
        },
      },
      gates: {
        type: "object", additionalProperties: false,
        required: ["accountRequired", "captcha", "savedDataSource", "singleClickEmits"],
        properties: { accountRequired: { type: "boolean" }, captcha: { type: "boolean" }, savedDataSource: { type: "boolean" }, singleClickEmits: { type: "boolean" } },
      },
      notes: { type: "string" },
    },
  };
}

/** System prompt completo del explorador (reglas + skills + formato de salida). */
export function explorerSystemPrompt({ available = [] } = {}) {
  return [
    rulesBlock(),
    "",
    "SKILLS (jugadas reutilizables):",
    skillsBlock(),
    "",
    "VISIÓN (captura de pantalla): en cada turno recibes el estado (texto + campos) y, cuando esté disponible, una CAPTURA DE PANTALLA (PNG) de la página. Úsala para entender el LAYOUT y leer lo que el innerText pierde; para emitir SELECTORES usa SIEMPRE el 'hint' de CAMPOS_FORMULARIO (nunca un selector sacado solo de la imagen).",
    "",
    "FORMATO DE SALIDA (JSON estricto, cada turno):",
    '  decision: "continue" (dame acciones para avanzar) | "propose" (entrego la recipe completa) | "wall" (no puedo avanzar) | "give_up" (no hay portal facturable).',
    '  actions: 0-4 acciones a ejecutar en ESTA sesión de navegador: {op:"fill"|"click"|"clickText"|"selectOption"|"goto"|"human_captcha"|"human_gate", selector?, text?, value?, url?, type?, message?}.',
    '    Para un CAPTCHA usa {op:"human_captcha", text:"<texto que se ve cuando YA pasó>", selector:"<campo del código o \'\'>", value:"<imagen o \'\'>"}. Es una marca en la receta: el motor pausa y la persona lo resuelve en vivo. NO intentes resolverlo.',
    '    Para una PUERTA HUMANA (login/cuenta, verificación anti-bot, o campo que no puedes llenar) usa {op:"human_gate", type:"login"|"bot_check"|"manual_field", message:"<qué debe hacer la persona>", value:"<valor exacto a escribir para manual_field, o \'\'>", selector:"<campo o \'\'>"}. El motor pausa y la persona lo resuelve en la MISMA sesión en vivo.',
    '  reason: por qué decides esto (breve).',
    '  recipe: solo cuando decision="propose"; si no, null.',
    "",
    "DATOS DISPONIBLES (placeholders que puedes usar en value): " + (available.join(", ") || "(ninguno)"),
    "TRANSFORMS de campo (usa estos nombres exactos; un sinonimo como uppercase se normaliza a upper): trim, upper, lower, digits, stripLeadingZeros, collapseSpaces, amount, date:dd/mm/yyyy, date:yyyy-mm-dd, date:dd/mm/yy, time, time:hh:mm, time:hh:mm:ss, maxLen:N, padStart:N, catalog:usoCFDI|regimenFiscal|formaPago.",
  ].join("\n");
}

/** Texto del estado de la página que ve el explorador (lo que observa). */
export function stateText(s, ticket) {
  const hints = skillHints(s);
  return `URL actual: ${s.url}${s.screenshotBase64 ? " · CAPTURA adjunta (PNG): úsala para layout/lectura; el selector sale del 'hint'" : " · sin captura (solo texto)"}\nCampos visibles: ${s.inputs}\n\nTEXTO:\n"""\n${String(s.text || "").slice(0, 2200)}\n"""\n\n` +
    `BOTONES: ${JSON.stringify((s.buttons || []).slice(0, 12))}\n` +
    `BLOQUES_CLICABLES: ${JSON.stringify((s.clickables || []).slice(0, 15))}\n` +
    `CAMPOS_FORMULARIO (usa el "hint" como selector): ${JSON.stringify((s.fieldHints || []).slice(0, 12))}\n` +
    `IFRAMES: ${JSON.stringify((s.frames || []).slice(0, 6))}\n` +
    `ENLACES: ${JSON.stringify((s.links || []).slice(0, 10))}` +
    (hints.length ? `\nPISTAS DE SKILLS para esta página: ${hints.join(", ")}` : "") +
    `\n\n¿Cómo avanzamos? (comercio del ticket: ${ticket?.merchant || ""} | sucursal: ${ticket?.branch || ""})`;
}
