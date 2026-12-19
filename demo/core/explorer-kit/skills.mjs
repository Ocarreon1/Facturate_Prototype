// Factúrate · explorer-kit · SKILLS (jugadas reutilizables del explorador).
// Cada skill es un "cómo se hace X" genérico + heurística de detección. Son DATOS (texto) que
// se meter al prompt, y `detect` (función pura) que el motor puede usar para pistas.
// Ninguna menciona un portal concreto.

export const SKILLS = [
  {
    id: "human_captcha",
    when: "La página muestra CUALQUIER CAPTCHA: una imagen de código ('Escriba el código…'), un 'no soy un robot' (reCAPTCHA), 'soy humano' (hCaptcha), 'verify you are human' (Turnstile), o cualquier verificación 'eres humano'. El motor lo CLASIFICA (detectCaptchaKind) y siempre lo trata como paso humano.",
    how: [
      "UN CAPTCHA ES UN PASO HUMANO (da igual el tipo: imagen de código, reCAPTCHA, hCaptcha o Turnstile), no un solucionador. NO se resuelve: NO uses ninguna acción de resolver, NO intentes leer el código, NO adivines.",
      "NO declares wall por un CAPTCHA. En su lugar, inserta el marcador human_captcha en el punto EXACTO del flujo donde aparece (después de los pasos que llegan a esa pantalla).",
      "Al marcar human_captcha, el DESCUBRIMIENTO TERMINA AHÍ: la sesión se queda en la página del CAPTCHA y NO puedes ver las pantallas siguientes. NO sigas intentando avanzar (no des clics a 'Continuar'/'Buscar' después del CAPTCHA) — eso acabaría en un muro. Devuelve decision='propose' con la receta PARCIAL: los pasos que YA ejecutaste + el step human_captcha.",
      "Pistas opcionales (ayudan, no son obligatorias): hasta:{text:\"<texto que se verá cuando el CAPTCHA ya pasó>\"}, input:\"<selector del campo del código>\", image:\"<selector de la imagen>\", submit:\"<selector del botón de enviar>\". Si no los ves, déjalos vacíos.",
      "El motor pausará en ese paso, abrirá una sesión en vivo para que la persona resuelva el CAPTCHA y, al decir 'ya lo resolví', REANUDARÁ LA MISMA SESIÓN y aprenderá las pantallas que siguen (extenderá la receta). Tú no necesitas verlas ahora.",
      "Solo UN human_captcha por aparición del CAPTCHA. Si en el futuro el portal pide otro en otra pantalla, se añadirá en su punto.",
    ],
    detect: (s) => /captcha|robot|recaptcha|hcaptcha|turnstile|soy humano|no soy un robot|escriba el c[oó]digo/i.test([s?.alt, s?.cls, s?.aria, s?.ph, s?.name, s?.id].join(" ")),
  },
  {
    id: "dropdown",
    when: "Un campo es un combo/select/dropdown (no un <input> de texto). En CAMPOS_FORMULARIO aparece tipo select, role=combobox, aria-haspopup=listbox, o un contenedor con clase de combo (p.ej. dx-selectbox, mat-select).",
    how: [
      'Usa op:"selectOption" con selector = el "hint" del combo (p.ej. "#comboUsoCfdi") y value = el TEXTO VISIBLE de la opción que quieres (sin código; p.ej. "Gastos en general").',
      "NO uses fill sobre un combo, NO adivines el value interno de la opción.",
      "Para Uso de CFDI usa la descripción del perfil (lo que va después de '·', p.ej. 'Gastos en general'); para Régimen, la descripción (p.ej. 'Régimen Simplificado de Confianza').",
      "El motor abre el combo, espera a que la lista esté visible y elige la opción por coincidencia de palabras (ignora acentos/códigos).",
    ],
    detect: (h) => /combobox|selectbox|listbox|mat-select/i.test(String(h?.type || "") + " " + String(h?.cls || "")) || h?.tag === "select",
  },
  {
    id: "text-button",
    when: "Un botón/opción solo existe como texto o bloque clicable (sin id ni button real): p.ej. una sucursal, 'Continuar', 'Siguiente', 'Acceder', 'Buscar'. En el estado aparece en BLOQUES_CLICABLES o BOTONES.",
    how: [
      'Usa op:"clickText" con text = el TEXTO visible exacto (lo más distintivo posible).',
      "Si hay varias coincidencias, el motor elige la de texto más corto que lo incluye; sé específico en text.",
    ],
  },
  {
    id: "branch-picker",
    when: "La página lista sucursales/talleres/estaciones/servicios y debes elegir el del ticket antes de ver el formulario.",
    how: [
      "Elige la sucursal/opción que coincida con la del ticket (ticket.branch o merchant); evita la de 'tienda de souvenirs' u otras parecidas.",
      'Hazla con clickText por su texto visible (p.ej. "Veracruz Malecón (Restaurante)").',
    ],
  },
  {
    id: "search-ticket",
    when: "Hay un campo para identificar el ticket (referencia/folio/número) y un botón tipo 'Buscar ticket'/'Consultar'. Tras ello aparece la pantalla de datos fiscales.",
    how: [
      'Rellena el campo con el placeholder correcto (p.ej. value:"{{referencia}}"), luego clickText "BUSCAR TICKET"/"Consultar".',
      "Esto NO es el clic final; es avance. NO lo marques como final.",
    ],
  },
  {
    id: "fiscal-form",
    when: "La pantalla pide datos del receptor: RFC, razón social/nombre, correo, CP/domicilio, uso de CFDI, régimen fiscal.",
    how: [
      "Cada campo se llena con el placeholder de perfil correcto: {{rfc}}, {{legalName}}, {{email}}, {{postalCode}}, {{cfdiUse}}, {{taxRegime}}.",
      "Los combos (uso/régimen) van con selectOption; los textos con fill.",
      "Si hay casillas opcionales ya marcadas (p.ej. 'Facturar todos los artículos'), no las toques salvo que bloqueen.",
    ],
  },
  {
    id: "human_gate",
    when: "La página pide ALGO QUE SOLO UNA PERSONA puede hacer y que NO es un CAPTCHA: un login/cuenta, una verificación anti-bot (Cloudflare 'verifying you are human'), o un campo que la máquina no puede llenar/leer.",
    how: [
      'No es un muro: es una PUERTA HUMANA. Inserta un step op:"human_gate" en el punto exacto, con type="login" | "bot_check" | "manual_field".',
      'message: qué debe hacer la persona (claro y breve, p.ej. "Inicia sesión con tu cuenta del portal").',
      'manual_field: además lleva value="<el valor exacto a escribir>" (o el placeholder {{campo}} si el valor viene del ticket/perfil) y el selector del campo.',
      'Al marcarlo, el DESCUBRIMIENTO TERMINA AHÍ: devuelve decision="propose" con la receta PARCIAL (los pasos ejecutados + el human_gate). El motor pausará, abrirá la sesión en vivo y reanudará la MISMA sesión cuando la persona diga "ya lo hice".',
    ],
    detect: (s) => /login|password|contrase|bot.?check|turnstile|verify(ing)? you (are|'re) human|solo lectura|readonly/i.test([s?.alt, s?.cls, s?.aria, s?.ph, s?.name, s?.id].join(" ")),
  },
  {
    id: "wall",
    when: "No puedes avanzar por un BLOQUEO DURO: HTTP 403 / acceso denegado, un error del portal, o el portal caído. (Un CAPTCHA NO es un muro: es human_captcha. Un login, una verificación anti-bot o un campo que no puedes llenar tampoco son muros: son human_gate. Un formulario llenable NO es un muro.)",
    how: [
      'Responde decision="wall" con reason exacto (p.ej. "HTTP 403", "error del portal", "portal no disponible").',
      "No lo simules ni reintentes en bucle; el motor lo manda a revisión humana (fallback).",
    ],
  },
  {
    id: "give-up",
    when: "No hay portal de facturación alcanzable en lo que ves (p.ej. la página es marketing, no un formulario).",
    how: ["decision=\"give_up\" con reason."],
  },
  {
    id: "iframe-embed",
    when: "El formulario real vive en un iframe o en un subdominio del comercio (la URL cambia a otro host del mismo grupo).",
    how: [
      "Sigue el enlace/iframe del mismo comercio (goto del mismo grupo) y continúa ahí.",
      "Solo navega a hosts del mismo comercio; nunca a terceros (encuestas, redes).",
    ],
  },
];

/** Devuelve las skills como texto para el system prompt (las relevantes: todas, en forma de guía). */
export function skillsBlock() {
  return SKILLS.map(s => `■ ${s.id} — Cuándo: ${s.when}\n  Cómo:\n` + s.how.map(h => "   - " + h).join("\n")).join("\n");
}

/** Pistas de skills según los controles observados en una página (para el prompt o el motor). */
export function skillHints(state) {
  const hints = new Set();
  for (const h of (state?.fieldHints || [])) for (const s of SKILLS) if (s.detect && s.detect(h)) hints.add(s.id);
  if ((state?.clickables || []).length && !(state?.buttons || []).length) hints.add("text-button");
  return [...hints];
}
