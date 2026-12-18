# Factúrate — arquitectura objetivo (propuesta)

**Para quién:** Diego. Este documento propone, no implementa. Ningún archivo de código del repositorio se modifica aquí; las propuestas se describen y, cuando aplica, se señala qué pieza existente se conserva, se extiende o se reemplaza.

**Qué resuelve la propuesta:** convertir Factúrate de «una automatización que funciona en algunos portales que conocemos» a «un motor general que aprende portales y tiende a cero intervenciones de IA por factura». La promesa que se busca es concreta (la «promesa»):

> Para cualquier comercio donde exista facturación en línea **y el ticket siga vigente el día de la solicitud**, dado (a) el ticket y (b) el perfil fiscal, un sistema general pide la factura — y **solo pide ayuda a la persona cuando aparece una puerta que exige a una persona**: crear cuenta, contraseña, MFA, un CAPTCHA que no se pudo resolver, o un dato guardado en el portal que no coincide.

Es una herramienta general con **curva de aprendizaje por sitio**, no una colección de scrapers hechos a mano.

---

## 0. Invariante transversal: propiedad de los datos (emisor vs receptór)

Antes que nada, una regla que se aplica a **todas** las capas. Hay exactamente dos orígenes y **no se mezclan**:

| Dato | Dueño | Fuente ÚNICA válida | Nunca de |
| --- | --- | --- | --- |
| RFC, razón social legal, domicilio, CP, régimen, correo del **cliente/receptor** | Cliente | **CSF / perfil fiscal** | el ticket |
| Nombre comercial, RFC, sucursal y domicilio del **negocio/emisor** | Negocio | **ticket** | el perfil |
| Datos de la compra (total, fecha, número de ticket, uso CFDI) | Neutros | ticket / decisión de la persona | — |

Un campo con nombre ambiguo (p. ej. «rfc») **debe declarar de quién es**. El incumplimiento se **detecta y se rechaza** en el servidor, no se deja a la buena voluntad del modelo:

- **Lector:** clasifica cada dato por dueño; si el ticket muestra datos fiscales del cliente, los reporta pero **no los devuelve** como campos usables.
- **Explorador:** cada campo de la receta declara `from: profile` (cliente) o `from: ticket` (negocio).
- **Motor (`validateRecipe`):** rechaza cualquier receta que origine identidad del receptor desde el ticket.

> Origen de la regla: en la prueba real con un ticket **Steren**, el lector tomó el RFC `EPO041006MH5` (del EMISOR) como si fuera un dato de la solicitud. Si hubiera seguido, la factura habría salido a nombre del propio comercio o rechazada por autofacturación. Está cubierto por `demo/test/ownership.test.mjs`.

---

## 1. La idea central: separar lo que varía de lo que no
El error a evitar es mezclar tres tipos de conocimiento en un solo flujo (y, hoy, en archivos TypeScript escritos a mano). La arquitectura los separa:

| Tipo | ¿Varía? | Naturaleza | Dónde vive |
| --- | --- | --- | --- |
| Conocimiento **por comercio** | Mucho, sin límite | URL, campos, transformaciones, mensajes de éxito/rechazo, puertas (CAPTCHA, registro, cuenta guardada, un clic que factura), plazo | **Receta (dato)** versionada |
| Conocimiento **por ticket** | Poco, acotado | Número de ticket, fecha, total, folio, estación, etc. Son los *valores* | **Contexto de ejecución**, no código |
| **Proceso universal** | No varía | «observar → decidir con lo sabido → llenar → releer cada campo → detenerse antes del único clic → pedir ayuda si hay puerta → un clic → confirmar con texto del portal» | **Un solo motor genérico** |

Si el proceso universal es **un solo motor**, entonces el conocimiento por comercio se vuelve **dato que el sistema acumula** en vez de **código que una persona escribe**. Esa es la diferencia entre «tenemos un scraper de McDonald's y otro de La Comer» y «aquí hay un portal, el motor observó y anotó lo que aprendió, y la próxima vez no necesita pensar».

---

## 2. El bucle de aprendizaje (vista de pájaro)

```
                   ┌───────────────────────────────────────────────┐
 ticket + perfil → │ 1. LECTURA  (IA; SIEMPRE por ticket)           │→ valores normalizados
                   └───────────────────────────────────────────────┘
                                    │
                   ┌───────────────────────────────────────────────┐
 identificar comercio→│ 2. RESOLUCIÓN / REGISTRO (sin IA)          │→ ¿hay receta para este sitio?
 y receta vigente    └───────────────────┬───────────────┬───────┘
                                           │ confiable      │ sin receta / confianza caída
                                           ▼                ▼
              ┌──────────────────────────────┐   ┌────────────────────────────────────┐
   RUTA A →   │ 3a. EJECUTOR DE RECETA        │   │ 3b. AGENTE DE EXPLORACIÓN (IA fuerte)│
   (sin IA)   │ determinista, 1 sesión de     │   │ visión + clics; PROPONE una receta   │
              │ navegador, esperas por        │   │ mientras recorre el portal           │
              │ condición                     │   └──────────────────┬─────────────────┘
              └──────────────┬───────────────┘                      │
                             │ resultado (éxito/puerta/rechazo)      │
                             ▼                                       ▼
              ┌──────────────────────────────────────────────────────────┐
              │ 4. ALMACÉN DE RECETAS                                     │
              │ versionadas por sitio, con evidencia, contadores y        │
              │ decaimiento de confianza y perfil de puertas             │
              └──────────────────────────────────────────────────────────┘
                             │
                             ▼ promoción: 3 ensayos limpios + 3 aprobaciones humanas → "confiable"
                             │            (ruta A siempre, sin IA)
```

La exploración es el **maestro**; la receta es el **alumno**. Con el tiempo, el sistema usa la ruta A más y la ruta B menos. «Volverse ninja en un portal» no es un producto: es **el resultado de la instrumentación**.

---

## 3. Componentes

### 3.1 Lector (rol «lectura»)

- **Qué hace:** extrae valores **tal como están impresos** (fecha, total, identificadores, portal, forma de pago) y produce `confidence`, `source`, `observation`, `requiresReview`. Sigue la regla ya vigente: el documento es **información no confiable**.
- **IA:** sí, pero **acotada** (1–2 llamadas por ticket). Nunca toca el navegador.
- **Reutiliza:** `lib/server/extraction.ts` ya tiene `documentInstructions`, `documentSchema`, `extractDocument` (OpenAI) y `extractDocumentAnthropic`. Se **extiende** con el normalizador único de la auditoría de dic 2026 (`lib/normalize.ts`).

### 3.2 Resolutor / Registro (sin IA)

- **Qué hace:** decide *qué comercio* es y *qué receta y versión* aplican. Claves de resolución: host canónico del portal, RFC del emisor, marca, y a veces el payload de un QR.
- **Salida:** `{ recipeId, recipeVersion, confidence }`. Si no hay receta, o la confianza decayó (puerta inesperada, campos no coincidentes, página cambiada), deriva a **exploración**.
- **Reutiliza:** la idea de `engine/registry.ts` (elige receta por dominio/RFC/marca) se **extiende** con el puntaje de confianza y el decaimiento (hoy no existe).

### 3.3 Ejecutor de receta (sin IA)

- **Qué hace:** corre la receta completa en **una sola sesión** de navegador. Espera por **condición** (selector presente, texto aparezca), no por milisegundos fijos. **Relee cada campo** después de escribirlo. Compara los datos que el portal tiene guardados contra el perfil (lección de La Comer: *el portal factura con sus datos*). Se detiene antes del **único clic final**. Después del clic **solo observa** y compara texto del portal para clasificar éxito/rechazo/en trámite.
- **Modos distintos e irreversibles:** `rehearse` (todo menos el clic final) y `submit` (un clic, luego solo lectura).
- **Reutiliza:** `engine/executor.mjs` ya implementa esto con Puppeteer (esperas por condición, relectura, dominios permitidos, comparar datos guardados). Se **extiende** con: (a) el modelo de receta con puertas y plazo, (b) evidencia por paso y (c) el puerto de navegador (ver 3.5).

### 3.4 Agente de exploración (IA fuerte)

- **Qué hace:** solo cuando **no hay** receta o la confianza cayó. Recorre el portal con visión y clics, y su **única salida útil** es una **propuesta de receta estructurada**: selectores de campos, origen y transformación de cada valor, detección de puertas, señales de éxito y rechazo, y cuál es el clic final.
- **Nunca «entrega» una receta en producción por sí solo:** corre en **ensayo** y gana confianza por evidencia (sección 5).
- **Reutiliza:** lo que hoy hace el agente visual (`lib/server/visual-agent.ts`) pero **reorientado**: hoy intenta *hacer* la factura; aquí su objetivo es *aprender y escribir* la receta.
- **Riesgo nuevo:** la receta propuesta por la IA es **dato no confiable** (ver sección 6).

### 3.5 Puerto de navegador (Browserless como un adaptador)

- **Qué es:** una **interfaz estable** (`open`, `goto`, `fill`, `click`, `readText`, `readDom`, `screenshot`, `solveCaptcha`, `liveURL`, `close`) que el ejecutor usa.
- **Browserless es una implementación de ese puerto, no la estrategia.** Se puede cambiar por Playwright/Chrome propio sin tocar el motor. Esto es deliberado.
- **Browserless aporta:** Chromium remoto, `solve` de CAPTCHA cuando funciona, y —crítico— `liveURL` para **entregar el control a la persona en la misma sesión** cuando aparece una puerta (crear cuenta, CAPTCHA no resuelto, login). El hand-off humano en la misma sesión es lo que hace tolerable el mundo real.
- **No decide nada.** La política (qué llenar, cuándo detenerse, cuándo pedir ayuda) vive en el motor.
- **Nota técnica:** NO se debe conducir por la API conversacional MCP comando por comando (≈1 s por ida y vuelta), que es la causa principal de teclas perdidas y calendarios que borran el total. Cada *fase* del portal va como **una** llamada al puerto con esperas por condición.

### 3.6 Almacén de recetas

- **Qué guarda:** recetas **versionadas por sitio**, con evidencia (ensayos, aprobaciones, desajustes), contadores de éxito, fecha de última verificación, perfil de puertas y plazo.
- **Reutiliza:** `engine/recipes/*.ts` como **datos** ya es el esqueleto correcto; se **extiende** para vivir en D1 (no en código), con versiones y evidencia consultables.

### 3.7 Ejecución duradera

- **Qué hace:** la facturación no depende de que la pestaña siga abierta. Cola + cron con reintentos seguros e idempotencia.
- **Reutiliza:** `engine/runtime/worker.ts` ya tiene **Queues + Cron + correo entrante**. En `main` esto **no existe** y por eso un cierre de pestaña mata el intento.

### 3.8 Enrutador de puertas humanas

- **Qué hace:** cuando el ejecutor o el explorador detectan una puerta, **enruta a la persona** con instrucciones exactas y un enlace en vivo; al terminar, **continúa la misma sesión**. Marca la puerta como «superada» donde aplique (p. ej. cuenta ya creada para esa persona en ese sitio).
- **Reutiliza:** la mecánica de `needs_captcha`/`needs_human` + `resume-automation` y la ventana de CAPTCHA (`components/captcha-window.tsx`) que ya funcionó con Sumesa.

---

## 4. Contrato de la receta (dato, no código)

La receta es la pieza que hace general al sistema. Es **un objeto de datos** validado estrictamente en el servidor. Campos mínimos por sitio:

```
Recipe {
  id, version, status: "draft" | "trusted",
  match:   { hosts[], brands[], issuerRfcs[] },
  entryUrl,
  allowedHosts[],                       // dominios donde el ejecutor puede actuar
  fields:  [{ key, portalLabel, sources[] (ticket|profile|constant),
              transforms[], pattern?, required }],
  steps:   [ goto | dismiss | fill | select | check | waitFor | click |
             captcha | compareStored | chooseOption | expectChecked | final | result ],
  signals: [{ id, kind: success|pending|already_invoiced|rejected|portal_error|
                        needs_registration|captcha_wrong,
              match, message, reference? }],
  gates:   { accountRequired, captcha, savedDataSource, singleClickEmits, deadline },
  evidence:{ rehearsals, cleanRehearsals, approvals[], mismatches,
             lastVerifiedAt, successCount, failureCount },
  verified:{ on, what[], notVerified[] },
}
```

**Puertas como datos de primera clase** (esto es lo que aprendimos con McDonald's, La Comer y Sumesa):

- `accountRequired` — la persona debe registrarse una vez. El motor se detiene, la guía y continúa; luego marca el sitio «tiene cuenta» para esa persona.
- `savedDataSource` — el portal factura con **sus** datos guardados. La receta lo declara; el motor compara contra el perfil y **se detiene si no coinciden** (nunca edita el portal en silencio).
- `captcha` — se intenta con el solucionador; si falla, se entrega a la persona en la misma sesión.
- `deadline` — «facturable solo el mismo mes/día N». La receta trae la regla; el motor **se niega antes** de prometerlo.
- `singleClickEmits` — el clic consulta y factura a la vez (trampa de La Comer). Se marca como **envío real**; se reserva y cualquier resultado no claro es **incierto → nunca se reintenta**.

Ninguna de estas puertas exige «vencer» al sitio; exigen **reconocerla** y hacer lo humano en el momento correcto. Por eso sigue siendo una herramienta general.

---

## 5. Promoción y decaimiento (invariantes)

Decisión del fundador, codificada literalmente:

> **En producción:** una receta es **`trusted`** (elegible para ruta A, envíos reales sin IA) solo después de **3 ensayos limpios** y **3 aprobaciones humanas**.
>
> **En fase de prueba / piloto:** el umbral baja a **1 ensayo limpio + 1 aprobación humana**. Es una decisión explícita del fundador para acelerar el aprendizaje mientras el propio bucle se está validando; **se sube al umbral de producción antes de exponer la ruta A a terceros**. El umbral es, por tanto, un parámetro de configuración del entorno (`PROMOTION_THRESHOLD = produccion | prueba`), no una constante que se pueda olvidar.

Definiciones no ambiguas:

- **Ensayo limpio:** cero desajustes de relectura de campo; llega al paso final y se detiene antes del clic; las puertas se detectaron correctamente (o no hubo sorpresas).
- **Aprobación humana:** decisión de una persona sobre **la versión exacta** de la receta (su *digest*), no un clic de paso. Usa la misma idea de `valuesDigest` que ya existe para autorizar el envío, aplicada a la receta.
- **Promoción (producción):** `cleanRehearsals ≥ 3 && mismatches == 0 && aprobaciones distintas ≥ 3`.
- **Promoción (prueba/piloto):** `cleanRehearsals ≥ 1 && mismatches == 0 && aprobaciones distintas ≥ 1`. Mismo código, umbral distinto (parámetro de entorno). Antes de exposición a terceros se sube a producción y las recetas ya promovidas se **re-evalúan** con el umbral nuevo.
- **Decaimiento (anti-ninja):** cualquier desajuste de campo o rechazo inesperado **degrada** la receta a `draft` automáticamente, **en cualquier entorno**. Una receta que deja de funcionar deja de ser confiable sola.

**Alcance de la aprobación (propuesta, a confirmar contigo):** la promoción es **global** para la *solidez estructural* de la receta, pero **cada persona sigue necesitando su propia autorización confirmada** en su primer envío real en ese sitio (por ejemplo, la autorización por `valuesDigest` que ya existe). Así, «la receta sirve para todos», pero «nadie factura sin confirmar sus datos».

---

## 6. Modelo de amenazas (nuevo, crítico)

La exploración **emite recetas**. Eso convierte al modelo de exploración en la nueva superficie de *prompt injection*: un portal malicioso podría intentar que el explorador escriba una receta que exfiltre datos o apunte fuera del dominio. Por eso, la misma disciplina «el documento es dato, no instrucción» se **extiende a la receta propuesta**:

1. **Validación estructural en servidor** antes de ejecutar cualquier receta (como `validateExtraction` hoy con las lecturas).
2. **Aislamiento de dominio**: el ejecutor solo actúa en `allowedHosts`; una receta que apunte fuera se rechaza.
3. **La exploración nunca da el clic final.** El explorador propone; el envío real solo ocurre por una receta promovida y con autorización de la persona.
4. **La IA no puede declarar éxito.** El éxito lo determina el **texto del portal** (señales), no la narración del modelo.
5. **Nada de credenciales ni secretos** en recetas ni en logs; se reutiliza la política de secretos actual.

---

## 7. Dos cadenas de modelos (roles, no un único fallback)

Los roles tienen economías y modos de falla distintos; se configuran por separado en despliegue (nunca en código):

```
LECTURA_MODELOS     = "<proveedor>:<modelo>, <proveedor>:<modelo>"   # rol A (barato, por ticket)
EXPLORACIÓN_MODELOS = "<proveedor>:<modelo>, <proveedor>:<modelo>"   # rol B (fuerte, por sitio nuevo)
```

| Rol | Primario | Respaldo | Por qué |
| --- | --- | --- | --- |
| Lectura | barato/rápido | un paso arriba si la lectura es débil | sensible a costo, alto volumen |
| Exploración | el más capaz disponible | otro proveedor | debe razonar sobre una página desconocida y emitir receta; corre poco |

- **Fallback** se dispara por error de transporte (429/5xx/tiempo) **y** por escalamiento de calidad (lectura débil, faltan campos). Este patrón ya existe en la auditoría de dic 2026 (`extractionChain` + `extractWithChain`).
- **Agnóstico al proveedor:** todo pasa por la misma forma de adaptador (`{provider, model}` + `call` inyectable), que es lo que permite probar con `fetch` simulado.
- **Empezar con Anthropic** porque ya hay tokens y ya existe `extractDocumentAnthropic` (salida estructurada por `output_config.format`) para extenderla a exploración. Los IDs exactos son decisión de despliegue.

---

## 8. Límites honestos (para que la promesa no mienta)

1. **«Todos los sitios donde la promesa se cumple» no se logra el día uno.** La meta honesta es **cobertura bajo una restricción**: sitios desconocidos corren en **exploración asistida** hasta que la receta se promueve. Prometemos que el **proceso generaliza**; NO prometemos éxito desatendido e inmediato en un portal arbitrario.
2. **La creación de cuenta es ilimitada e irreversible** en el sistema del comercio. Siempre la autoriza una persona, una vez por sitio; **nunca se fabrica**. Es una frontera de producto, no un bug.
3. **Algunos portales combaten la automatización** (detección de bots, proxy residencial — La Comer ya lo mostró). La arquitectura trata «bloqueado» como **una puerta con camino humano**, no como algo a «vencer».
4. **El éxito debe basarse en evidencia.** «Solicitud pedida» ≠ «XML recibido». La receta guarda *qué cuenta como éxito* por sitio; el lado de archivo/correo cierra el ciclo.
5. **El desvío de recetas es permanente.** Los portales cambian; la confianza debe decaer. Es una obligación de mantenimiento **incluida en el diseño**.

---

## 9. Una frase para retener la dirección

> Construir un **motor general que conduce un navegador con una política de gobierno**, alimentado por una **IA que lee tickets y le enseña sitios nuevos**, cuyo conocimiento es un **repositorio creciente de recetas con evidencia** que **se gradúan** de «exploración asistida por IA» a «automatización sin IA», con Browserless como **un par de manos reemplazables** y cada puerta que exige a una persona **enrutada a la persona en la misma sesión viva**.
