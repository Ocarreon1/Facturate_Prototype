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
