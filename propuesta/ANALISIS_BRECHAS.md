# Factúrate — análisis de brechas (propuesta)

**Para quién:** Diego. Documento de **comparación y propuesta**, sin cambios de código. Para cada componente de la arquitectura objetivo (`ARQUITECTURA_OBJETIVO.md`) se responde: **qué hay ya en `main`**, **qué hay ya en `arch/v2-engine`**, **qué falta de verdad**, y **una recomendación** de una línea (conservar / extender / reemplazar).

**Cómo se leyó:** `main` es la app publicada en ChatGPT Sites (Worker + vinext/Next, `lib/server/api.ts` monolítico + `lib/server/automation.ts` + agente visual por MCP de Browserless). `arch/v2-engine` contiene `main` **más** la auditoría de dic 2026 **más** el «motor v2» (`engine/`: recetas como datos, ciclo de vida con reserva, ejecutor Puppeteer, Worker propio con Queues/Cron/correo, ejecutor local supervisado). Hay además evidencia en `runs/`: un **ensayo real de La Comer (10 dic 2026)** que llegó a un clic antes de facturar con todos los campos releídos bien.

Nota de origen: el `DeepSeek/` de esta entrega es copia de `arch/v2-engine` sin datos reales (`runs/`, `tickets/`, `.dev.vars`, claves y perfiles se excluyeron o borraron). Para comparar contra el original, `git diff main..HEAD` en la copia raíz.

---

## Resumen en una tabla

| Componente | `main` | `arch/v2-engine` | Falta de verdad | Recomendación |
| --- | --- | --- | --- | --- |
| Lector (IA por ticket) | ✅ OpenAI Responses, esquema estricto | ✅ + normalizador único, multi-proveedor con reintento/escalamiento | Medición de precisión | **Extender** |
| Resolutor / Registro | ⚠️ `scriptedPortal` por host, sin confianza | ⚠️ `engine/registry.ts` por host/RFC/marca | Puntaje y decaimiento de confianza | **Extender** |
| Ejecutor de receta (sin IA) | ❌ guion fijo por comercio (TS a mano) + agente MCP frágil | ✅ `engine/executor.mjs`, condición, relectura, ensayo/envío | Puertas como datos, evidencia por paso, puerto abstracto | **Extender** |
| Agente de exploración (enseña la receta) | ❌ el agente visual *hace* la factura, no aprende | ❌ no existe | Todo el bucle exploración→receta | **Nuevo** |
| Almacén de recetas | ❌ código (`scripts/*.ts`) | ⚠️ datos en TS (`engine/recipes/*.ts`) | D1, versiones, evidencia, aprobaciones | **Extender** |
| Ejecución duradera | ❌ depende de la pestaña abierta | ✅ Queues + Cron + `recover` | Probado en producción | **Conservar** |
| Correo entrante / conciliación | ❌ no existe | ✅ `receiveEmail` + `matchInvoice` | Probado con correo real | **Conservar** |
| Enrutador de puertas humanas | ⚠️ CAPTCHA + resume (funcionó en Sumesa) | ✅ tokens de ayuda por trabajo | Rutas de «registro» y «login» explícitas | **Extender** |
| Puerto de navegador (Browserless swappable) | ❌ acoplado a MCP comando por comando | ⚠️ `engine/transport/function.ts` (una llamada) | Interfaz `Browser` abstracta | **Nuevo/refactor** |
| Invariantes de no-reenvío | ✅ muy elaborado (`submissionLocked`, etc.) | ✅ `reserveSubmit`/`valuesDigest`/`uncertain` | — | **Conservar** (son la joya) |
| Modelo de amenazas de receta | — | — | Receta IA como dato no confiable | **Nuevo** |
| Promoción / decaimiento de recetas | — | — | Todo el mecanismo (3+3 producción, 1+1 prueba) | **Nuevo** |

---

## Detalle por componente

### Lector (rol «lectura»)

- **`main`:** `lib/server/extraction.ts` con `extractDocument` (OpenAI Responses, `store:false`, `json_schema` estricto), `validateExtraction` en `core.ts`. Sin reintento ni respaldo.
- **`arch/v2-engine`:** auditoría dic 2026 añade `lib/normalize.ts` (fecha/importe únicos), `extractionChain`/`extractWithChain` (fallback por transporte y escalamiento por calidad), `extractDocumentAnthropic` (salida estructurada), normalización de fecha y total. Pruebas en `tests/audit-2026-12.test.mjs`.
- **Falta:** medición real de precisión por campo (los docs lo admiten: «precisión sin medir»).
- **Recomendación: Extender.** Reutilizar la cadena y añadir un pequeño *benchmark* con tickets sintéticos + uno propio autorizado, reportando aciertos por campo.

### Resolutor / Registro

- **`main`:** `scriptedPortal(env, ticket, profile)` decide McDonald's o La Comer por host y exige todos los datos; si no, cae al agente visual. No hay puntaje ni decaimiento.
- **`arch/v2-engine`:** `engine/registry.ts` elige receta por `match` (hosts/marcas/RFC del emisor) y `validateRecipe`. Es el esqueleto correcto.
- **Falta:** *confianza* (¿qué tan fresca/qué tan probada está la receta?) y el **decaimiento** (degradar cuando falla).
- **Recomendación: Extender.** Añadir `confidence` derivada de la evidencia (sección de promoción) y bajar automáticamente a `draft` ante desajuste.

### Ejecutor de receta (sin IA)

- **`main`:** dos rutas frágiles: (1) guiones fijos escritos a mano (`lib/server/scripts/mcdonalds.ts`, `lacomer.ts`) conducidos etapa por etapa en `automation.ts` (925 líneas con recuperaciones ad-hoc: `pendingSelectorRecovery`, `pendingNoticeRecovery`, `rejectedNoticeRecovery`, reinicios de página en blanco), y (2) el agente visual que maneja Browserless **MCP comando por comando** (~1 s por ida y vuelta → teclas perdidas, calendario que borra el total). Lo robótico aquí es el transporte.
- **`arch/v2-engine`:** `engine/executor.mjs` corre la receta completa en **una** sesión Puppeteer, con **esperas por condición**, **relee cada campo**, compara datos guardados en el portal (lección de La Comer), entrena `rehearse`/`submit`, y respeta `allowedHosts`. Este es el componente que más se acerca a la meta.
- **Falta:** (a) modelar **las puertas como datos** de la receta; (b) **evidencia por paso** (capturas/lecturas/serialización) consultable; (c) el **puerto** abstracto (ver más abajo).
- **Recomendación: Extender.** Es la base correcta; no reescribir, sí generalizar el tipo `Recipe`/`Step` con `gates`, `deadline` y evidencia.

### Agente de exploración (lo que hace «general» al sistema)

- **`main`:** el agente visual (`lib/server/visual-agent.ts`) existe, pero su objetivo es **hacer la factura**, no **aprender el portal**. Cada portal sin guion se improvisa por ticket: nada de lo aprendido sirve para el siguiente. Es el hueco que tú señalaste.
- **`arch/v2-engine`:** **no existe.** Las recetas se escriben a mano (`engine/recipes/lacomer.ts`, `mcdonalds.ts`).
- **Falta:** todo el bucle **exploración → receta propuesta → ensayo → promoción**. Es **la** diferencia fundamental entre un «motor de recetas hechas a mano» y un «motor que aprende sitios».
- **Recomendación: Nuevo.** Reorientar el agente visual: sus clics sirven en **ensayo** para descubrir selectores y escribir una receta; su salida es un objeto `Recipe` validado, nunca un envío real.

### Almacén de recetas

- **`main`:** conocimiento en **código** (`scripts/*.ts`). Añadir comercio = escribir TypeScript.
- **`arch/v2-engine`:** recetas como **datos en TypeScript** versionados en el repo. Buena intuición, pero siguen ligadas a despliegue de código.
- **Falta:** recetas en **D1** (no en código), con **versión, evidencia, aprobaciones, contadores, última verificación y plazo**.
- **Recomendación: Extender/Migrar.** Mover `engine/recipes` a una tabla D1 respaldada por el mismo validador; el código solo trae «recetas semilla».

### Ejecución duradera

- **`main`:** el avance ocurre dentro de la consulta de `/api/workspace` cada 5 s; si se cierra la pestaña, el intento muere. Lo admiten el README, CLAUDE.md y el .docx («no hay cola durable ni cron»).
- **`arch/v2-engine`:** `engine/runtime/worker.ts` con **Cloudflare Queues** (`processMessage` idempotente), **Cron** (`recover`), reserva antes del envío. Resuelve exactamente la causa «depende de la pestaña».
- **Falta:** demostrar en producción (no solo Miniflare) que sobrevive a cierre de pestaña y caída del Worker.
- **Recomendación: Conservar.** Adoptar el Worker v2 como plano de cómputo del motor.

### Correo entrante / conciliación

- **`main`:** no existe. El XML llega al correo personal.
- **`arch/v2-engine`:** `receiveEmail` (PostalMime) + `matchInvoice` (emisor, receptor, total en ambos lados, fecha, una sola candidata). Inserta el XML en R2 y concilia con el trabajo. Es exactamente lo que el .docx marca como faltante («recepción de facturas por correo: no existe»).
- **Falta:** probar con correo real (buzón del dominio y Routing).
- **Recomendación: Conservar.**

### Enrutador de puertas humanas

- **`main`:** CAPTCHA en guiones (`askPerson`), `liveURL`, estado `needs_captcha`, «resume-automation», ventana en iframe (`components/captcha-window.tsx`). Probado con Sumesa (no resuelto por Browserless, vencido sin respuesta). Tiene también login guardado por portal (`portal-accounts.ts`).
- **`arch/v2-engine`:** tokens de ayuda por trabajo (`/v2/assist/.../captcha` y `/human`), `needs_human`/`needs_registration`.
- **Falta:** rutas explícitas de **registro de cuenta** (La Comer: crear contraseña) y **login** como puertas de primera clase, con memoria «este sitio ya tiene cuenta para esta persona».
- **Recomendación: Extender.** Generalizar la entrega a la persona desde el ejecutor v2 con el modelo de puertas.

### Puerto de navegador (Browserless como adaptador)

- **`main`:** acoplado a la **API MCP** de Browserless comando por comando; el agente y el transporte están fundidos. Difícil de cambiar de proveedor.
- **`arch/v2-engine`:** `engine/transport/function.ts` ya manda el ejecutor como texto en **una** llamada a `/function` (Puppeteer), que evita el ida y vuelta. Es casi el puerto, pero ligado a Browserless.
- **Falta:** una **interfaz `Browser`** explícita (`open/goto/fill/click/readText/readDom/screenshot/solveCaptcha/liveURL/close`) con implementaciones intercambiables.
- **Recomendación: Nuevo/refactor.** Formalizar el puerto; Browserless es una de sus implementaciones. Esto es lo que permite no depender de un proveedor.

### Invariantes de no-reenvío (lo que NO se toca)

- **`main`:** estado de envío muy elaborado: `submissionLocked`, `finalClickAttempted`, `dispatch_unknown`, `BLOCKING`, idempotencia, leases (`browserless-poll`), callbacks con token. Es el código de mayor valor y mejor defendido.
- **`arch/v2-engine`:** equivalentes limpios y puros: `reserveSubmit` (se guarda antes del navegador), `valuesDigest` (autorización atada a los valores exactos), `uncertain` (nunca reintento), `stopped_before_final`.
- **Falta:** nada; hay que **preservar** ambos modelos de protección al refactorizar.
- **Recomendación: Conservar.** Cualquier refactor hereda estas invariantes tal cual.

### Modelo de amenazas de la receta (nuevo)

- Ni `main` ni `arch/v2-engine` lo tienen, porque ninguno **genera** recetas.
- **Falta:** tratar la **receta propuesta por la IA** como dato no confiable: validación estricta, aislamiento de dominio, exploración sin clic final, IA que no declara éxito.
- **Recomendación: Nuevo.** Es condición necesaria para que el bucle de aprendizaje sea seguro.

---

## Diferencia frente al flujo actual de Diego (resumen para la entrega)

**Fundamental (la idea es otra):**

| Eje | Pipeline de Diego | Arquitectura objetivo |
| --- | --- | --- |
| Unidad de conocimiento | Archivo TS por comercio | **Receta (dato)** que el sistema aprende |
| Quién es el experto | Diego lee cada portal | **Explorador (IA)** para sitios nuevos; humanos solo para drift/puertas |
| Relación IA↔navegador | La IA conduce el navegador en cada paso | IA **fuera** del bucle: lee e inicia la receta; estado estable **sin IA** |
| Definición de «listo» | «Hicimos un script que funciona» | «La receta se **promovió** por evidencia; la IA ya no la toca» |
| Acoplamiento | Browserless MCP = protocolo del agente | Browserless = **adaptador** de un puerto abstracto |
| Producto | Automatización en algunos sitios | **Motor general + repositorio creciente de recetas** |

**Metodológico (misma idea, mejor técnica):** esperas por condición (no ms fijos) → arregla truncamientos de McDonald's y el total «02.00» de La Comer; recetas versionadas con decaimiento; ejecución durable (cola/cron); evidencia y reintento por paso.

---

## Qué de la auditoría de dic 2026 se conserva

La auditoría (rama `audit/2026-12-low-hanging`) **está bien hecha y ya validada** por su propia suite (`tests/audit-2026-12.test.mjs`) y por commits posteriores (`4403e59`, `f09feb6` que pasaron de `tool_choice` a `output_config.format`). Su **código** es correcto; su **parche** (`docs/auditoria-2026-12/cambios.patch`) quedó desfasado respecto a esos commits y **el documento describe la versión anterior** (tool_choice). Recomendación: **conservar el código**, y si se entrega el parche, **regenerarlo** a partir del estado actual para no reintroducir el 400 de `tool_choice`.

---

## Preguntas resueltas (decisiones del fundador)

1. **Alcance de aprobación de receta — DECIDIDO:** promoción **global** de la solidez estructural + autorización **por persona** en su primer envío real (autorización por `valuesDigest` que ya existe).
2. **Umbral de promoción — DECIDIDO:** **producción 3 ensayos limpios + 3 aprobaciones humanas**; **fase de prueba: 1 + 1**. Es un parámetro de entorno (`PROMOTION_THRESHOLD`), no una constante; se sube a producción antes de exponer la ruta A a terceros, re-evaluando recetas promovidas.
3. **Dos cadenas de modelos — DECIDIDO:** lectura (barato + escalamiento) y exploración (fuerte + proveedor alterno), agnósticas al proveedor, Anthropic primero.
4. **Sitio piloto — DECIDIDO:** despliegue del Worker v2 **en paralelo** con Sites; La Comer como primer bucle completo exploración→promoción.

## Preguntas abiertas restantes para Diego

1. **IDs de modelo** por rol (lectura y exploración), a fijar en despliegue con los tokens de Anthropic.
2. **Cuándo** se retira (o se congela) el `main` de Sites una vez que el motor v2 esté sirviendo al piloto.
