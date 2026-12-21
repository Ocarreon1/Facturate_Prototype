# Despliegue de Factúrate (prototipo v2)

## 1) Dónde cambian las claves

`demo/server.mjs` **lee todo desde `process.env`**. No hay claves, tokens ni umbrales en código.

Configúralas en el shell, en un `.env` (cargado por el host) o en los ajustes de variables de
entorno del host. **Nunca en el código.**

| Variable | Qué hace | Valor por defecto |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | Clave de Anthropic (lectura + exploración). | *(obligatoria para el modo real)* |
| `BROWSERLESS_TOKEN` | Token de Browserless (navegador real). | *(obligatoria para el pipeline completo)* |
| `ANTHROPIC_READ_MODEL` | Modelo de lectura (rol A). | `claude-haiku-5-5` |
| `ANTHROPIC_EXPLORE_MODEL` | Modelo de exploración (rol B). | `claude-sonnet-5-5` |
| `PROMOTION_THRESHOLD` | Umbral de promoción: `prueba` (1 ensayo + 1 aprobación) o `produccion` (3 + 3). | `prueba` |
| `DISCOVERY_MAX_LLM_CALLS` | Tope de llamadas a la IA por descubrimiento. | 12 |
| `DISCOVERY_MAX_NAV` | Tope de navegaciones por descubrimiento. | 15 |
| `DISCOVERY_MAX_REPEATS` | Tope de repeticiones de una acción que no avanza. | 3 |
| `DISCOVERY_NO_PROGRESS` | Turnos sin progreso antes de rendirse. | 3 |
| `BROWSERLESS_SESSION_TIMEOUT_MS` | Vida máxima de la sesión de Browserless (ms). | *(plan de Browserless)* |

En local:

```bash
# Linux / macOS
export ANTHROPIC_API_KEY=sk-...
export BROWSERLESS_TOKEN=...

# PowerShell
$env:ANTHROPIC_API_KEY="sk-..."
$env:BROWSERLESS_TOKEN="..."
```

---

## BYOK — cada quien trae sus propias claves y su perfil fiscal

Para que tú y Diego prueben **sin compartir claves ni presupuesto**, la UI acepta:

1. **Tus claves** (Anthropic + Browserless): se escriben en el panel «Tu configuración» de
   `/live` (y la Anthropic key en el lector). Se guardan **solo en tu navegador** (localStorage)
   y viajan por HTTPS con cada solicitud. **Pisan** las claves del servidor si las hay; si las
   dejas vacías, se usan las del servidor.
2. **Tu perfil fiscal** (RFC, razón social, CP, régimen, uso de CFDI, correo): para que la factura
   salga a **tu** nombre. Mismo panel, mismo localStorage.

> Regla de oro: **nunca** pongas claves en el código ni las compartas por el repo. Cada quien
> usa su propia cuenta y paga su propio consumo.

---

## 2) Desplegar el LECTOR en un sitio en vivo

El **lector** solo lee el ticket (Anthropic Haiku) y **no usa Browserless**. Es un sitio estático
(`trials/index.html`) + **una** función serverless.

**Netlify** (configuración ya incluida en `netlify.toml`):

1. Conecta el repo y despliega. `publish = "trials"`, `functions = "netlify/functions"`.
2. La función queda en `/.netlify/functions/read`.
3. Pon `ANTHROPIC_API_KEY` como secreto: **Site settings → Environment variables → Add variable**
   (o `netlify env:set ANTHROPIC_API_KEY ...`). El resto de variables tienen valores por defecto.

**Vercel** (equivalente): mueve la función a `api/read.mjs` y llama a `/api/read`.
Pon `ANTHROPIC_API_KEY` en **Settings → Environment Variables**.

**Cloudflare Pages** (equivalente): usa el directorio `functions/` (función `read` en
`/functions/read` o `/api/read`). Pon `ANTHROPIC_API_KEY` en **Settings → Environment variables**
(o con `wrangler secret`).

> En los tres casos `ANTHROPIC_API_KEY` es un **secreto del host**, nunca del navegador ni del
> código. La función la lee desde `process.env`.

---

## 3) Ejecutar el PIPELINE completo en un host Node

El pipeline completo (`demo/server.mjs`) necesita **las dos claves** (Anthropic **y** Browserless).

**Render / Railway / Fly.io** (o cualquier host Node ≥ 18):

1. Build command: `npm install` (instala jsqr + jpeg-js + pngjs — el lector de QR del ticket).
2. Start command: `node demo/server.mjs`.
3. Variables de entorno (en el panel del host): `ANTHROPIC_API_KEY`, `BROWSERLESS_TOKEN`, y las
   opcionales de la tabla de arriba (`ANTHROPIC_READ_MODEL`, `ANTHROPIC_EXPLORE_MODEL`,
   `PROMOTION_THRESHOLD`, etc.).
4. `PORT` lo lee `demo/server.mjs` (por defecto `4321`); configúralo si el host lo exige.

En local:

```bash
npm install   # una vez (instala jsqr/jpeg-js/pngjs)
node demo/server.mjs
# → http://127.0.0.1:4321  (demo simulada)  y  /live  (foto real con las claves)
```

Sin `BROWSERLESS_TOKEN` el laboratorio en vivo (`/live`) se detiene en
"sin navegador" después de leer el ticket; con ambas claves corre el arco completo.
