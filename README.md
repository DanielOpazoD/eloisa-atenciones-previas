# Eloísa — Atenciones Previas (Panel Lateral)

Extensión de Google Chrome (Manifest V3) para **`https://clinicohangaroa.eloisa.cl/main`** que agrega un **Panel Lateral nativo de Chrome** con la lista de **atenciones previas de los pacientes que has atendido** y visor instantáneo de su contenido clínico completo.

## Funcionalidades

- **Detección automática de sesión**: reutiliza la sesión activa en `clinicohangaroa.eloisa.cl/main` (sin pedir contraseñas ni almacenar tokens fuera de Eloísa). Si cierras sesión en Eloísa, limpia los datos clínicos de pantalla automáticamente.
- **Mis atenciones previas**: consulta tus atenciones filtradas por rango rápido (`Hoy`, `7d`, `30d`, `90d`, `6m`, `1 año` o fechas personalizadas), con vista **cronológica** o **agrupada por paciente**.
- **Clic para fijar + Vista previa al pasar el cursor (hover)**:
  - Con **Hover activado** (botón `👁 Hover` en la barra superior), basta pasar el cursor sobre cualquier atención para previsualizar su contenido clínico de inmediato.
  - Al **hacer clic**, la atención queda **fijada** para leer con calma, seleccionar texto y copiar sin que el cursor la cambie accidentalmente. Haz clic nuevamente o presiona `Esc` para soltarla.
- **Contenido clínico completo**: muestra Anamnesis (motivo de consulta e historia de la enfermedad actual), Diagnósticos (con etiquetas Confirmado/Sospecha/GES/ENO), Indicaciones y controles internos, Recetas y prescripciones (con estado, HEARTS y fármacos suspendidos), Exámenes solicitados y pruebas diagnósticas, Derivaciones/Interconsultas, Examen físico, Formularios clínicos realizados, Antecedentes registrados, Observaciones post-cierre y Enmendaciones.
- **Historial completo del paciente**: desde cualquier atención puedes abrir el historial completo de ese paciente (1, 2 o 5 años) y alternar entre *Todas las atenciones* o *Solo mías*.
- **Buscador instantáneo (`/`)**: filtra en vivo por nombre, RUN (con o sin puntos/guion), diagnóstico, anamnesis o medicamentos.
- **Atajos útiles**:
  - `Copiar RUN` y `Copiar resumen` clínico en texto plano en un clic.
  - Botón `🔒` de **Modo privacidad** para difuminar los datos si alguien se acerca al monitor.
  - Botón `⤢` (o doble clic en una atención) para ampliar el lector clínico a pantalla completa dentro del panel lateral.
  - Detección del paciente abierto en pantalla en Eloísa para filtrarlo en un clic.
  - Navegación con teclado: `/` buscar, `↑`/`↓` cambiar atención, `Esc` soltar fijación / salir de pantalla completa.

## Instalación en Chrome

1. Abre Chrome y ve a `chrome://extensions/`.
2. Activa el **Modo de desarrollador** (esquina superior derecha).
3. Haz clic en **Cargar descomprimida** (*Load unpacked*).
4. Selecciona la carpeta del repositorio (`eloisa-atenciones-previas`).
5. Fija el ícono de **Atenciones Previas** en la barra de Chrome y haz clic en él estando logueado en `https://clinicohangaroa.eloisa.cl/main`.

## Privacidad y seguridad

- Solo opera contra el origen oficial `https://clinicohangaroa.eloisa.cl/*`.
- No envía información clínica a ningún servidor externo.
- No persiste datos de pacientes en `chrome.storage` ni en disco (solo guarda preferencias de interfaz como el rango de días por defecto y si el modo hover está activo).
