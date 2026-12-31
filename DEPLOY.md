# Desplegar la App 4 (Browser Use)

Esta rama (`app-4-browser-use`) usa **Browser Use Cloud** como navegador. Skyvern y Browserless no participan.
La App 3 sigue en `app-3-skyvern` y la original en `master`, cada una con su propio servicio de Render.

## 1. Clave de Browser Use

Crea la cuenta en <https://cloud.browser-use.com> y luego una clave en **Settings → API Keys**, con acceso completo. No la pegues en un chat.

## 2. Render

1. **New → Blueprint** y elige este repositorio. En **Branch** escribe `app-4-browser-use`.
2. Render lee `render.yaml` y pide cuatro valores: `ANTHROPIC_API_KEY`, `BROWSER_USE_API_KEY`, `APP_PASSWORD` y `DATABASE_URL`.
3. Pulsa el botón para aplicar y espera a que el servicio diga **Live**.
4. Abre la dirección del servicio con `/live` al final y pulsa **Probar conexión**. Abre una página de prueba y la cierra; no usa tickets.

En `DATABASE_URL` va la misma dirección que usa la App 3. La App 4 lee sus caminos y tickets ya solicitados, pero escribe en su propia tabla (`facturate_memoria_app4`).

| Variable | Qué hace | Valor por defecto |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | Lee la foto del ticket y explora portales nuevos. | *(obligatoria)* |
| `BROWSER_USE_API_KEY` | Abre el navegador y llena el portal. | *(obligatoria)* |
| `APP_PASSWORD` | Contraseña de entrada (el usuario puede ser cualquiera). | *(obligatoria en Render)* |
| `DATABASE_URL` | Base Postgres de la memoria. Contiene una contraseña: trátala como una clave. | *(vacía: memoria temporal)* |
| `ANTHROPIC_READ_MODEL` | Modelo que lee el ticket. | `claude-haiku-5-5` |
| `BROWSER_USE_MODEL` | Modelo del agente. | `bu-4.0` |
| `BROWSER_USE_MAX_USD` | Gasto máximo del agente por ticket. No incluye navegador ni proxy. | `1.5` |
| `BROWSER_USE_FILL_MINUTES` | Minutos máximos de llenado antes de cancelar. | `15` |
| `BROWSER_USE_PROXY_COUNTRY` | País de salida; `none` = sin proxy. | `mx` |
| `BROWSER_USE_RECORD` | `off` = no grabar la sesión. | `on` |
| `EXPLORER` | `off` apaga el agente que recorre portales nuevos. | `on` |
| `EXPLORER_MODEL` | Modelo del explorador. | `claude-opus-5-6` |
| `EXPLORER_MAX_USD` | Gasto máximo del explorador por ticket. | `1.5` |

## En tu computadora

Necesita Node 22 o posterior. Crea un archivo `.env` (Git lo ignora) a partir de `.env.example` y ejecuta:

```bash
npm install
node --env-file=.env demo/server.mjs
```

Para probar solo la clave de Browser Use, sin tickets: `npm run check:browser`.

Abre `http://127.0.0.1:4321/live`. Sin `APP_PASSWORD` solo responde a esta misma computadora.

## Límites que conviene conocer

- Si Render reinicia el servicio se pierde el trabajo en curso. Antes de repetir un ticket, revisa la grabación en Browser Use y tu correo. El navegador pudo quedar abierto: detenlo en su panel.
- La lista de tickets ya enviados se guarda en `runs/envios.jsonl` (solo huellas, sin datos). En Render se borra al reiniciar; con `DATABASE_URL` queda además en la base y no se pierde.
- Los datos fiscales y del ticket se envían a Browser Use, que además graba la sesión en video (`BROWSER_USE_RECORD=off` lo apaga), y la foto del ticket a Anthropic. En un portal nuevo, el explorador también envía a Anthropic los datos del ticket, régimen, uso de CFDI y capturas de la página; en las capturas pueden verse el RFC, el nombre y el correo. Claude Opus 5.6 exige que Anthropic conserve los datos 30 días.
- La regla de detenerse antes de facturar es una **instrucción** para el agente de Browser Use, no un candado técnico. Usa solo tickets que aceptarías facturar.

- Con el plan gratis de Browser Use, el navegador se cierra 2 minutos después de que el agente se detiene, aunque la app pida 15. Eso deja poco tiempo para que ayudes con un CAPTCHA.
- La App 4 respeta los tickets que solicitó la App 3, pero la App 3 no ve los de la App 4. No repitas en la App 3 un ticket solicitado aquí.

El lector independiente (`trials/` + `netlify/`) no cambió.
