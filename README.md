# Eloísa — Atenciones Previas (Panel Lateral)

Extensión de Google Chrome (Manifest V3) para **`https://clinicohangaroa.eloisa.cl/main`** que agrega un **Panel Lateral nativo de Chrome** minimalista para revisar las **atenciones previas y el contenido clínico completo** de los pacientes que has atendido.

## Funcionalidades principales (`v2.1.0`)

- **Compatible con Eloísa a cualquier ancho (`eloisa-compat.css`):** elimina el bloqueo de pantalla mínima de Eloísa (`minWidth: 1010px`) para trabajar junto al Panel Lateral sin cortes.
- **Lista principal ultra-compacta con iconos PDF, candado y renderizado progresivo:** cada fila muestra **Nombre + 1 apellido** (nombre legal completo en tooltip y cabecera clínica), **candado abierto (`🔓`)** justo al lado del nombre si la atención no ha sido cerrada, **Fecha y Hora**, **RUN · Edad compacta (`53a`)** e **iconos pequeños clicables (`Rx`, `OA`, `IC`, `Ex`)** sin contadores para abrir e imprimir el PDF asociado al episodio. Renderiza en bloques progresivos de 80 filas al hacer scroll para mantener fluidez incluso con 500–1.000 atenciones.
- **Soporte para rangos mayores a 100 días (`6 meses`, `1 año` o fechas personalizadas):** divide automáticamente las consultas en tramos contiguos de 90 días (en lotes paralelos) para evitar el error `400` de Eloísa (*«Rango de fechas supera los 100 días»*) sin perder ni duplicar atenciones.
- **Hidratación completa de recetas y documentos en «Mis atenciones»:** resuelve en lote los `IdUsuario` y el estado abierto/cerrado mediante `Atencion/?paramsFiltro=IdsCita=...` e hidrata progresivamente `HistorialAtencion` por paciente (en segundo plano con concurrencia acotada máx. 3 y en paralelo al abrir cualquier detalle), garantizando que recetas, prescripciones, órdenes de atención e interconsultas aparezcan siempre igual que en «Historial».
- **Visor clínico compacto y sin repeticiones:**
  - Encabezado de 2 líneas (con candado abierto junto al nombre si sigue abierta e icono sutil cuando la atención fue realizada por ti; botones compactos `RUN`, ir a Eloísa, impresora PDF e icono de historial).
  - Barra visible en la misma pantalla indicando al instante si existe **Receta (`Rx`)**, **Orden de atención (`OA`)**, **Interconsulta (`IC`)** y **Exámenes (`Ex`)**, cada una con impresión en pantalla, descarga directa de PDF vía `ReportePDF` y botón *Reintentar* ante errores de red.
  - **Recetas simplificadas en 1 línea clara por fármaco** (sin texto redundante ni «de la Receta Nº …», priorizando la indicación posológica del clínico), **Indicaciones y controles deduplicados** (sin repetir 3 veces la misma orden interna), **Diagnósticos limpios en 1 línea**, motivo de consulta inline (`MC: texto`), y sin bloques voluminosos de *Derivaciones / Interconsultas* ni *Actividades registradas*.
- **Detección automática de sesión sin polling pesado**: reutiliza la sesión activa de `clinicohangaroa.eloisa.cl` (token confinado exclusivamente en `content.js`). Al cerrar sesión en Eloísa, limpia los datos clínicos de memoria automáticamente.
- **Interfaz minimalista de una sola barra**: buscador instantáneo (`/`), selector compacto de rango (`Hoy`, `7d`, `30d`, `90d`, `6m`, `1 año` o fechas personalizadas) y panel desplegable discreto para alternar *Atenciones / Por paciente* y *Solo con anamnesis*.
- **Clic para fijar + vista previa al pasar el cursor (hover)**:
  - Con `👁 Hover` activo, pasar el cursor sobre cualquier atención previsualiza su contenido de inmediato.
  - Al hacer **clic**, queda fijada para leer y copiar con calma (`Esc` o nuevo clic para soltar; doble clic para ampliar a pantalla completa).
- **Contenido clínico completo y copia rápida por sección**:
  - Muestra **Diagnósticos**, **Anamnesis**, **Recetas y prescripciones** (estado, HEARTS, suspendidos), **Indicaciones y órdenes internas**, **Exámenes y pruebas**, **Derivaciones/Interconsultas**, **Examen físico**, **Formularios clínicos**, **Antecedentes**, **Observaciones post-cierre** y **Enmendaciones**.
  - Botones de copia en 1 clic por sección (*Copiar diagnósticos*, *Copiar anamnesis*, *Copiar activos*) y *RUN* / *Ir a Eloísa + RUN*.
- **Historial completo del paciente + Cronología continua**:
  - Desde cualquier atención puedes abrir el historial del paciente (1, 2 o 5 años), filtrar *Solo mías* o activar **Cronología** para leer todas las evoluciones en un solo scroll continuo (y copiar un resumen longitudinal de las últimas 5 atenciones).
- **Resguardo clínico y privacidad**:
  - **Modo privacidad (`🔒`)** manual + **auto-difuminado tras 10 minutos de inactividad**.
  - Protección contra *race conditions* (`RequestGate` + `AbortController`) para no mezclar nunca datos entre pacientes al navegar rápido.
  - Cachés LRU acotadas solo en memoria (nunca persistidas en disco) y aviso explícito cuando Eloísa alcanza el tope de 600 atenciones.

## Atajos de teclado

| Atajo | Acción |
| :--- | :--- |
| `Alt + Shift + E` *(configurable en `chrome://extensions/shortcuts`)* | Abrir el Panel Lateral desde cualquier pestaña |
| `/` | Enfocar buscador instantáneo |
| `↑` / `↓` | Navegar atención anterior / siguiente |
| `Esc` | Cerrar menú de filtros / salir de cronología o pantalla completa / soltar nota fijada / desbloquear privacidad |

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
│   ├── store.js             # Estado canónico inmutable del panel lateral (testeable en Node)
│   ├── hydrator.js          # Cola de hidratación en segundo plano con concurrencia acotada (máx. 3)
│   ├── pdf-viewer.js        # Modal PDF, pestañas, impresión/descarga y caché LRU de Blobs
│   ├── shortcuts.js         # Atajos de teclado, divisor redimensionable y auto-privacidad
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
