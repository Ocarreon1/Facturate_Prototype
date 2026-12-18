# Factúrate — resumen ejecutivo de la propuesta

**Para:** Diego · **Tipo:** propuesta, sin cambios de código · **Detalle:** `ARQUITECTURA_OBJETIVO.md` y `ANALISIS_BRECHAS.md` (misma carpeta).

---

## La promesa

> Para cualquier comercio con facturación en línea **y ticket vigente el día de la solicitud**, dado el ticket y el perfil fiscal, un sistema general pide la factura y **solo pide ayuda a la persona cuando una puerta la exige** (crear cuenta, contraseña, MFA, CAPTCHA no resuelto, dato guardado que no coincide).

Herramienta general con **curva de aprendizaje por sitio**; no una colección de scrapers hechos a mano.

## La idea en una frase

Separar **lo que varía** (conocimiento por comercio = *recetas de datos*; valores del ticket) de **lo que no varía** (un **motor universal**: observar → llenar → releer → detenerse antes del único clic → pedir ayuda si hay puerta → confirmar con el texto del portal). Así, el conocimiento por comercio se vuelve **dato que el sistema acumula**, no código que una persona escribe.

## El bucle que hace que sea general

```
Leer (IA, por ticket) → Resolver receta (sin IA) →
   ├─ hay receta confiable → EJECUTOR sin IA
   └─ no hay / confianza caída → EXPLORADOR (IA fuerte) PROPONE una receta
→ Almacén de recetas (versionadas, con evidencia)
→ PROMOCIÓN con evidencia → el sitio pasa a automático, sin IA
```

La exploración es el **maestro**; la receta es el **alumno**. Con el tiempo se usa la ruta sin IA más y la IA menos.

## Dónde entra Browserless

Como **un par de manos reemplazables** detrás de un puerto (`Browser`), **no** como la estrategia ni como el protocolo del agente. Su pieza irreemplazable es el **enlace en vivo** para que la persona resuelva la puerta **en la misma sesión**. Se conduce por **fases** (una llamada, esperas por condición), no comando por comando (el ida y vuelta de ~1 s es la causa raíz de las teclas perdidas y del total borrado).

## En qué se diferencia del pipeline actual (fundamental, no solo método)

| Eje | Pipeline actual | Arquitectura objetivo |
| --- | --- | --- |
| Unidad de conocimiento | Archivo TS por comercio | **Receta (dato)** que el sistema aprende |
| Experto | Diego lee cada portal | **Explorador (IA)** para sitios nuevos |
| IA en el bucle | Conduce el navegador cada paso | **Fuera** del bucle; estado estable **sin IA** |
| «Listo» | «El script funciona» | «La receta se **promovió** por evidencia» |
| Acoplamiento | Browserless MCP = agente | Browserless = **adaptador** del puerto |
| Producto | Automatización en algunos sitios | **Motor general + repositorio de recetas** |

Metodológico: esperas por condición (arregla truncamientos y el total «02.00»), recetas versionadas con **decaimiento**, ejecución **durable** (cola/cron), evidencia y reintento por paso.

## Lo que ya existe (no empezar de cero)

`arch/v2-engine` tiene **~70% del esqueleto**: recetas como datos (`engine/recipes`), ejecutor Puppeteer con ensayo/envío y esperas por condición, ciclo de vida con `reserveSubmit`/`valuesDigest`/`uncertain`, Worker propio con **Queues + Cron + correo entrante** y conciliación de XML. Hay incluso un **ensayo real de La Comer (10 dic 2026)** que llegó a un clic antes de facturar con todos los campos releídos bien.

Además, la **auditoría de dic 2026** (rama `audit/2026-12-low-hanging`) está bien hecha y ya validada: normalizador único de fecha/importe, lectura multi-proveedor con reintento y escalamiento, guardia del envío final, La Comer por descripción de uso. Su **código se conserva**; su **parche** quedó desfasado (usa `tool_choice` donde el código ya usa `output_config.format`) y **no debe reaplicarse tal cual**.

## Lo que falta de verdad

1. **Bucle exploración→receta→promoción** (lo único que vuelve «general» al motor). No existe.
2. **Puerto `Browser`** abstracto (hoy acoplado a Browserless).
3. **Recetas en D1** con versiones, evidencia, aprobaciones, contadores y **decaimiento**.
4. **Puertas como datos** (`accountRequired`, `savedDataSource`, `captcha`, `deadline`, `singleClickEmits`).
5. **Modelo de amenazas de la receta** (la receta generada por IA es dato no confiable).
6. **Mejoras del `main`** ya cubiertas por v2 (durable, correo) o a migrar.

## Decisiones tomadas por el fundador (ya fijadas)

- **Dos cadenas de modelos**, por rol: lectura (barato + escalamiento) y exploración (fuerte + proveedor alterno), agnósticas al proveedor, **Anthropic primero**.
- **Umbral de promoción:** **producción 3 ensayos limpios + 3 aprobaciones humanas**; **fase de prueba 1 + 1**. Es **parámetro de entorno**, se sube a producción antes de exponer a terceros.
- **Alcance de aprobación:** promoción **global** de la solidez estructural + autorización **por persona** en su primer envío real (usa el `valuesDigest` que ya existe).
- **Despliegue:** Worker v2 **en paralelo** con Sites; **La Comer** como primer bucle completo.

## Límites que se piden escuchar (para que la promesa no mienta)

- «Todos los sitios» no es el día uno: sitios nuevos corren en **exploración asistida** hasta promoverse. Prometemos que el **proceso generaliza**, no éxito inmediato y desatendido en cualquier portal.
- **Crear cuenta** es ilimitado e irreversible en el comercio: siempre lo autoriza una persona, una vez por sitio; **nunca se fabrica**.
- Algunos portales **combaten** la automatización (bots, proxy residencial; La Comer ya lo mostró): se trata como **puerta con camino humano**, no como algo a «vencer».
- **«Solicitud pedida» ≠ «XML recibido»**: el éxito se basa en el **texto del portal** y se cierra con el correo/archivo; la IA **no declara éxito**.
- El **desvío** de portales es permanente: la confianza **decae** por diseño.

## Próximos pasos sugeridos (al aprobarse la dirección)

1. Fijar **IDs de modelo** por rol (con los tokens de Anthropic).
2. Diseñar (no implementar aún): esquema de receta en D1, interfaz `Browser`, máquina de estados de promoción.
3. Desplegar el Worker v2 en **paralelo** y correr el **primer bucle completo en La Comer** con umbral **1+1**.
4. Antes de exponer a terceros: subir a **3+3**, re-evaluar recetas promovidas y revisar privacidad/legal.
