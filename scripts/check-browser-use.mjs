// Prueba la clave de Browser Use sin tickets ni datos: abre example.com y detiene el navegador. Uso: npm run check:browser
import { BrowserUseClient } from "../demo/core/browser-use-client.mjs";

if (!process.env.BROWSER_USE_API_KEY) { console.error("Falta BROWSER_USE_API_KEY en el archivo .env"); process.exit(1); }
try {
  const r = await new BrowserUseClient({ apiKey: process.env.BROWSER_USE_API_KEY }).selfCheck();
  console.log(r.ok ? "Funciona: la página abrió y el navegador se detuvo." : r.problem); process.exitCode = r.ok ? 0 : 1;
} catch (e) { console.error(e.message); process.exitCode = 1; }
