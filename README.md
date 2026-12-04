# Eloísa — Atenciones Previas (Panel Lateral)

Extensión de Google Chrome (Manifest V3) para **`https://clinicohangaroa.eloisa.cl/main`** que agrega un **Panel Lateral nativo de Chrome** minimalista para revisar las **atenciones previas y el contenido clínico completo** de los pacientes que has atendido.

## Funcionalidades principales (`v2.4.2`)

- **Compatible con Eloísa a cualquier ancho (`eloisa-compat.css`):** elimina el bloqueo de pantalla mínima de Eloísa (`minWidth: 1010px`) para trabajar junto al Panel Lateral sin cortes.
- **Lista principal ultra-compacta con iconos PDF, candado y renderizado progresivo:** cada fila muestra **Nombre + 1 apellido** (nombre legal completo en tooltip y cabecera clínica), **candado abierto (`🔓`)** justo al lado del nombre si la atención no ha sido cerrada, **Fecha y Hora**, **RUN · Edad compacta (`53a`)** e **iconos pequeños clicables (`Rx`, `OA`, `IC`, `Ex`)** sin contadores para abrir e imprimir el PDF asociado al episodio. Renderiza en bloques progresivos de 80 filas al hacer scroll para mantener fluidez incluso con 500–1.000 atenciones.
- **Soporte para rangos mayores a 100 días (`6 meses`, `1 año` o fechas personalizadas):** divide automáticamente las consultas en tramos contiguos de 90 días (en lotes paralelos) para evitar el error `400` de Eloísa (*«Rango de fechas supera los 100 días»*) sin perder ni duplicar atenciones.
- **Hidratación completa de recetas y documentos en «Mis atenciones»:** resuelve en lote los `IdUsuario` y el estado abierto/cerrado mediante `Atencion/?paramsFiltro=IdsCita=...` e hidrata progresivamente `HistorialAtencion` por paciente (en segundo plano con concurrencia acotada máx. 3 y en paralelo al abrir cualquier detalle o activar filtros de IC), garantizando que recetas, prescripciones, órdenes de atención e interconsultas aparezcan siempre igual que en «Historial».
- **Visor clínico ultra-limpio y sin barras innecesarias:**
  - Botón **Ampliar visor clínico (`⤢`/`⤡`)** integrado directamente en la barra superior (sin barra intermedia de *Fijada* ni botones `↑`/`↓` redundantes; los atajos de teclado `↑`/`↓` y `Esc` siguen activos).
  - Encabezado de 2 líneas con candado abierto junto al nombre si sigue abierta, icono sutil cuando la atención fue realizada por ti, **RUT clicable directo** que copia el formato **`RUTCONDV` sin puntos ni guion** (puros dígitos + DV), menú desplegable de impresión e icono de historial.
  - **Menú de acciones clínicas (`📋+ ▾`) en el encabezado del paciente**: permite emitir directamente desde cualquier paciente seleccionado (formateando automáticamente el nombre como **primer nombre + apellido paterno + apellido materno**, sin segundo nombre):
    - **Orden de laboratorio (Hospital Hanga Roa)**: autocompleta nombre, RUT, fecha de nacimiento, diagnóstico, médico tratante y procedencia ambulatoria (`Policlínico` / `Urgencia`), con selección de procedencia, FONASA A–D, PRAIS, buscador con abreviaturas clínicas, grupos guardados locales (`Mis grupos`), número de copias e impresión del formulario oficial HHR.
    - **Orden de imágenes (3 formularios oficiales)**: modal interactivo equivalente con pestañas para **Solicitud de Imagenología**, **Encuesta Medio Contraste** y **Consentimiento Informado**, autocompletados con datos del paciente y médico, marcado interactivo (`Cruz ×`, `Texto`, `Deshacer`, teclado), ajuste `Ancho / Hoja completa` y generación de PDF oficial rellenado con `pdf-lib` (individual o combinado **3 en 1**).
  - **Impresión confiable en Chrome y Opera**: en Opera (donde el Panel Lateral bloquea la impresión directa de PDFs embebidos), `Imprimir` abre automáticamente una copia con acción `/OpenAction /Print` en una pestaña completa desacoplada para imprimir sin descargar.
  - **Menú de impresión clínica (`🖨 ▾`)**: permite elegir entre **Imprimir atención actual** (PDF oficial `ImpresionAtencion` de Eloísa), **Imprimir todas las atenciones médicas** (filtrado inteligente por instrumento médico en formato A4 limpio) o **Imprimir toda la ficha clínica** (consolidado completo con antecedentes y evoluciones listo para imprimir o guardar como PDF).
  - Barra visible en la misma pantalla indicando al instante si existe **Receta (`Rx`)**, **Orden de atención (`OA`)**, **Interconsulta (`IC`)** y **Exámenes (`Ex`)**, con botón directo de **impresión en pantalla** (sin botón redundante de descarga en recetas) y botón *Reintentar* ante errores de red.
  - **Recetas limpias en 1 línea clara por fármaco** (título **Recetas**, misma tipografía que el motivo de consulta `MC`, sin repetir etiquetas de la receta como `Crónica`/`Otras crónicas`/`Morbilidad` debajo de cada fármaco, sin «de la Receta Nº …», y sin estados ruidosos de `Pendiente` ni `Por Despachar` en ninguna parte de la extensión), **Indicaciones y controles deduplicados**, **Diagnósticos limpios en 1 línea**, motivo de consulta inline (`MC: texto`), y sin bloques voluminosos de *Derivaciones / Interconsultas* ni *Actividades registradas*.
- **Detección automática de sesión sin polling pesado**: reutiliza la sesión activa de `clinicohangaroa.eloisa.cl` (token confinado exclusivamente en `content.js`). Al cerrar sesión en Eloísa, limpia los datos clínicos de memoria automáticamente.
- **Navegación y filtros clínicos dinámicos (`☰`)**: buscador instantáneo (`/`), selector compacto de rango (`Hoy`, `7d`, `30d`, `90d`, `6m`, `1 año` o fechas personalizadas) y panel desplegable para alternar *Atenciones / Por paciente*, filtrar por **Tipo / Especialidad** (con agrupación automática de Telemedicina: *Telereumatología*, *Telegastroenterología*, *Telenefrología*, etc., además de cada tipo exacto) y filtrar por **Interconsultas emitidas (IC)** (*cualquier IC emitida* o una especialidad específica) con píldoras removibles de filtros activos.
- **Selección directa con 1 clic**:
  - Haz **clic** sobre cualquier atención para abrirla en el visor (doble clic para ampliar a pantalla completa; `↑`/`↓` para recorrer la lista).
- **Contenido clínico completo y copia rápida por sección**:
  - Muestra **Diagnósticos**, **Anamnesis**, **Recetas** (con **Copiar activos** en formato clínico ultra-breve en una línea separada por comas, ej. `Espironolactona 25 mg: 1.5 comp/d, Omeprazol 20 mg: 1 cap/d`), **Indicaciones y órdenes internas**, **Exámenes y pruebas**, **Examen físico**, **Formularios clínicos**, **Antecedentes**, **Observaciones post-cierre** y **Enmendaciones**.
  - Botones de copia en 1 clic por sección (*Copiar diagnósticos*, *Copiar anamnesis*, *Copiar activos*) y clic en el **RUT** para copiar `RUTCONDV` sin puntos ni guion.
- **Historial completo del paciente + Cronología continua**:
  - Desde cualquier atención puedes abrir el historial del paciente (1, 2 o 5 años), filtrar *Solo mías* o activar **Cronología** para leer todas las evoluciones en un solo scroll continuo (y copiar un resumen longitudinal de las últimas 5 atenciones).
- **Caché de sesión solo en RAM (`chrome.storage.session`) + revalidación incremental:** al reabrir el Panel Lateral durante tu jornada, tus atenciones y documentos hidratados (`Rx`, `OA`, `IC`, filtros de Telemedicina) aparecen al instante (< 50 ms) sin escribir jamás datos clínicos al disco duro. En segundo plano revalida únicamente los últimos 7 días y cualquier atención que haya quedado abierta (`🔓`); el botón `↻` fuerza recarga completa. Se aísla por `nodeId + fnpId`, expira tras 4 h y se purga al instante al cerrar sesión en Eloísa (incluso con el panel cerrado) o al cerrar Chrome.
- **Resguardo clínico**:
  - Protección contra *race conditions* (`RequestGate` + `AbortController`) para no mezclar nunca datos entre pacientes al navegar rápido.
  - Cachés LRU acotadas solo en memoria (nunca persistidas en disco) y aviso explícito cuando Eloísa alcanza el tope de 600 atenciones.

## Atajos de teclado

| Atajo | Acción |
| :--- | :--- |
| `Alt + Shift + E` *(configurable en `chrome://extensions/shortcuts`)* | Abrir el Panel Lateral desde cualquier pestaña |
| `/` | Enfocar buscador instantáneo |
| `↑` / `↓` | Navegar atención anterior / siguiente |
| `Esc` | Cerrar visor PDF / menú de impresión / filtros / salir de cronología o pantalla completa |

## Arquitectura modular (ES Modules nativos, sin build step)

```text
├── manifest.json            # MV3, sidePanel, commands (Alt+Shift+E), host_permissions
├── background.js            # Service worker: selección de pestaña Eloísa + auto-inyección
├── content.js               # Puente same-origin inyectable (createContentBridge + AUTH_ACTION_HANDLERS)
├── eloisa-compat.css        # Elimina bloqueo de ancho mínimo (.rescheck-modal) en Eloísa
├── lib/
│   ├── lru.js               # LruCache acotado con onEvict + RequestGate anti-race-condition
│   ├── rayen-contracts.js   # Fuente única de verdad (chunking >100d, ReportePDF, estado abierto)
│   └── clinical/            # Dominio clínico ESM modular (formatters, prescriptions, normalizer, documents, queries, types)
├── ui/
│   ├── bridge.js            # Cliente RPC hacia background.js
│   ├── dom.js               # Render XSS-safe (textContent), iconos SVG, debounce y resaltado
│   ├── store.js             # Estado canónico reactivo del panel lateral (testeable en Node)
│   ├── session-cache.js     # Caché RAM de sesión (TTL 4h, aislamiento por profesional, cero disco)
│   ├── filter-bar.js        # Filtros clínicos dinámicos (Telemedicina/tipo, IC, píldoras y progreso)
│   ├── hydrator.js          # Cola de hidratación en segundo plano con concurrencia acotada (máx. 3)
│   ├── pdf-viewer.js        # Modal PDF/impresión, pestañas, descarga y caché LRU de Blobs
│   ├── print-document.js    # Constructor XSS-safe + controlador de impresión (atención / médicas / ficha)
│   ├── shortcuts.js         # Atajos de teclado y divisor redimensionable
│   ├── list-view.js         # Lista ultra-compacta con renderizado progresivo (bloques de 80)
│   └── detail-view.js       # Visor clínico modular + cronología longitudinal
├── styles/                  # CSS por capas (tokens, layout, list, detail, modal) importado por sidepanel.css
├── sidepanel.html / .css / .js
└── tests/                   # Suite unitaria (Node test runner: clinical, reliability, store, content-bridge, hydrator, dom)
```

## Instalación en Chrome

1. Abre Chrome y ve a `chrome://extensions/`.
2. Activa el **Modo de desarrollador** (esquina superior derecha).
3. Haz clic en **Cargar descomprimida** (*Load unpacked*).
4. Selecciona la carpeta del repositorio (`eloisa-atenciones-previas`).
5. Abre `https://clinicohangaroa.eloisa.cl/main`, inicia sesión y pulsa el ícono **Atenciones Previas** o `Alt + Shift + E`.

## Validación y pruebas

```bash
node --test tests/*.test.mjs
```

## Privacidad y seguridad

- Solo opera contra el origen oficial `https://clinicohangaroa.eloisa.cl/*`.
- No envía información clínica a ningún servidor externo.
- No persiste datos de pacientes en `chrome.storage` ni en disco (solo preferencias de interfaz).
