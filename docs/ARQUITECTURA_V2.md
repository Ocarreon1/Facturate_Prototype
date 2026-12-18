# Factúrate · arquitectura v2 (motor de recetas)

**Para quién:** el asistente de IA que trabaja en el repositorio de Factúrate, y para Diego, que decide. Esta rama (`arch/v2-engine`) agrega un motor nuevo **al lado** del sitio actual: no cambia ni borra nada de lo que ya existe. El sitio de ChatGPT Sites sigue funcionando igual.

**Requisito previo:** los cambios de la auditoría (`docs/AUDITORIA_2026-12_CAMBIOS.md`, rama `audit/2026-12-low-hanging`). El motor usa su normalizador de fechas e importes y su cadena de modelos.

## Por qué

El sitio actual falla en la promesa «sin intervención humana» por cuatro causas de diseño:

1. Cada paso del navegador corre dentro de la consulta de la página abierta. Si se cierra la pestaña, el intento muere.
2. El navegador se maneja comando por comando por un canal pensado para agentes, de ~1 s por ida y vuelta. Por eso se pierden teclas, el calendario borra valores y los avisos se cierran antes de leerlos.
3. Cada portal sin guion se improvisa por ticket con IA. Nada de lo aprendido sirve para el siguiente.
4. La factura llega al correo personal. Factúrate no la recibe.

## Cómo funciona v2

```
foto → lectura (1–2 llamadas a IA) → valores de la receta (código) → navegador: ensayo o envío (sin IA) → XML por correo → archivo
```

| Pieza | Archivo | Qué hace |
| --- | --- | --- |
| Receta | `engine/types.ts`, `engine/recipes/*.ts` | El portal como **datos versionados**: campos, de dónde sale cada valor, transformaciones, pasos, señales de éxito o rechazo, el único clic final, plazo, proxy y qué está comprobado y qué no |
| Registro | `engine/registry.ts` | Elige la receta por dominio impreso, RFC del emisor o marca. Solo usa recetas `approved`; `validateRecipe` revisa su estructura |
| Valores | `engine/values.ts` | Calcula cada valor con transformaciones deterministas (dígitos, sin ceros, fecha, importe, catálogos SAT) y valida el patrón del portal. Si falta algo, dice exactamente qué, **antes** de abrir el portal |
| Lectura dirigida | `engine/extract.ts`, `engine/llm.ts` | Hace la lectura general (la de hoy). Si a un campo de la receta le falta valor, hace UNA lectura que pide solo esos campos con el nombre del portal. A lo más 2 llamadas por ticket y ninguna durante el llenado |
| Ejecutor | `engine/executor.mjs` | Corre la receta completa en UNA sesión, con esperas por condición. Modo `rehearse` (todo menos el clic final) y modo `submit` (un clic, luego solo lee). Relee cada campo, se detiene fuera de los dominios autorizados y compara los datos que el portal tiene guardados contra el perfil |
| CAPTCHA | ejecutor + `engine/llm.ts` | 1) Solucionador de Browserless (`Browserless.solveCaptcha`). 2) Lectura de la imagen con el modelo, con escalamiento si la longitud no cuadra. 3) Enlace en vivo (`Browserless.liveURL`) para que la persona lo resuelva en la MISMA sesión |
| Ciclo de vida | `engine/jobs.ts` | Estados e invariantes (siguiente sección) |
| Transporte en la nube | `engine/transport/function.ts` | El mismo ejecutor, como texto, en UNA llamada a Browserless `/function`. Incluye el arreglo de `__name` del empaquetador |
| Worker propio | `engine/runtime/*.ts`, `wrangler.engine.jsonc` | API, cola (Cloudflare Queues), recuperación cada 5 min, correo entrante con conciliación del XML, identidad con Cloudflare Access, tokens de ayuda por trabajo. Tablas propias en `engine/runtime/migrations` |
| Ejecutor local | `scripts/run-ticket.mjs` | Prueba supervisada desde una computadora: lee el ticket, ensaya y, con confirmación escrita, envía en la misma sesión. La evidencia queda en `runs/` |

## Invariantes que no se negocian

1. **El envío final se reserva y se guarda antes de abrir el navegador en modo `submit`** (`reserveSubmit` y `saveJob` con control de versión). Un mensaje de cola repetido no repite un envío.
2. **`finalAttempted=true` sin confirmación del portal es `uncertain`.** Nunca se reintenta solo.
3. **Si el intento se detuvo antes del clic final, se puede reintentar**: no hubo envío (`stopped_before_final`).
4. **La autorización vale para una huella exacta de los valores** (`valuesDigest`). Si cambian, hay que autorizar de nuevo.
5. **Un ensayo nunca da el clic final.** El ejecutor no lo hace y `applyOutcome` lo rechaza si ocurriera.
6. **Una factura entrante solo se asigna si coinciden** emisor, receptor, total (en ambos lados) y fecha, con una sola candidata. Si no, queda para revisión.

## Probar

```
npm install
node --test tests/engine-v2.test.mjs        # 14 pruebas: recetas, ejecutor contra un La Comer simulado, ciclo de vida, lectura dirigida, transporte
node --test tests/engine-runtime.test.mjs   # 6 pruebas: Worker con D1/R2 reales (Miniflare), de la subida a la factura recibida por correo
npx wrangler deploy --dry-run -c wrangler.engine.jsonc   # que el Worker empaquete
```

**Prueba real supervisada (La Comer).** En la raíz del repositorio:

- crea `.dev.vars` con `ANTHROPIC_API_KEY=` y `BROWSERLESS_TOKEN=`;
- copia `scripts/profile.example.json` a `facturate.profile.json` y llénalo;
- ensayo, sin enviar nada: `npm run ticket -- foto.jpg`;
- envío real con confirmación escrita: `npm run ticket -- foto.jpg --submit`.

## Desplegar el Worker (cuando se decida)

1. Crear la base D1 `facturate-engine`, el bucket R2 `facturate-engine-files` y las colas `facturate-jobs` y `facturate-jobs-dlq`. Poner el `database_id` en `wrangler.engine.jsonc`.
2. Agregar los secretos con `wrangler secret put`: `BROWSERLESS_TOKEN`, `ANTHROPIC_API_KEY` y `ENGINE_SECRET` (32 caracteres o más).
3. Aplicar las migraciones: `npx wrangler d1 migrations apply facturate-engine -c wrangler.engine.jsonc --remote`.
4. Configurar Cloudflare Access (gratis hasta 50 usuarios) y poner `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` y `PUBLIC_ORIGIN`.
5. Correo entrante: Email Routing del dominio `INBOUND_DOMAIN` → «catch-all» → este Worker.
6. Desplegar con `npx wrangler deploy -c wrangler.engine.jsonc`.

## Qué no está comprobado (y cómo se comprueba)

| Pendiente | Cómo comprobarlo |
| --- | --- |
| La Comer después de `#enviar` (mensajes reales y tiempos) | Primera prueba supervisada con `--submit` |
| Que Browserless resuelva el CAPTCHA de imagen de La Comer | El ejecutor registra `encontrado/resuelto`; si no lo resuelve, entra la lectura con modelo |
| Qué tan bien lee Haiku ese CAPTCHA | Las imágenes quedan en `runs/`; medir la tasa de acierto con 20 intentos |
| Que `fetch` funcione dentro de `/function` (ayuda desde la nube) | Un ensayo con el Worker desplegado; sin eso, el trabajo queda en `needs_human` sin enviar nada |
| Receta de McDonald's en una sola sesión | Ensayo supervisado con `--draft`; pasa a `approved` solo después |
| Tamaño de página con proxy residencial (6 unidades por MB) | Medir en Browserless; si es alto, bloquear imágenes y fuentes en la receta |

## Cómo agregar un portal nuevo

1. Recorrer el portal a mano hasta un clic antes de facturar, como en `docs/portales/lacomer.md`.
2. Escribir la receta como datos en `engine/recipes/<id>.ts`, con `status: "draft"`.
3. Agregar una prueba con el portal simulado y sus mensajes reales.
4. Hacer un ensayo supervisado con `npm run ticket -- foto.jpg --draft`.
5. Hacer un envío supervisado y, si sale bien, cambiar a `approved`.

**Nunca** se le pide a la IA que llene un portal por ticket. Para un portal desconocido, el modo es **asistido**: Factúrate muestra los datos y la persona factura.

## Hallazgos del ensayo real en La Comer (9 dic 2026)

- **Proxy:** sin proxy residencial MX, La Comer bloquea a Browserless («Sorry, you have been blocked»). Desde una conexión doméstica en México no hace falta.
- **CAPTCHA:** el solucionador de Browserless no lo reconoce («Could not find the captcha»). En el plan gratuito las sesiones duran 2 minutos y el panel en vivo del depurador es solo de vista. Propuesta: Factúrate muestra la imagen del CAPTCHA en el teléfono y la persona escribe el código (5 segundos); el resto sigue solo en la misma sesión.
- **RFC no registrado:** la primera vez, La Comer pide registrar los datos fiscales (Nombre, Apellido Paterno, Apellido Materno, CP, correo partido en usuario + dominio, régimen) y **crear una contraseña** («Establecer Contraseña»: 6 a 8 caracteres, número, mayúscula y símbolo). Es la creación de una cuenta: la hace la persona una sola vez. La receta se detiene con `needs_registration` y Factúrate debe guiarla.
- **Persona física:** los datos guardados vienen en tres cajas; `compareStored` une `clieNom` + `clieApp` + `clieApm` (campo `join`; nombres sacados del código del portal). Persona moral: una sola caja (`clieNom`). Sugerencia: guardar en el perfil los tres campos tal como vienen en la CSF.
- **Lectura del ticket:** con un ticket arrugado Haiku no confirmó los 22 dígitos (devolvió null, correcto) y Sonnet 5.5 los leyó bien. La escalada a Sonnet fallaba con HTTP 400 por `tool_choice` forzado; ahora usa `output_config.format`.
- **Prueba local:** `npx tsx scripts/run-ticket.mjs ticket.jpg --local` abre un Chrome visible con perfil temporal; la persona escribe el CAPTCHA en la ventana; nunca hay clic final sin `--submit`.
