# Factúrate · App 4 (Browser Use)

Copia de la App 3 para comparar **Browser Use** con Skyvern. La lectura del ticket, el explorador, las comprobaciones y el candado de envío son los mismos; solo cambian el navegador y el agente.

1. Anthropic lee la foto del ticket.
2. La persona revisa los datos y pulsa «Datos correctos, solicitar mi factura». Esa es su autorización para ese ticket.
3. Portal nuevo: el explorador (Claude Opus 5.6) lo recorre en un navegador de Browser Use y guarda el camino sin datos personales. Portal conocido: el agente de Browser Use sigue ese camino.
4. Factúrate lee el navegador por su cuenta y compara los datos. Si algo no coincide, se detiene.
5. El código pulsa el botón final y las confirmaciones del portal, cada ventana una sola vez.
6. Si el portal ofrece los archivos, descarga el XML y el PDF. Solo guarda un XML timbrado cuyo RFC receptor y total coincidan.
7. La persona revisa su correo. Otro intento solo ocurre si lo pide.

**Diferencias con la App 3**

- El agente de Browser Use no puede entrar a un navegador que abrió el explorador. Si el explorador no termina, el agente empieza desde el inicio en otro navegador, y lo comprobado en el primero ya no cuenta. Si el agente se atora, el explorador sí puede entrar al suyo.
- Browser Use intenta resolver los CAPTCHA por su cuenta. Si no puede, lo intenta el agente y, si tampoco, la persona.
- El historial guarda el costo de Browser Use y el tiempo de cada intento.
- La memoria hereda los caminos y los tickets ya solicitados de la App 3, y escribe en su propia tabla.

**Cómo comparar:** en un portal nuevo, las dos apps usan el mismo explorador, así que se comparan navegador, proxy y CAPTCHA. En un portal aprendido se comparan los agentes.

| Archivo | Qué hace |
| --- | --- |
| `demo/core/browser-use-client.mjs` | Conexión con la API de Browser Use y lectura del navegador. |
| `demo/core/browser-use-flow.mjs` | Estados, instrucciones, verificación y candado de envío. |
| `demo/core/explorer.mjs`, `page-driver.mjs`, `cdp.mjs` | Agente explorador y controles del navegador. |
| `demo/core/memory.mjs`, `portal-seeds.mjs`, `portal-hints.mjs` | Memoria y notas de portales conocidos. |
| `demo/server.mjs`, `demo/live.html` | Servidor y pantalla. |
| `scripts/check-browser-use.mjs` | Prueba la clave con una página de ejemplo. |

Pruebas: `npm test` (datos sintéticos y Browser Use simulado). Claves y despliegue: `DEPLOY.md`.

**Estado (31 dic 2026):** probado con portales reales. GOGAS: factura emitida al primer intento, con XML y PDF
descargados. gasofac.mx: se detuvo sin solicitar porque el menú repite el texto del botón final; corregido, falta
repetirlo. En ambos llenó el portal el explorador: todavía no se comprueba que el agente de Browser Use repita un camino aprendido.

Si la app descarga un XML timbrado con el RFC del cliente y el total del ticket, la factura se da por obtenida sin
esperar el correo. Los archivos solo viven en la memoria del servidor: se pierden si se reinicia o se publica otra versión.

El motor de recetas descrito abajo sigue en el repositorio como referencia, pero esta app ya no lo usa
(tampoco `demo/ui.html` ni `demo/review.html`).

---

# Factúrate · motor v2 (prototipo)

Motor de **recetas** que aprende cualquier portal mexicano de facturación **sin código por sitio**.
Un portal no es un scraper: es una **receta (datos versionados)** que el sistema descubre, valida,
ensaya, promueve y degrada. Aquí vive la maquinaria de LLM (lectura con visión, clasificación de
CAPTCHA, explorer-kit de skills/reglas/widgets, receta-como-dato, almacén de recetas y promoción/decaimiento).

> Datos 100 % sintéticos. No hay comercios reales, RFC reales ni claves en este repositorio.

## Estructura

| Carpeta | Qué es |
| --- | --- |
| `demo/` | Pipeline completo (Node, sin dependencias) + UI + 76 pruebas. `demo/core/` es la maquinaria. |
| `engine/` | Motor de producción (TypeScript), para la siguiente fase. `engine/recipes/` queda vacío a propósito. |
| `propuesta/` | Los 3 documentos de estrategia. |
| `docs/ARQUITECTURA_V2.md` | Arquitectura v2. |
| `trials/` + `netlify/` | **Lector desplegable** (solo lectura de ticket, sin Browserless). |

## Ejecutar localmente

```bash
node demo/server.mjs            # → http://127.0.0.1:4321
```

El servidor expone la demo simulada (`/`), el laboratorio en vivo con foto real (`/live`) y
la cola de revisión humana (`/review`). No requiere dependencias: solo Node.

## Pruebas

```bash
node --test demo/test/*.test.mjs   # 76 pruebas
```

## Dos niveles de despliegue

1. **Lector (desplegable en un sitio estático).** `trials/index.html` + una función serverless
   (`netlify/functions/read.mjs`) que lee un ticket con Anthropic Haiku. Solo necesita
   `ANTHROPIC_API_KEY`. Ver `DEPLOY.md`.
2. **Pipeline completo (necesita un host Node).** `demo/server.mjs` con `ANTHROPIC_API_KEY`
   **y** `BROWSERLESS_TOKEN`. Ver `DEPLOY.md`.

## Dónde cambian las claves

En variables de entorno del shell / `.env` / host — **nunca en código**. La lista completa está en
`DEPLOY.md`.

Además, la UI soporta **BYOK**: cada usuario escribe sus propias claves (Anthropic + Browserless) y
su perfil fiscal en el navegador (localStorage); pisan las del servidor. Ideal para que cada quien
pruebe con su propio presupuesto.
