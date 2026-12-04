# Eloísa — Atenciones Previas (Panel Lateral)

Extensión de Google Chrome (Manifest V3) para **`https://clinicohangaroa.eloisa.cl/main`** que agrega un **Panel Lateral nativo de Chrome** minimalista para revisar las **atenciones previas y el contenido clínico completo** de los pacientes que has atendido.

## Funcionalidades principales (`v1.7.0`)

- **Compatible con Eloísa a cualquier ancho (`eloisa-compat.css`):** elimina el bloqueo de pantalla mínima de Eloísa (`minWidth: 1010px`) para trabajar junto al Panel Lateral sin cortes.
- **Lista lateral ultra-compacta:** cada fila muestra estrictamente **Nombre y apellidos, RUN, Edad, Fecha y Hora** (~36 px por fila).
- **Panel principal compacto con barra de prestaciones PDF:**
  - Encabezado de 2 líneas (con icono sutil cuando la atención fue realizada por ti, sin repetir tu nombre; botones compactos `RUN`, ir a Eloísa, impresora PDF e icono de historial).
  - Barra visible en la misma pantalla indicando al instante si existe **Receta (`Rx`)**, **Orden de atención (`OA`)**, **Interconsulta (`IC`)** y **Exámenes (`Ex`)**, cada una con impresión en pantalla y descarga directa de PDF vía `ReportePDF`.
  - Diagnósticos limpios en una sola línea (sin Confirmado/Sospecha/GES ni repeticiones), motivo de consulta inline (`MC: texto`) y sin cuadro de actividades registradas.
- **Detección automática de sesión sin polling pesado**: reutiliza la sesión activa de `clinicohangaroa.eloisa.cl` (token confinado exclusivamente en `content.js`). Al cerrar sesión en Eloísa, limpia los datos clínicos de memoria automáticamente.
- **Interfaz minimalista de una sola barra**: buscador instantáneo (`/`), selector compacto de rango (`Hoy`, `7d`, `30d`, `90d`, `6m`, `1 año` o fechas personalizadas) y panel desplegable discreto para alternar *Atenciones / Por paciente* y *Solo con anamnesis*.
- **Clic para fijar + vista previa al pasar el cursor (hover)**:
  - Con `👁 Hover` activo, pasar el cursor sobre cualquier atención previsualiza su contenido de inmediato.
  - Al hacer **clic**, queda fijada para leer y copiar con calma (`Esc` o nuevo clic para soltar; doble clic para ampliar a pantalla completa).
- **Lectura clínica en 3 segundos**:
  - Prioriza **Diagnósticos** (con etiquetas Confirmado/Sospecha/GES/ENO) y resalta automáticamente bloques `Plan/` o `Conducta:` detectados dentro de la anamnesis, manteniendo íntegro el texto original debajo.
  - Muestra **Anamnesis**, **Recetas y prescripciones** (estado, HEARTS, suspendidos), **Indicaciones y órdenes internas**, **Exámenes y pruebas**, **Derivaciones/Interconsultas**, **Examen físico**, **Formularios clínicos**, **Antecedentes**, **Observaciones post-cierre** y **Enmendaciones**.
  - **Indicadores discretos de seguimiento** en cada tarjeta (`Control`, `Contrarref.`, `Exámenes`) y **resaltado automático** del término buscado dentro de la nota.
- **Copia inteligente en 1 clic**: *Copiar RUN*, *Ir a Eloísa + RUN* (copia RUN y enfoca Eloísa), *Copiar resumen* completo y botones por sección (*Copiar plan*, *Copiar diagnósticos*, *Copiar anamnesis*, *Copiar fármacos activos*).
- **Historial completo del paciente + Cronología continua**:
  - Desde cualquier atención puedes abrir el historial del paciente (1, 2 o 5 años), filtrar *Solo mías* o activar **Cronología** para leer todas las evoluciones en un solo scroll continuo (y copiar un resumen longitudinal de las últimas 5 atenciones).
- **Resguardo clínico y privacidad**:
  - **Modo privacidad (`🔒`)** manual + **auto-difuminado tras 10 minutos de inactividad**.
  - Protección contra *race conditions* (`RequestGate` + `AbortController`) para no mezclar nunca datos entre pacientes al navegar rápido.
  - Caché LRU acotada solo en memoria (máx. 80 detalles) y aviso explícito cuando Eloísa alcanza el tope de 600 atenciones.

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
├── content.js               # Puente same-origin con Rayen API + detección de sesión/paciente
├── lib/
│   ├── lru.js               # LruCache acotado + RequestGate anti-race-condition
│   └── clinical.js          # Normalización clínica pura, Plan/Conducta, búsqueda y resúmenes
├── ui/
│   ├── bridge.js            # Cliente RPC hacia background.js
│   ├── dom.js               # Render XSS-safe (textContent), debounce y resaltado de búsqueda
│   ├── store.js             # Estado canónico del panel lateral (testeable en Node)
│   ├── list-view.js         # Lista cronológica / agrupada por paciente + señales de seguimiento
│   └── detail-view.js       # Visor clínico modular + vista de cronología longitudinal
├── sidepanel.html / .css / .js
└── tests/                   # Suite de pruebas unitarias (Node test runner)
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
