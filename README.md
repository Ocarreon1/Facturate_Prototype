# Factúrate · App 3 (Skyvern)

Copia del prototipo para comparar **Skyvern** con la versión original de Browserless (rama `master`).

1. Anthropic lee la foto del ticket.
2. La persona revisa los datos y pulsa «Datos correctos, solicitar mi factura». Esa es su autorización para ese ticket.
3. Skyvern llena el portal hasta el botón final.
4. Factúrate lee el navegador por su cuenta y compara los datos. Si algo no coincide, se detiene.
5. El código pulsa el botón final y las confirmaciones del portal, cada ventana una sola vez, comparando la vista previa.
6. Si el portal confirma y ofrece los archivos, la app descarga el XML y el PDF. Solo guarda un XML timbrado cuyo RFC receptor y total coincidan con el ticket; el PDF no se puede comprobar igual, así que no se guarda si hay varios. Quedan en memoria: se pierden si el servidor se reinicia. Probado con portales inventados en Chrome; falta probarlo en Skyvern con un portal real.
7. La app avisa a la persona, que revisa su correo. Si no llegó, puede pedir otro intento.

| Archivo | Qué hace |
| --- | --- |
| `demo/core/skyvern-client.mjs` | Conexión con la API de Skyvern y lectura del navegador. |
| `demo/core/skyvern-flow.mjs` | Estados, instrucciones, verificación y candado de envío. |
| `demo/core/portal-hints.mjs` | Dirección y notas de portales conocidos (La Comer). |
| `demo/server.mjs`, `demo/live.html` | Servidor y pantalla. |
| `demo/test/skyvern.test.mjs` | Pruebas con datos sintéticos y Skyvern simulado. |

**Cómo aprende (31 dic 2026):**

1. Portal nuevo: el agente explorador (Claude Opus 5.6) lo recorre con el ticket real en la sesión de Skyvern, lo llena y se detiene antes del botón final. La IA elige qué dato va en cada campo; el código escribe el valor, lo relee y bloquea los botones que facturan. Los CAPTCHA se los pasa a Skyvern y, si no puede, a la persona.
2. El camino se guarda sin datos del cliente ni del ticket. Queda «en prueba» y pasa a «comprobado» cuando el portal confirma una factura.
3. Siguientes tickets: Skyvern recibe ese camino, la liga correcta y las fallas recientes.
4. Si Skyvern se atora, el explorador lo rescata una vez en la misma página y el siguiente ticket se vuelve a explorar. También si el camino falla dos veces seguidas.

Primer portal real (31 dic 2026, Walmart): el explorador recorrió las dos primeras pantallas y validó el ticket en unos 2 minutos, con $0.29 USD de Claude. Tomó «Aceptar» como botón final, pero falta una pantalla con «Facturar»; la comprobación previa lo detuvo y no se solicitó nada. Ya corregido, el tercer intento del mismo día llegó hasta «Facturar» y el portal respondió «FACTURA ENVIADA». El segundo se detuvo porque faltaba la forma de pago. Aún no se ha probado que Skyvern repita solo un camino aprendido.

| Archivo | Qué hace |
| --- | --- |
| `demo/core/memory.mjs`, `portal-seeds.mjs` | Memoria (Postgres o archivo) y notas iniciales. |
| `demo/core/explorer.mjs`, `page-driver.mjs`, `cdp.mjs` | Agente explorador y controles del navegador. |
| `demo/test/memory.test.mjs` | Pruebas de memoria y explorador. |

Pruebas: `npm test`. Despliegue y claves: `DEPLOY.md`.

**Estado (30 dic 2026):** primera factura real emitida (OfficeMax), con las dos últimas confirmaciones pulsadas a mano. Segunda factura real (C&A), de principio a fin sin ayuda en el portal; se corrigieron a mano la dirección del portal y el número de ticket antes de confirmar.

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
