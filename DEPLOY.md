# Desplegar la App 3 (Skyvern)

Esta rama (`app-3-skyvern`) usa **Skyvern Cloud** como navegador. Browserless no participa.
La versión con Browserless sigue en `master` y en su propio servicio de Render: no la modifiques desde aquí.

## Render: crear un servicio nuevo

1. **New → Web Service**, elige este repositorio y la rama `app-3-skyvern`.
2. Build command: `npm install`. Start command: `node demo/server.mjs`.
3. Una sola instancia: los trabajos viven en la memoria del servidor.
4. Health check path: `/healthz`.
5. En **Environment** agrega las variables. Nunca las pongas en el código, en Git ni en un chat.

| Variable | Qué hace | Valor por defecto |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | Lee la foto del ticket. | *(obligatoria)* |
| `SKYVERN_API_KEY` | Navega y llena el portal. | *(obligatoria)* |
| `APP_PASSWORD` | Contraseña de entrada (el usuario puede ser cualquiera). | *(obligatoria en Render)* |
| `ANTHROPIC_READ_MODEL` | Modelo que lee el ticket. | `claude-haiku-5-5` |
| `SKYVERN_ENGINE` | Motor de Skyvern. | `skyvern-3.0` |
| `SKYVERN_PROXY_LOCATION` | País de salida; `none` = sin proxy. | `RESIDENTIAL_MX` |
| `SKYVERN_MAX_STEPS` | Pasos sugeridos para llenar. En `skyvern-3.0` no es un tope exacto. | `40` |
| `SKYVERN_FILL_MINUTES` | Minutos máximos de llenado antes de cancelar. | `15` |
| `DATABASE_URL` | Base Postgres donde se guarda lo aprendido, el historial y los tickets ya solicitados. Contiene una contraseña: trátala como una clave. | *(vacía: memoria temporal)* |
| `EXPLORER` | `off` apaga el agente que recorre portales nuevos. | `on` |
| `EXPLORER_MODEL` | Modelo del explorador. | `claude-opus-5-6` |
| `EXPLORER_MAX_USD` | Gasto máximo del explorador por ticket. | `1.5` |

## En tu computadora

Necesita Node 22 o posterior. Crea un archivo `.env` (Git lo ignora) a partir de `.env.example` y ejecuta:

```bash
npm install
node --env-file=.env demo/server.mjs
```

Abre `http://127.0.0.1:4321/live`. Sin `APP_PASSWORD` solo responde a esta misma computadora.

## Límites que conviene conocer

- Si Render reinicia el servicio se pierde el trabajo en curso. Antes de repetir un ticket, revisa la grabación en Skyvern y tu correo.
- La lista de tickets ya enviados se guarda en `runs/envios.jsonl` (solo huellas, sin datos). En Render se borra al reiniciar; con `DATABASE_URL` queda además en la base y no se pierde.
- Los datos fiscales y del ticket se envían a Skyvern, y la foto del ticket a Anthropic. En un portal nuevo, el explorador también envía a Anthropic los datos del ticket, régimen, uso de CFDI y capturas de la página; en las capturas pueden verse el RFC, el nombre y el correo. Claude Opus 5.6 exige que Anthropic conserve los datos 30 días.
- La regla de detenerse antes de facturar es una **instrucción** para Skyvern, no un candado técnico. Usa solo tickets que aceptarías facturar.

El lector independiente (`trials/` + `netlify/`) no cambió.
