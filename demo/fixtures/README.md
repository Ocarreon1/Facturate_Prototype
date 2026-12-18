# demo/fixtures — corpus del explorador (visión)

Snapshots de página para medir la capacidad del explorador de **proponer una receta válida**
(`validateRecipe` OK) a partir de `texto + captura de pantalla`.

## Qué son

Son snapshots **sintéticos y genéricos** (sin comercio real, sin datos fiscales reales, sin
selectores/URLs de un portal concreto). Usan `facturacion.example.invalid` y campos genéricos
(`#folio`, `#rfc`, `#ticket`, `#usoCfdi`, …).

- `form-simple.json` — formulario de 1 paso (RFC + ticket + botón emitir).
- `form-captcha.json` — consulta con CAPTCHA (folio + campo de código).
- `form-dropdown.json` — datos fiscales con un `<select>` (uso de CFDI).

## Campos

Cada archivo es el **estado de página** que devuelve `nav.state()`:

`url, text, inputs, links, buttons, clickables, frames, fieldHints, screenshotBase64, screenshotMime`.

`screenshotBase64` es por ahora un PNG 1×1 **placeholder** (no hay navegador real en este entorno).

## Baseline

- Determinista (sin red): `node --test demo/test/baseline.test.mjs` (mide el arnés yes/no).
- Real (con modelo en vivo): `node demo/baseline.mjs` — requiere `ANTHROPIC_API_KEY`.

**Sesión 3**: capturar 2–3 snapshots REALES (texto + `screenshotBase64` real) y reemplazar estos
placeholders para medir el baseline real de "¿propone una receta válida? sí/no".

## Trampas (traps/)

Tres fixtures de trampa en `traps/` que ejercitan el guard de bucle (no son portales facturables):

- `trap-off-flow.json` — aterrizaje cuyo único enlace es un PDF → el goto se rechaza (wall).
- `trap-bot-challenge.json` — reto anti-bot (Turnstile) → `human_captcha`.
- `trap-loop.json` — clic en "Buscar" que nunca avanza → wall `repeat`/`no_progress`.

Estos NO se cuentan en el baseline de recetas COMPLETAS: viven en un subdirectorio y
`baseline.test.mjs` (y `baseline.mjs`) solo leen el nivel superior.

