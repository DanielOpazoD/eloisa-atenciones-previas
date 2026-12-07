# Evaluación de la extensión (escala 1 a 7)

Regla de medida para decidir qué mejorar, con la lente *zen-tao-craft*: **hueso** (invariantes clínicas, identidad del dato, seguridad) nunca se recorta; **grasa** (capas especulativas, monolitos, duplicación, legado) se quita antes de agregar. Una nota sube solo con evidencia observable, nunca por agregar controles.

## Cómo se mide

| # | Variable | Peso | Qué mira |
| :-: | --- | :-: | --- |
| 1 | Fidelidad clínica e invariantes (*hueso*) | 20 % | Identidad de paciente/atención, frontera de PHI, desidentificación, fallo cerrado ante sesión o datos dudosos. |
| 2 | Seguridad y privacidad | 15 % | XSS, frontera MV3 única, permisos opcionales, remitentes, cifrado en el equipo, secretos fuera de errores. |
| 3 | Ergonomía real en consulta | 12 % | Menos clics y estados ambiguos, panel angosto (400 px), errores con salida clara. |
| 4 | Eficiencia y rendimiento | 8 % | Trabajo por interacción, red, memoria, un solo observador en la página. |
| 5 | Arquitectura, modularidad y claridad | 18 % | Archivos de 200–650 líneas, una responsabilidad por módulo, raíz de composición delgada, cero código muerto o duplicado. |
| 6 | Pruebas: señal y cobertura | 12 % | Pruebas sintéticas rápidas que fallan por la razón correcta; cobertura de lo que corre en producción. |
| 7 | Simplicidad operativa | 10 % | Un solo comando de validación, CI corto, documentación breve y vigente, cero hiper-gobernanza. |
| 8 | Tipado y facilidad de actualizar | 5 % | Contratos explícitos (JSDoc + `tsc`), poco `any`, cambios locales sin efectos a distancia. |

## Línea base — `v6.11.0` (`649b7f8`, 2026-12-07)

| # | Variable | Nota | Evidencia medida |
| :-: | --- | :-: | --- |
| 1 | Hueso | **6,5** | Contratos de Rayen en una sola fuente (`lib/rayen-contracts.js`), guardia PHI independiente en el *service worker*, desidentificación con pruebas, datos solo sintéticos. |
| 2 | Seguridad | **6,5** | 4 compuertas de higiene en CI (XSS, `chrome.` solo en `ui/bridge.js`, estado solo en `ui/store.js`, IDs del HTML), permisos opcionales por origen, `credentials: "omit"`, bóvedas AES-GCM. |
| 3 | Ergonomía | **6,0** | Dirección mínima y compacta; no se midió en vivo en esta evaluación (no sube ni baja). |
| 4 | Eficiencia | **6,2** | LRU + `RequestGate`, carga por tramos, un `MutationObserver`; sin paso de *build*. |
| 5 | Arquitectura | **5,2** | **22 archivos de producción sobre 800 líneas**, 5 sobre 1.150: `inpage/recipe-copier.js` 1.306, `ui/store.js` 1.254, `inpage/clinical-accelerators.js` 1.222, `sidepanel.js` 1.191 (`bindEvents` de 210 líneas, `updateHeaderUI` de 134), `content.js` 1.064. Fronteras sanas; código muerto casi nulo (2 funciones) y duplicación baja. |
| 6 | Pruebas | **6,0** | 332 pruebas en 1,6 s, cobertura de línea 70–100 % por archivo. **`sidepanel.js` no lo carga ninguna prueba**; ramas débiles en `data-loader.js` (36 %), `clinical-accelerators.js` (46 %), `anamnesis-editor-modal.js` (49 %). |
| 7 | Simplicidad operativa | **6,4** | `scripts/check.sh` (94 líneas) idéntico a CI, un *job* de ~25 s, 6 documentos. Baja por la tabla de versiones de `ARCHITECTURE_MAP.md`: filas de miles de caracteres que repiten el historial de git. |
| 8 | Tipado | **5,3** | `tsc` con `strictNullChecks` al 100 %, pero `strict: false`, `noImplicitAny: false` y 538 usos de `any`. |
| | **Total ponderado** | **6,1** | 6,05 |

**Lectura:** el hueso es sólido y casi no hay grasa clásica (código muerto, duplicación, scripts que vigilan scripts). La brecha está en el **tamaño y la responsabilidad de unos pocos módulos**: ahí se concentra el costo de entender y cambiar el código, y ahí está la raíz de composición que ninguna prueba toca.

## Estado actual — `v6.13.0` (2026-12-07)

| # | Variable | Línea base | Hoy | Qué lo movió |
| :-: | --- | :-: | :-: | --- |
| 1 | Hueso | 6,5 | **6,95** | Un solo transporte Rayen; identidad sin adivinar; **12/12 lectores** con `onSessionLost`; aislamiento por clínico (`nodeId:fnpId`) en cuenta Firebase y moldes; opt-in local-first para moldes clínicos en la nube; contratos de dominio tipados (`Attention`, `SanitizedSession`, `EmittedDocument`). |
| 2 | Seguridad | 6,5 | **6,9** | Toda escritura clínica en un archivo; aislamiento estricto entre clínicos en boxes compartidos; redacción de `requestUri`/OAuth en errores Firebase; cero datos clínicos en Firebase por defecto; guardias HTTP/PDF/lotes de `lib/syslab.js` probadas al 81,9 % de ramas. |
| 3 | Ergonomía | 6,0 | **6,5** | Verificado visualmente en Chrome *headless* a 400 px (claro y oscuro): contraste WCAG AAA en pills activos de topbar oscuro (`1,44:1 → 7,73:1`), banner de Preconsulta oculto sin Firebase, elipsis limpia y espaciado de *Redactar en Eloísa*. Sigue pendiente verificación de humo en consulta real (`docs/SMOKE_CHECKLIST.md`) para 6,8+. |
| 4 | Eficiencia | 6,2 | **6,65** | Benchmark real de **400 atenciones / 200 pacientes** en Chrome *headless* (`tests/panel-boot.test.mjs`): corte progresivo verificado (`80/400` filas DOM iniciales), agrupar por paciente `5,6 ms`, filtro de estado `2,4 ms`, limpiar búsqueda `8,0 ms`, cambio a tema oscuro `5,0 ms` (todo bajo 1 fotograma de 16,6 ms). |
| 5 | Arquitectura | 5,2 | **6,75** | Separación limpia de capas mezcladas en MMRAD (`lib/mmrad-parser.js` 676 + `lib/mmrad.js` 420; `ui/mmrad-results-view.js` 536 + `ui/mmrad-modal.js` 420) y SYSLAB (`ui/syslab-config-store.js` 189 + `ui/syslab-modal.js` 853), retiro de código muerto/preflight duplicado en `lib/syslab.js`, manteniendo intacto el hueso cohesivo (`ui/store.js`, `deidentify.js`). |
| 6 | Pruebas | 6,0 | **6,95** | 332 → **387 pruebas** en 1,6 s; cobertura real sin `vendor/` **90,50 % líneas · 71,13 % ramas · 79,24 % funciones**; ramas >76 % en los 4 módulos clínicos/red críticos (`data-loader` 85,9 %, `syslab` 81,9 %, `anamnesis-editor-modal` 79,0 %, `rayen-action-handlers` 76,9 %) + benchmark de 400 filas en Chrome real. |
| 7 | Simplicidad operativa | 6,4 | **6,8** | `scripts/check.sh --coverage` excluye `vendor/**` y `tests/**`, solo 2 `jsconfig` (`jsconfig.json` + `jsconfig.strict.json`), CI de ~19 s, cero build step, documentación y ADRs vigentes. |
| 8 | Tipado | 5,3 | **6,8** | `jsconfig.strict.json` activo en CI con `noImplicitAny: true` + `strictNullChecks: true` en el **100 % de `lib/` (dominio clínico, IA y transportes), `background.js` y `content.js`** (+ 4 módulos del puente `inpage/`): **0 errores**, **0 `@ts-ignore`**, y tipos canónicos `Attention` / `SanitizedSession` / `EmittedDocument` vía `@import` en 9 módulos clave de `lib/clinical/`. |
| | **Total ponderado** | **6,1** (6,05) | **6,8** (6,81) | |

**Verificación en Opera real (v6.11.3) y Chrome *headless* (v6.12.0–v6.13.0):** recarga en Opera con sesión real de Eloísa verificada en `v6.11.3`; renderizado visual de `sidepanel.html` a 400 px (claro y oscuro) verificado por capturas CDP en `v6.12.0`; rendimiento con 400 atenciones sintéticas verificado en Chrome *headless* real en `v6.13.0`.

## Qué falta para 6,9+

1. **Ergonomía y Hueso en vivo (32 % combinado)**: ejecutar `docs/SMOKE_CHECKLIST.md` (2 minutos) en consulta real y capturar si existe algún caso real donde `Atencion` abierta y `Cita` completada (o viceversa) se contradigan para zanjar la última regla abierta de `lib/clinical/scheduled.js`.
2. **Tipado (5 %)**: extender `noImplicitAny: true` a `ui/` y el resto de `inpage/` solo si se decide cubrir vistas DOM sin sacrificar legibilidad.

## Historial

| Fecha | Cambio | Nota |
| --- | --- | :-: |
| 2026-12-07 | Línea base y retiro de 2 funciones muertas (`hasHostPermissions`, `buildDedupeFindingKey`). | 6,1 |
| 2026-12-07 | #97: cabecera y búsqueda fuera de `sidepanel.js` (1.191 → 971 líneas) a `ui/header-bar.js` y `ui/search-bar.js`, con pruebas; una sola comparación de identidad de paciente (`isSamePatient`). Arquitectura 5,2 → 5,4; Pruebas 6,0 → 6,1. | 6,1 (6,10) |
| 2026-12-07 | v6.11.1: `ui/store.js` (1.254 → 1.076) delega las reglas de un registro a `lib/clinical/record-updates.js` y las preferencias a `ui/preferences.js`; memo único con `clear()`. Corrige un dato desactualizado real: con la agenda futura en pantalla, la anamnesis recién guardada no se veía. Hueso 6,5 → 6,6; Arquitectura 5,4 → 5,6; Pruebas 6,1 → 6,2. | 6,2 (6,17) |
| 2026-12-07 | Documentación: un solo catálogo de archivos (estaban duplicados y desfasados en 13 módulos), historial a una línea por versión (19,5 KB → 2 KB), títulos sin número de versión. `ARCHITECTURE_MAP.md` + `README.md`: 92 KB → 74 KB. Simplicidad operativa 6,4 → 6,7. | 6,2 (6,20) |
| 2026-12-07 | «Copiar diagnósticos previos» sale de `inpage/clinical-accelerators.js` (1.222 → 464) a `inpage/diagnosis-copier.js` (828), gemelo de `recipe-copier.js`; paridad manifiesto ↔ `background.js` intacta. Arquitectura 5,6 → 5,8. | 6,2 (6,24) |
| 2026-12-07 | `inpage/recipe-copier.js` (1.306 → 907) deja en `inpage/recipe-form-driver.js` (420) lo que escribe en los cajones de Eloísa; prueba de orden de carga en la página. Arquitectura 5,8 → 6,0. | 6,3 (6,27) |
| 2026-12-07 | Las únicas acciones que escriben en Eloísa (lectura fresca + `PUT` de anamnesis, con su candado *single-flight*) pasan de `inpage/rayen-action-handlers.js` (1.044 → 887) a `inpage/rayen-write-handlers.js` (187), código idéntico byte a byte: toda escritura clínica se audita en un archivo. Seguridad 6,5 → 6,6; Arquitectura 6,0 → 6,1. | 6,3 (6,31) |
| 2026-12-07 | `inpage/encounter-ux.js` (981 → 678) deja el teclado (`Ctrl/Cmd+S` y la paleta `Ctrl/Cmd+K`) en `inpage/encounter-quick-nav.js` (357), que recibe las 3 funciones de sección que usa. El JS más grande de la página es ahora `recipe-copier.js` (907). Arquitectura 6,1 → 6,2. | 6,3 (6,33) |
| 2026-12-07 | `tests/panel-boot.test.mjs`: el panel real (`sidepanel.html` + `sidepanel.js`) arranca en Chrome headless con API de extensión falsa y datos sintéticos; verifica conexión, cabecera, banner, lista filtrada por RUN y cero errores de consola (1,1 s). Probado que falla ante un error de cableado real (uso antes de declarar). Cierra el hueco «`sidepanel.js` no lo carga ninguna prueba». Pruebas 6,2 → 6,6. | 6,4 (6,37) |
| 2026-12-07 | #105: la barra de filtros cablea sus propios controles (fechas, cajón de opciones, vista, selects, limpiar); `sidepanel.js` 972 → 918, con prueba de los controles. Arquitectura 6,2 → 6,25. | 6,4 (6,38) |
| 2026-12-07 | #106: un solo transporte Rayen (`sendRayen`) para JSON y PDF: 410, recuperación de token ante 401/412 y reintento transitorio quedan en un lugar en vez de dos copias; `content.js` 1.064 → 988. Prueba nueva del PDF ante 412/410 que pasa igual contra el código anterior (mismo comportamiento, ahora fijado). Hueso 6,6 → 6,7; Arquitectura 6,25 → 6,35. | 6,4 (6,41) |
| 2026-12-07 | `tests/rayen-write-handlers.test.mjs`: el único archivo que escribe en Eloísa pasa de 77 % de líneas / 49 % de ramas a 100 % / 90 %. Cada rechazo (sin ID, sin TimeStamp, texto vacío, paquete imposible) se prueba **sin `PUT`**; la lectura previa se detiene ante sesión expirada y cae al ID de atención si la cita no responde. Verificado que falla si se quita la guarda de texto vacío. Pruebas 6,6 → 6,7. | 6,4 (6,43) |
| 2026-12-07 | «Sesión perdida» (sin pestaña, sin sesión o expirada → pantalla de conexión) pasa de 6 condiciones copiadas en 3 archivos a `isSessionLost` junto a `ERROR_CODES`, con prueba en `data-loader`. Arquitectura 6,35 → 6,4. | 6,4 (6,44) |
| 2026-12-07 | v6.11.2: pruebas de las 4 lecturas del paciente abierto en Eloísa (campo RUN + «Nombre legal», fila seleccionada, encabezado «Historia clínica de …», insignia con RUN), en su orden de confianza; líneas 75 → 94 %. Encontraron un defecto real: el nombre leído del encabezado arrastraba el RUN (`Paciente … 12.345.678-5`) y así se mostraba en «En Eloísa»; corregido. Hueso 6,7 → 6,75; Pruebas 6,7 → 6,75. | 6,5 (6,45) |
| 2026-12-07 | v6.11.3: cuando Eloísa muestra el nombre del paciente pero no su RUN, los copiadores de recetas y diagnósticos lo resolvían por **prefijo de caracteres** y tomaban la **primera** coincidencia: «Juan» calzaba con «Juana …» y, con dos personas de nombre parecido, se ofrecían las recetas de la primera. Ahora el nombre calza palabra por palabra y, si calza con más de una persona, no se adivina: se pide el RUN (la salida que el copiador ya tenía). Prueba que falla en 3 de 4 casos contra el código anterior. Hueso 6,75 → 6,85; Pruebas 6,75 → 6,8. | 6,5 (6,48) |
| 2026-12-07 | v6.11.5 (decisión del usuario): sin pestaña de Eloísa, sin sesión o sesión vencida llevan a la pantalla de conexión desde **toda** lectura —detalle, historial, hidratación, datos del paciente, adjuntos, PDF, historial para imprimir, precontrol—, no solo desde la lista; antes, 9 lecturas solo reconocían «vencida» y dejaban el espacio de trabajo abierto con un error local. El aviso se llama igual en todos lados (`onSessionLost`, antes dos nombres). `tests/session-lost.test.mjs` recorre las 9 lecturas con los 3 códigos y un error común; cada una falla si se vuelve a la condición anterior. Hueso 6,85 → 6,9; Arquitectura 6,4 → 6,45. | 6,5 (6,50) |
| 2026-12-07 | v6.12.0 (3 PRs: #113, #114 y #115): aislamiento estricto de la cuenta Firebase por clínico (`nodeId:fnpId`) en boxes compartidos + cierre de los 3 últimos lectores `onSessionLost` (12/12) + limpieza de `accountTickTimer` + redacción OAuth/`requestUri`; contraste WCAG AAA en pills activos de topbar oscuro (`1,44:1 → 7,73:1`, con guard automático en `visual-system.test.mjs`), banner de Preconsulta oculto sin Firebase (entrada en `Acciones ▾` y `Ctrl/Cmd+K`), opt-in explícito (apagado por defecto) para subir moldes cifrados a Firebase, elipsis limpia en chips y espaciado de *Redactar en Eloísa*; `scripts/check.sh --coverage` sin `vendor/` (89,27 % líneas reales) y `jsconfig.clinical.json` con `noImplicitAny: true` en el 100 % de `lib/clinical/` (418 → 0 errores, 0 `@ts-ignore`). | 6,7 (6,72) |
| 2026-12-07 | v6.13.0 (3 PRs: #116, #117, #118 + cierre): cobertura >76 % de ramas en los 4 módulos clínicos/red críticos (`lib/syslab.js` 81,9 %, `ui/data-loader.js` 85,9 %, `ui/anamnesis-editor-modal.js` 79,0 %, `inpage/rayen-action-handlers.js` 76,9 %; global 90,50 % líneas / 71,13 % ramas) y limpieza de código muerto/preflight duplicado en `lib/syslab.js`; contratos reales `Attention` / `SanitizedSession` / `EmittedDocument` en `lib/clinical/` y `jsconfig.strict.json` con `noImplicitAny: true` en 100 % de `lib/`, `background.js` y `content.js` (438 → 0 errores, 0 `@ts-ignore`); separación limpia de `lib/mmrad-parser.js`, `ui/mmrad-results-view.js` y `ui/syslab-config-store.js`; y benchmark real de 400 filas en Chrome *headless* (`80/400` filas DOM iniciales, agrupar `5,6 ms`, filtro `2,4 ms`, limpiar búsqueda `8,0 ms`, tema oscuro `5,0 ms`). | 6,8 (6,81) |
