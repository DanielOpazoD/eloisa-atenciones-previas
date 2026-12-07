# Eloísa — Atenciones Previas (Panel Lateral)

Extensión de Google Chrome / Opera (Manifest V3) para **`https://clinicohangaroa.eloisa.cl/main`** que agrega un **Panel Lateral nativo** minimalista para revisar las **atenciones previas, emitir órdenes clínicas oficiales y apoyarse en modelos de IA sin enviar jamás datos identificatorios de los pacientes**.

## Funcionalidades principales (`v6.11.0`)

- **Acceso con Google en la cuenta (`v6.11.0`):** en **⋯ → Cuenta y sincronización**, **Continuar con Google** abre una pestaña de Google; al elegir la cuenta, la pestaña se cierra sola y el panel sigue con la frase de cifrado. Solo entran correos que ya tienen usuario en tu proyecto Firebase (registro cerrado). Pasos en `docs/FIREBASE_SETUP.md` (4 b).
- **Citas y atenciones guardadas después (`v6.10.1`):** si atiendes a un paciente un día y guardas o cierras la atención días más tarde, la lista ya no muestra la cita como una fila aparte sin evoluciones: la atención guardada (hasta 14 días después, mismo paciente) representa a ambas. Una cita marcada como inasistente o cancelada sigue apareciendo por separado. Además, las filas de citas sin atención ya no llevan borde ni fondo azul: se distinguen solo por el ícono de estado (agendado, en espera, iniciado, inasistente, cancelado).
- **Exalab en la ficha completa (`v6.10.0`):** *Impresora `▾` → Ficha completa en un PDF…* ofrece la casilla **Laboratorio Exalab**. Une los PDF originales de hasta 10 folios del período elegido (los más recientes), cada uno tras la verificación de RUT de siempre; un folio que no la pasa queda fuera y se nombra en el índice. La casilla se activa sola cuando Exalab ya está autorizado en Chrome y la sesión de ClaveÚnica está abierta en este perfil; si no, aparece desactivada con el motivo y el PDF se genera sin Exalab. El diálogo nunca abre el portal ni pide ClaveÚnica.
- **Moldes de preconsulta cifrados (`v6.9.0`):**
  - **Preparar antes de que llegue el paciente:** al abrir una cita futura (o la atención abierta de hoy) el visor ofrece **Preparar**. El diálogo reúne lo que el panel ya sabe leer —atenciones previas con sus diagnósticos e interconsultas, fármacos en uso, laboratorio SYSLAB, informes MMRAD y exámenes de Exalab— y la IA redacta los antecedentes por la **misma ruta desidentificada** del Asistente (sin nombre, RUN ni fechas exactas, con verificación que bloquea el envío). El texto se edita a mano y lleva un campo libre de **Pendientes**.
  - **Guardar y siguiente** recorre el resto de la agenda de ese día, cita por cita, sin volver a la lista.
  - **El día de la cita** el molde aparece arriba del visor con **Copiar**, **Insertar** (abre el editor de anamnesis con el molde como borrador; nada se escribe en Eloísa sin tu confirmación) y editar.
  - **Marca en la fila** de las citas: sin preparar, preparado o desactualizado. *Desactualizado* aparece cuando, después de generar el molde, hay una atención nueva, un examen de laboratorio nuevo (SYSLAB o Exalab), un informe de imágenes nuevo o cambió la lista de fármacos en uso.
  - **Ciclo de vida:** no caduca antes de la cita; se borra al quedar *Completada* la atención de esa cita y, como resguardo, 7 días después de la fecha de la cita (también en un equipo con la cuenta bloqueada).
  - **Cifrado y sincronizado:** el molde solo existe cifrado (AES-256-GCM con la llave de tu frase, ligado a tu usuario y al documento), en este equipo y en la colección `drafts` de tu cuenta; el identificador del documento es un hash. Requiere la cuenta de **Cuenta y sincronización** desbloqueada: sin ella no se guarda nada.
  - **⚠️ Dato clínico fuera del equipo:** a diferencia de la configuración, un molde es texto clínico de un paciente. Viaja cifrado y Firebase no puede leerlo, pero **sale del equipo y de la red del hospital**. Confirma con tu institución si necesita autorización antes de usarlo con pacientes reales.
  - **Exalab como fuente:** si ya autorizaste Exalab en Chrome y tienes la sesión de ClaveÚnica abierta en este perfil, el molde lee los folios de los últimos 2 años y el texto de los 4 informes más recientes, cada uno tras la misma verificación de RUT que usa **Ver PDF**. De cada informe solo salen hacia la IA las **filas de resultados** (analito, valor, unidad, referencia): las líneas con nombre, RUN, médico, procedencia, fechas o firma se descartan enteras, y el resto pasa por el desidentificador y el verificador de siempre. Sin permiso o sin sesión, Exalab figura como *no disponible* y el molde se genera igual: nunca abre el portal ni pide ClaveÚnica por su cuenta. El detalle de la fila de fuentes muestra cuántos folios encontró.

- **Cuenta y sincronización opcional (`v6.7.0`, solo configuración — sin datos de pacientes):**
  - **Tu configuración te sigue a cualquier equipo:** preferencias de vista, grupos de exámenes, indicaciones y fuentes del Asistente IA, bóveda de claves API (ya cifrada) y firmas, timbres y datos del generador de documentos.
  - **Proyecto Firebase propio, sin SDK:** pegas tu `firebaseConfig` en **⋯ → Cuenta y sincronización**; el *service worker* llama a las API REST (Identity Toolkit + Firestore) como un gateway HTTPS opcional más. Acceso con correo y contraseña o con Google (pestaña normal del navegador, sin credenciales OAuth propias).
  - **Cifrado en el equipo antes de subir:** frase que solo tú conoces → PBKDF2-SHA256 (310.000 iteraciones) → AES-256-GCM por documento, ligado a tu usuario y al documento. Firebase guarda únicamente texto cifrado.
  - **Primero lo local:** el panel trabaja siempre con la copia del equipo; si Firebase no responde, nada se bloquea y se reintenta solo. Un equipo nuevo recibe la configuración de la cuenta; ante cambios en dos equipos gana el más reciente y el panel avisa.
  - **Equipos compartidos:** sin «Recordar en este equipo», la sesión vive solo en memoria de sesión y la frase se pide al abrir el panel.
  - Guía paso a paso: [`docs/FIREBASE_SETUP.md`](docs/FIREBASE_SETUP.md). Reglas por usuario: [`firestore.rules`](firestore.rules).

- **Agenda futura sobre la lista (`v6.8.0`):**
  - **Scroll hacia arriba para ver lo que viene:** con la lista en su tope, un scroll hacia arriba pregunta en una línea *¿Cargar tu agenda de las próximas 2 semanas?*; un segundo scroll hacia arriba (o el botón **Cargar**) la trae, y desde ahí cada scroll hacia arriba en el tope carga dos semanas más sin volver a preguntar. Bajar por la lista retira la pregunta.
  - **Arriba el futuro, abajo lo de siempre:** las citas aparecen sobre la lista con un separador por día (*Mañana · mar 08-12*) y una marca *Hoy y anteriores* donde empieza la lista habitual. La fila sigue mostrando solo nombre, RUN y hora.
  - **Una línea de estado:** *Agenda hasta lun 21-12 · 8 citas*, con **+2 sem.** y `✕` para ocultarla. *Actualizar* vuelve a leer la agenda cargada (cambios de estado y anulaciones). También está en `Ctrl/Cmd+K` → *Cargar mi agenda de las próximas 2 semanas*.
  - **Sin datos nuevos guardados:** usa el mismo contrato de la agenda del día (`Citas/ListaPacientesCitados`) con una acción propia del puente (`FETCH_SCHEDULED_APPOINTMENTS`), vive solo en memoria (fuera de la caché de sesión y de la bóveda) y se borra al cerrar sesión. No se ofrece con un rango de fechas personalizado ni dentro del historial de un paciente.
- **Cabecera del visor más clara (`v6.6.0`, fase 3 visual — misma densidad, sin flujos nuevos):**
  - **Botón «Acciones» con texto:** la entrada a documentos, órdenes, resultados y asistente ya no es un icono suelto. Imprimir e historial siguen como iconos, ahora con `aria-label`.
  - **Misma lectura que la fila de la lista:** *Completado* no lleva `✓`; atención abierta, inasistente, agendada, en espera o cancelada muestran su icono junto al nombre, y la segunda línea empieza siempre por el RUN.
  - **Chips de documentos con contorno** (`Rx`, `OA`, `IC`, `Ex`, `Adj`), la misma familia que los de la lista, y el detalle documento por documento se abre con un chip propio (icono de lista) en vez de un `▾` suelto al borde.
  - **«Copiar» siempre legible** en cada sección (antes estaba al 48 % de opacidad hasta pasar el cursor), con zona de clic ampliada sin aumentar la altura del encabezado.
  - **Todas las secciones alineadas** con su filete izquierdo; *Licencias médicas* y *Adjuntos* tienen color propio. Botones de la cabecera y chips a 24 px de alto (el visor crece unos 4 px en total).

- **Fila de la lista y barra superior más claras (`v6.5.0`, fase 2 visual — misma densidad, sin flujos nuevos):**
  - **La fila solo marca las excepciones:** *Completado* ya no lleva `✓` (era el estado de casi todas las filas); atención abierta, inasistente, agendada, en espera o cancelada conservan su icono, ahora junto al nombre.
  - **Segunda línea de identidad:** en la lista principal es siempre `RUN · edad` (sin diagnóstico: la lista es para ubicar al paciente). En el historial de un paciente y en la agrupación por paciente, donde nombre y RUN no se repiten, sigue siendo `profesional · diagnóstico principal` (se trunca con elipsis; el texto completo queda en el `title`).
  - **Etiqueta `Enmendada`** en lugar de tachar y atenuar el nombre del paciente.
  - **Un solo formato de nombre** en lista, agrupación por paciente, barra de historial y visor: nombre + apellido paterno + materno (el de las órdenes impresas).
  - **Contador legible** (`10 atenciones · 6 pacientes`) en la misma línea que las píldoras de filtros; el buscador recupera ese ancho.
  - **Barra superior:** quedan *Seguir*, *Privacidad* (ahora siempre visible) y *Actualizar*; *Ampliar visor*, tema y densidad pasan al menú **Más opciones** (`ui/topbar-menu.js`). A 400 px el nombre del profesional ya no se corta: el hospital cede primero.

- **Impresión y exportación en PDF unido (`v6.4.0`):** un único unidor (`lib/clinical/pdf-merge.js` + `ui/pdf-bundle.js`, sobre la librería PDF ya incluida en `vendor/`) junta PDF oficiales, imágenes escaneadas y texto generado, con portada, índice y numeración opcionales. Lo que no se puede leer queda listado como omitido en vez de hacer fallar el documento.
  - **Laboratorio en un PDF:** en *Resultados Lab SYSLAB*, el botón **PDF unido `▾`** une las órdenes seleccionadas, las visibles, las de los últimos 30 días o solo las que tienen valores alterados. En *Exalab SSMO*, **PDF unido (N)** junta los folios listados conservando la verificación de identidad por folio.
  - **Ficha completa en un PDF:** *Impresora `▾` → Ficha completa en un PDF…* (también en `Ctrl/Cmd + K`) abre un diálogo con período (último año, 3 años, toda la ficha) y casillas por fuente: evoluciones y atenciones, recetas, órdenes de atención, interconsultas, órdenes de examen, laboratorio (SYSLAB), laboratorio Exalab (desde `v6.10.0`), informes de imágenes (MMRAD) y archivos adjuntos. El resultado lleva portada, índice y páginas numeradas; se unen los más recientes de cada tipo (hasta 40 documentos de Eloísa, 10 de laboratorio, 10 de imágenes y 15 adjuntos) y la portada avisa lo que quedó fuera. SYSLAB y MMRAD solo se ofrecen si ya están configurados y autorizados: el diálogo nunca pide tokens ni permisos.
  - **Impresora por sección del visor:** *Recetas*, *Indicaciones*, *Exámenes* y *Adjuntos* tienen un botón pequeño de impresora para imprimir solo el texto de esa sección o sus documentos oficiales unidos.
  - **Informe de derivación de una página:** desde el *Resumen clínico*, **Informe de derivación** genera una hoja con alergias, antecedentes, diagnósticos, fármacos vigentes, últimos exámenes alterados, últimos informes de imágenes y seguimiento, lista para imprimir o adjuntar a una interconsulta.
  - **Vista previa de adjuntos dentro del panel:** los adjuntos PDF, JPG y PNG se ven en el visor del panel con *Documento anterior / siguiente*, sin abrir una pestaña nueva. La lectura del archivo es de mejor esfuerzo: si el navegador no entrega los bytes, el adjunto se muestra desde su enlace temporal y sigue pudiendo abrirse en pestaña, pero imprimir y descargar quedan desactivados para ese archivo. No se agregó ningún permiso de host.
  - **IA con fuentes opcionales:** el Asistente IA muestra una fila **Fuentes** con casillas y contador de tokens por fuente: *Antecedentes* y *Fármacos en uso* (activas por defecto), *Laboratorio* e *Imágenes* (desactivadas por defecto, porque leen servicios externos; la elección queda guardada en el equipo). Todo pasa por el mismo desidentificador y verificador *fail-closed*: fechas relativas, texto libre depurado y, de los informes de imágenes, solo hallazgos e impresión. Los adjuntos escaneados quedan fuera porque no tienen texto extraíble.

- **Legibilidad e iconos de línea unificados en el Panel Lateral (`v6.3.0`, fase 1 visual — sin cambios de layout ni de flujos):**
  - **Escala tipográfica de 4 pasos (`--fs-xs` 11 px · `--fs-sm` 12 px · `--fs-md` 13 px · `--fs-lg` 14 px) en `styles/tokens.css`:** ningún dato clínico (fecha, RUN, edad, diagnóstico) se muestra bajo 11 px; chips, badges y micro-etiquetas usan `--fs-2xs` (10 px) siempre con peso ≥ 600. La fila compacta de la lista conserva su altura.
  - **Contraste AA (≥ 4,5:1) en datos secundarios, en claro y oscuro:** fecha, RUN, edad y sub-ítems de la lista, etiquetas de fecha del Resumen clínico y separadores de año de la Cronología pasan a `--slate-600`.
  - **Iconos SVG de trazo (`ui/icons.js`, `currentColor`) en lugar de emojis y glifos de texto:** buscar, actualizar, ampliar/contraer, menú, filtro, candados, copiar, portapapeles, radiografía, cerrar, etc. se ven idénticos en cualquier sistema operativo y siguen el tema activo. Todo botón solo-icono mantiene `title` + `aria-label`; el caret `▾` de los menús sigue siendo texto. *(Las viñetas de versiones anteriores más abajo pueden citar etiquetas con el emoji original.)*

- **Menús desplegables `▾` unificados en `Rx`, `OA`, `IC`, `Ex` y `Adj` + Adjuntos clínicos clasificados (`v5.4.3`–`v5.5.1`):**
  - **Todas las etiquetas con múltiples archivos** muestran menú desplegable `▾` en lista, visor clínico y cronología (`ui/doc-menus.js`) para abrir/imprimir cada documento individualmente o todos juntos, con alineación automática en los bordes del panel.
  - **Recetas (`Rx ▾`):** tanto en recetas únicas (ej. una receta *Crónica*) como múltiples, muestra tipo de receta, **fecha de emisión** y **duración** (en lugar de *Próx. despacho*) junto a `Ver texto rápido (sin PDF)`.
  - **Adjuntos clínicos en el visor (`Archivos adjuntos` + `Adj ▾`):** combina `HistorialAtencion.ArchivosAdjunto` y `General/GestorDocumento`, etiquetando automáticamente 18 tipos frecuentes (*Holter de ritmo*, *Holter de presión/MAPA*, *Ecocardiograma*, *EDA*, *Colonoscopía*, *ECG*, *Espirometría*, *Biopsia*, etc.) con apertura SAS en 1 clic.

- **Asistente IA con Claude 5.5/5.2, Prompts guardados por tarea y Bóveda cifrada en la nube (`v5.4.1`, `v5.5.0`):**
  - **Modelos actualizados:** Anthropic Claude (`Sonnet 5.5`, `Opus 5.5`, `Fable 5.2`, `Haiku 5.5`), OpenAI y DeepSeek, con migración automática de modelos antiguos y resumen clínico narrativo por defecto.
  - **Prompts personalizados por tipo de documento:** guarda instrucciones propias (sin PHI) para *Resumen*, *Evolución*, *Fármacos*, *Interconsulta* y *Pregunta libre*, sincronizadas vía `storage.sync`.
  - **Bóveda cifrada en la nube (`Sync + PIN`, `ui/ai-key-vault.js`):** cifra las claves API localmente con **PBKDF2-HMAC-SHA256 (210.000 iteraciones) + AES-256-GCM** antes de sincronizarlas en tu cuenta del navegador (cero claves en texto plano en la nube; modo opcional *Recordar desbloqueada en este navegador* o solo RAM en boxes compartidos).

- **Generador de documentos clínicos en hoja viva A4 / Carta (`v5.4.0`) + Pestañas por modalidad MMRAD (`v5.4.2`):**
  - **Generador de documentos (`📋+ ▾` → *Generar documento*):** edición directa sobre la hoja en vista previa (A4 y Carta), secciones dinámicas (reordenar, renombrar, eliminar con Deshacer, agregar), nombre editable del paciente sin alterar la identidad canónica, membrete HHR o neutro (*Tangata Manu*), firma/timbre arrastrables con preferencias guardadas en IndexedDB y chips de prerrelleno clínico en 1 clic.
  - **MMRAD por modalidad (`Todos`, `CT`, `CR`, `US`):** pestañas de modalidad y limpieza de estados *Por Informar* solo en estudios `CT` (ocultándolos en `CR` y `US`), usando el flujo actualizado `/portlet_action/pdf/ver` para informes PDF.

- **Resultados Exalab SSMO (`v5.3.0`–`v5.3.1`).** Abre una atención y elige **Acciones clínicas → Resultados Exalab SSMO**, o busca Exalab en `Ctrl/Cmd + K`. En **Abrir Exalab**, ingresa con ClaveÚnica desde el mismo perfil de Chrome. Vuelve a la atención, elige el período y pulsa **Consultar folios**. Chrome pide acceso opcional al portal en la primera consulta o comprobación. **Ver PDF** abre el informe original tras verificar que corresponde al RUT de esa atención. El comando **Comprobar sesión de Exalab** verifica el acceso sin consultar un paciente.

- **🧪 Integración Laboratorio SYSLAB minimalista + Párrafo clínico ultra-resumido (`v5.1.0`–`v5.2.0`):**
  - **Resultados de laboratorio SYSLAB (`📋+ ▾` → *Resultados Lab SYSLAB* o `Ctrl/Cmd + K`):** usa `optional_host_permissions` bajo demanda para el túnel HTTPS del puente local (`https://*.ngrok-free.dev/*`) y autenticación `Authorization: Bearer <SYSLAB_EXTENSION_TOKEN>` + cabecera `ngrok-skip-browser-warning: true` (el token nunca se sube al código ni se sincroniza a `chrome.storage.sync`; se guarda en **solo RAM de sesión** por defecto o en este navegador si el clínico lo elige).
  - **Presentación minimalista y Párrafo ultra-resumido en 1 clic (`⚡ Párrafo` / `📋 Copiar párrafo` / `✎ A Anamnesis`):** tarjetas compactas sin ruido crudo de firmas de validación, normalización real de SYSLAB HHR (`o/o` → `%`, `10^3/ul`, separación sangre/orina para `RAC`/`RPC` y separador de miles chileno), filtros **`Esenciales | Alterados | Todos`**, generador de párrafo clínico ultra-resumido (`HTO 44% RGB 8900 PMN 70% BUN 30 Creat 1.2 ... PCR 50 mg/L Troponina US ...`) con botón directo **`✎ A Anamnesis`** en atenciones abiertas, comparador cronológico deduplicado de **2 a 3 órdenes** y **PDF oficial** (≤ 4 MiB) en visor integrado con protección keepalive MV3.

- **Estética clínica serena + Integración Imágenes e Informes MMRAD (`v5.0.0`):**
  - **Tema oscuro clínico (`light` / `dark` / `auto`) + densidad `Compacto`/`Cómodo` (sincronizado sin PHI):** menú **Más opciones** de la barra superior y comandos en `Ctrl/Cmd + K` para elegir tema y densidad, manteniendo hojas de impresión/PDF en blanco puro, números alineados con `tabular-nums`, filetes laterales semánticos en las secciones clínicas y *skeleton* de carga respetuoso de `prefers-reduced-motion`.
  - **🩻 Imágenes e Informes MMRAD + Visualizador Universitas (`📋+ ▾` → *Imágenes e informes MMRAD* o `Ctrl/Cmd + K`):** usa `optional_host_permissions` para `https://ris.mmrad.cl/*` y reutiliza tu propia sesión activa de Chrome en MMRAD (**cero contraseñas almacenadas**). Lista los estudios radiológicos del paciente por RUT, ofrece rescate secuencial de **dígito verificador mal digitado** verificado por coincidencia de nombre, despliega informes estructurados (*Técnica*, *Hallazgos*, *Impresión*) con copia en 1 clic en formato ficha HHR, abre el **PDF oficial** dentro del visor integrado y abre **Visualizador Universitas** en pestaña completa con 1 clic.

- **Estabilidad de red hospitalaria, fluidez silenciosa, contratos tipados y accesibilidad (`v4.9.0`–`v4.9.2`):**
  - **Reintento seguro ante microcortes de red y reconexión `offline`/`online`:** en `content.js`, todas las lecturas idempotentes (`GET`, `fetchSilentRayenGet`, `HistorialAtencion`, `HistorialAtencionDetalle` y `ReportePDF`) realizan 1 reintento automático con espera breve (~450 ms, respetando `AbortSignal`) ante errores `502`/`503`/`504`/`429` o microcortes de red — sin reintentar jamás `404` ni escrituras `PUT`. El coordinador `ui/session-controller.js` gestiona conexión, cambio de profesional, pausa `offline`/reconexión `online` y captura de rechazos no controlados sin exponer PHI.
  - **Memoización y contratos sin deriva:** `getFilterFacets()` y `getVisibleAttentions()` se memoizan por versión de datos en `ui/store.js`; `VAULT_DB_NAME` y la limpieza de etiquetas diagnósticas viven en una fuente única (`lib/rayen-contracts.js`), y `types/globals.d.ts` valida con `tsc` las interfaces reales de `EloisaContracts` y `EloisaAiProviders` sin paso de build.
  - **Accesibilidad 100 % modal + `:focus-visible` + `prefers-reduced-motion`:** los 8 diálogos del Panel Lateral (incluido el visor PDF en `ui/pdf-viewer.js`) restauran el foco de teclado limpiamente al cerrar con `Esc`, muestran un anillo de foco consistente solo al navegar con teclado y respetan la preferencia de movimiento reducido del sistema.
  - **Auto-desmontaje zombi MV3 y diagnóstico sin PHI (`Ctrl/Cmd + K` → `🩺 Estado del panel`):** los módulos in-page se desmontan automáticamente si recargas la extensión sin refrescar Eloísa, y el comando *Estado del panel* copia un diagnóstico estructural 100 % sin PHI (versión, conexión, bóveda cifrada y sync).

- **Seguir paciente activo en Eloísa, `FarmacoEnUso` en Resumen clínico y micro-aviso de «Atenciones abiertas» (`v4.8.0`):**
  - **🔗 Seguir automáticamente al paciente activo en Eloísa (`Seguir` en barra superior o `Ctrl/Cmd + K`):** detecta al instante cuando cambias de paciente en *Pacientes citados* o abres su ficha en Eloísa y salta directo a su última atención o historial completo (incluso si nunca lo habías atendido antes mediante búsqueda por RUN), sin interrumpir nunca un modal abierto y sincronizando tu preferencia sin PHI.
  - **Fármacos en uso completos en Resumen clínico (`FichaClinica/FarmacoEnUso`):** complementa el esquema farmacológico vigente en *Resumen clínico* con el registro longitudinal oficial de Rayen (capturando renovaciones crónicas fuera del rango de días cargado o emitidas por otros profesionales, respetando siempre suspensiones más recientes).
  - **🔓 Micro-aviso de «Atenciones abiertas»:** al existir fichas propias sin cerrar (`🔓 N abiertas`), aparece una píldora discreta que filtra en 1 clic solo esas atenciones para revisión de fin de turno y desaparece por completo cuando todas están cerradas.

- **Previsión FONASA/PRAIS automática, Teléfono 1-clic y Adjuntos externos del Gestor de Documentos (`v4.7.0`):**
  - **Previsión real en Orden de Laboratorio (dejando N° de Ficha vacío):** consulta `inscripcion/usuarioAps` y preselecciona automáticamente **FONASA (`A/B/C/D`)** y **PRAIS** al abrir *Orden de laboratorio*, respetando siempre cambios manuales y manteniendo **`N° Ficha` vacío**.
  - **Previsión y Teléfono copiables en Resumen clínico:** muestra la previsión del paciente y sus teléfonos formateados con copia en 1 clic (difuminados junto al Nombre/RUT cuando el *Modo privacidad* está activo).
  - **Adjuntos externos (`General/GestorDocumento`):** muestra en el *Resumen clínico* los documentos externos vigentes del paciente (informes de imágenes, exámenes externos, epicrisis del continente) con fecha, origen, tamaño y botón 1-clic **`Abrir ↗`** mediante enlace SAS HTTPS oficial (o etiqueta `Restringido` si corresponde), más indicador discreto `Resumen · 📎N` en la barra de *Historial completo*.

- **Impresión 1-clic + `👁` vista previa en Órdenes, `Rx ▾` en las 3 vistas y Modo privacidad (`v4.6.0`):**
  - **Impresión directa en 1 clic (Chrome y Opera):** en *Orden de laboratorio* y *Orden de imágenes* (*Solicitud*, *Contraste*, *Consentimiento* y *3 en 1*), **`🖨 Imprimir`** envía directo a pestaña completa de impresión sin pantalla intermedia, junto a un icono discreto **`👁`** para inspeccionar vista previa cuando se necesite.
  - **Hábito `Rx ▾` unificado en Lista, Detalle y Cronología:** las recetas en *Cronología* ahora comparten el mismo menú **`Rx ▾`** (*Ver texto rápido sin PDF* / *Imprimir PDF*).
  - **Modo privacidad discreto (`Alt + P`, `Ctrl/Cmd + K` o icono sutil de ojo):** difumina con `blur(5px)` únicamente **Nombre y RUT** en lista y cabeceras (revelándose al pasar el cursor), ideal para box compartido o telemedicina.

- **Resumen clínico longitudinal instantáneo sin IA (`v4.5.0`) + Consulta rápida de receta en texto `Rx ▾` (`v4.4.1`):**
  - **Resumen clínico instantáneo (`Resumen` en barra de historial o `Ctrl/Cmd + K`):** consolida en `< 5 ms` (100 % local y determinístico, sin IA) **alergias**, **antecedentes**, **diagnósticos consolidados** (deduplicados con frecuencia y flags GES/ENO), **último esquema farmacológico vigente** (conservando la dosis más reciente y excluyendo fármacos suspendidos), **último control (OA)** e **interconsultas (IC)**, con copia 1-clic en formato **Clínico** o **Ultra-breve** listo para ficha, interconsulta o entrega de turno.
  - **Menú explícito `Rx ▾` (lista compacta y tira de documentos) + diálogo de receta en texto sin PDF:** permite elegir entre **Ver texto rápido (sin PDF)** —con recuadro simplificado `1 línea` / `Lista` y botón 1-clic `Copiar texto simplificado`— o **Imprimir / ver PDF oficial**.

- **Bóveda local cifrada `AES-GCM 256` (`ui/encrypted-vault.js`) + sincronización sin PHI (`v4.4.0`):**
  - **Caché delta cifrada 100 % local (`IndexedDB` + Web Crypto `AES-GCM 256`):** guarda exclusivamente **atenciones cerradas inmutables (`Estado === 2`)** cifradas con llave no-extraíble de 256 bits, IV aleatorio de 96 bits y autenticación AAD vinculada al profesional (`nodeId:fnpId`), huella anti-enmienda, vencimiento automático (TTL 72 h), tope LRU (250 atenciones) y **borrado total inmediato al cerrar sesión en Eloísa o cambiar de profesional** (incluso con el Panel Lateral cerrado). Elimina consultas HTTP repetitivas a Eloísa al volver sobre pacientes crónicos o tras reiniciar el navegador, sin usar jamás servidores ni nubes externas.
  - **Preferencias personales sincronizadas entre computadores (`chrome.storage.sync`, cero PHI):** sincroniza automáticamente tus **macros clínicas (`/macros`)**, **actividades favoritas**, **grupos de exámenes de laboratorio** y **preferencias de vista del panel** con guardia activa que bloquea RUT, correos, secretos o excesos de cuota (nunca sincroniza datos de pacientes ni claves API de IA).

- **Aceleradores y ergonomía directa dentro de Eloísa (`v4.2.0`, sin abrir el Panel Lateral):**
  - **Copiar diagnósticos previos (`📋 Copiar diagnósticos previos`):** dentro del cajón *Agregar diagnóstico* de Eloísa, permite seleccionar diagnósticos CIE-10 previos del paciente y cargarlos a través del formulario oficial (con estado, Nueva/Repetida y desmarcado automático de *Sólo frecuentes* si el código no aparece en el subconjunto frecuente).
  - **Presets 1-clic en Orden de Atención Interna (OA):** botones instantáneos de plazo (`15d`, `1m`, `2m`, `3m`, `6m`, `12m`), motivos frecuentes (*Control con exámenes*, *Control de tratamiento*, *Control crónico*, *Reevaluación clínica*) y preselección automática del instrumento *Médico*.
  - **Actividades favoritas 1-clic (`★ Actividades favoritas`):** barra editable de prestaciones habituales dentro de *Agregar actividad* (persiste y sincroniza solo nombres genéricos sin PHI).
  - **Snippets / `/macros` + `💊 Fármacos activos` en Anamnesis e Indicaciones:** chips rápidos (`Control`, `EF normal`, `Plan`, `Alarma`), inserción 1-clic del esquema breve de fármacos vigentes y expansión automática al escribir `/control `, `/ef `, `/plan `, `/alarma ` o `/meds `, además de editor local de macros personalizadas (`⚙ Macros`).
  - **Atajos nativos en Eloísa (`Ctrl/Cmd + S` y `Ctrl/Cmd + K`):** `Ctrl/Cmd + S` acciona `Guardar`/`Agregar` del cajón lateral activo más alto; `Ctrl/Cmd + K` abre una paleta de navegación rápida entre secciones clínicas (*Anamnesis*, *Diagnósticos*, *Recetas*, *OA*, *Indicaciones*, *Actividades*, *Exámenes*, *Interconsultas*) y herramientas in-page activas.
  - **Semáforo pre-cierre no bloqueante:** píldoras vivas (`Anamnesis · Dx · Actividad · Rx · OA`) junto a *Cerrar atención* que resaltan cada sección al hacer clic sin bloquear nunca el cierre.
  - **Ergonomía de *Pacientes citados* + `📋 Copiar RUN`:** coloreado por estado 100 % seguro para React (*Iniciado*, *Agendado*, *En espera*, *Completado*, *Inasistente*), resumen vivo de la jornada, buscador y filtros instantáneos no destructivos (*Todos*, *Por atender*, *Iniciados*, *Completados*, *Inasistentes*) y botón 1-clic **`📋 Copiar RUN`** (formato `RUTCONDV`) en la alerta superior del paciente seleccionado.

- **Renovación rápida de recetas dentro de la propia página de Eloísa (`📋 Copiar receta previa`):**
  - Al abrir **Agregar receta** o **Modificar receta** directamente dentro de Eloísa (sin necesidad de abrir el Panel Lateral), aparece el botón **`📋 Copiar receta previa`** junto al encabezado *Prescripciones*.
  - Permite elegir desde un menú desplegable entre **todas las recetas previas consolidadas (sin duplicados)** o **cualquier receta previa específica** (de cualquier médico o nodo), buscar/filtrar fármacos, seleccionar individualmente qué medicamentos renovar con checkboxes, ocultar o mostrar suspendidos, detectar fármacos ya agregados en la receta actual y opcionalmente aplicar una duración común (`1m`, `3m`, `6m`, `12m`, `30d`) y tipo de receta destino.
  - Carga cada fármaco seleccionado usando el propio formulario oficial *Agregar prescripción* de Eloísa (respetando stock, Vademécum, restricciones GES y cálculos farmacéuticos) sin cerrar ni guardar la receta automáticamente para que siempre revises antes de confirmar.

- **Búsqueda dirigida global por RUN/RUT en todo Eloísa (`Enter ↵`):**
  - Escribe el RUN de **cualquier paciente registrado en Eloísa** (hayas tenido atenciones previas con él o nunca antes) en el buscador superior y presiona **`Enter`** o pulsa **Buscar RUN en todo Eloísa**.
  - Consulta `Inscripcion/UsuarioApsRut/<RUTCONDV>/<IdNodo>` con fallback cross-nodo (`/0`), valida el dígito verificador con aviso no bloqueante y abre al instante su historial longitudinal completo.

- **Editor y guardado directo de Anamnesis en Eloísa (`v4.0`) + puente 1-clic desde Asistente IA:**
  - Disponible exclusivamente en tus **propias atenciones abiertas (`Estado === 1` o citaciones `Iniciado`)**, desde el encabezado de *Anamnesis / Evolución* (`✎ Editar`), el menú `📋+ ▾` o el botón **`✎ Llevar a Anamnesis`** tras generar un borrador en **Asistente IA (sin ID)**.
  - Lee primero el texto vigente y el token optimista `TimeStamp` desde `GET FichaClinica/Atencion/...`, guarda con `PUT FichaClinica/Anamnesis/<IdAtencion>` (`Ctrl/Cmd+S`) con bloqueo *single-flight* sin cerrar la atención, nunca sobreescribe silenciosamente texto ya escrito en Eloísa al traer un borrador de IA (*Agregar al final* / *Reemplazar texto*), y protege tu borrador ante conflictos de concurrencia (`409`).

- **Pacientes citados de hoy y filtro por estado (`☰` → *Estado de cita / atención*):**
  - Reconoce automáticamente todos los pacientes citados del día y del rango activo combinando `Citas/ListaPacientesCitados` + lectura en vivo de la tabla *Pacientes citados* de Eloísa, mostrando todos los estados: **Agendado**, **En espera**, **Iniciado**, **Completado**, **Inasistente**, **Pendiente** y **Cancelado**.
  - Deduplica automáticamente las citas que ya tienen atención clínica guardada, hereda datos demográficos cuando el paciente ya tiene atenciones previas y permite abrir en 1 clic su **Historial completo** o **Asistente IA (sin ID)** antes incluso de iniciar la consulta.
  - Nuevo filtro **Estado de cita / atención** dentro de **`☰` (Opciones de vista y filtros)** con contadores dinámicos y píldora removible.

- **Asistente IA clínico sin identificación (`📋+ ▾` → *Asistente IA (sin ID)*):**
  - **Arquitectura de datos desidentificados en doble capa (`lib/clinical/deidentify.js` + `ClinicalCaseV1`):**
    - **Capa 1 (remoción estructural):** elimina `patientName`, `rutRaw`/`rutFormatted`, fecha de nacimiento, IDs internos (`IdUsuario`, `IdCita`, `IdReceta`), nombres de profesionales (conserva solo rol/instrumento) y fechas calendario exactas; generaliza edades `>= 90` a `>89 años` (HIPAA Safe Harbor) y transforma las fechas en intervalos clínicos relativos (`T-0d`, `T-14d`, `T-95d (~3m)`).
    - **Capa 2 (scrubbing contextual):** enmascara frases y tokens del paciente/profesionales/establecimiento + RUTs, teléfonos, correos, fechas de nacimiento, fichas y direcciones en texto libre, protegiendo vocabulario clínico y acrónimos (`ANA`, `EVA`, `palma`, `rosa`, `Enf. renal`, `PA 128/76`).
    - **Verificador independiente fail-closed:** audita el texto serializado antes de copiar o enviar a una API y bloquea automáticamente el envío si detecta cualquier patrón residual.
  - **Modo sin costo / sin clave API:** inspecciona el texto exacto desidentificado en pantalla y copia con 1 clic el **Caso anonimizado (Markdown)**, **Prompt + caso** o **JSON `ClinicalCaseV1`** para usar en cualquier plataforma.
  - **Conexión directa multi-proveedor (BYOK):** soporte nativo para **Anthropic Claude**, **OpenAI** y **DeepSeek** con 5 tareas clínicas (*Resumen clínico*, *Borrador de evolución*, *Revisión farmacológica*, *Borrador de interconsulta* y *Pregunta libre*), llamadas directas HTTPS desde el Service Worker (nunca desde `content.js` ni servidores intermedios), `optional_host_permissions` bajo demanda y clave API configurable en **solo RAM de sesión** (recomendado) o guardada en el navegador.
- **Compatible con Eloísa a cualquier ancho (`inpage/eloisa-compat.css`):** elimina el bloqueo de pantalla mínima de Eloísa (`minWidth: 1010px`) para trabajar junto al Panel Lateral sin cortes.
- **Lista principal ultra-compacta con iconos PDF, candado y renderizado progresivo:** cada fila muestra **Nombre + 1 apellido**, **candado abierto (`🔓`)** si la atención no ha sido cerrada, **Fecha y Hora**, **RUN · Edad compacta (`53a`)** e **iconos pequeños clicables (`Rx`, `OA`, `IC`, `Ex`)**. Renderiza en bloques progresivos de 80 filas al hacer scroll.
- **Soporte para rangos mayores a 100 días (`6 meses`, `1 año` o fechas personalizadas):** divide automáticamente las consultas en tramos contiguos de 90 días para evitar el límite de 100 días de Eloísa sin perder ni duplicar atenciones.
- **Hidratación completa y caché en RAM de sesión (`chrome.storage.session`):** pinta en `< 50 ms` al reabrir el panel durante tu jornada sin escribir datos clínicos en disco, revalidando en segundo plano los últimos 7 días y atenciones abiertas; se purga de inmediato al cerrar sesión en Eloísa o cerrar el navegador.
- **Órdenes clínicas oficiales (`📋+ ▾`) con nombre limpio (primer nombre + apellidos, sin segundo nombre):**
  - **Orden de laboratorio (Hospital Hanga Roa):** autocompletada, con búsqueda por abreviaturas, grupos locales (`Mis grupos`), número de copias e impresión oficial.
  - **Orden de imágenes (3 formularios oficiales PDF con `pdf-lib`):** *Solicitud de Imagenología*, *Encuesta Medio Contraste* y *Consentimiento Informado* (individual o combinado 3 en 1), con soporte de impresión directa en **Chrome y Opera** (`/OpenAction /Print` en pestaña desacoplada).
- **Visor clínico limpio y ágil:**
  - **RUT clicable** en cabecera (copia `RUTCONDV` sin puntos ni guion), menú de impresión (`🖨 ▾`: atención actual, todas las médicas o ficha completa), **Recetas** limpias en 1 línea con **Copiar activos** ultra-breve, **Indicaciones deduplicadas**, **Diagnósticos en 1 línea**, **Historial completo + Cronología continua**, y filtros dinámicos (`☰`) por **Telemedicina / especialidad** e **Interconsultas emitidas (IC)**.

## Atajos de teclado

| Contexto | Atajo | Acción |
| :--- | :--- | :--- |
| Global | `Alt + Shift + E` *(configurable en `chrome://extensions/shortcuts`)* | Abrir el Panel Lateral desde cualquier pestaña |
| Eloísa (página) | `Ctrl / Cmd + S` | Guardar / Agregar el cajón lateral activo en Eloísa |
| Eloísa (página) | `Ctrl / Cmd + K` | Paleta de navegación rápida a secciones y aceleradores en Eloísa |
| Eloísa (Anamnesis / Indicaciones) | `/control `, `/ef `, `/plan `, `/alarma `, `/meds ` | Expansión automática de plantillas o fármacos activos al pulsar Espacio/Enter |
| Panel Lateral | `Ctrl / Cmd + K` | Paleta universal de acciones rápidas (Resumen, Lab, Imágenes, IA, Editar Anamnesis, Receta texto, Privacidad, Historial, Imprimir) |
| Panel Lateral | `Alt + P` | Activar / desactivar Modo privacidad (difumina Nombre y RUT, revela al pasar el cursor) |
| Panel Lateral | `/` | Enfocar buscador instantáneo |
| Panel Lateral | `↑` / `↓` | Navegar atención anterior / siguiente |
| Panel Lateral | `Esc` | Cerrar visor PDF / modales de órdenes o IA / menús / filtros / salir de cronología o pantalla completa |

## Arquitectura modular (ES Modules nativos, sin build step)

```text
├── AGENTS.md                # Constitución operativa para IA y desarrolladores (invariantes, gates CI, comandos)
├── manifest.json            # MV3, sidePanel, host_permissions (Eloísa) + optional_host_permissions (IA, MMRAD, Exalab, SYSLAB, cuenta Firebase)
├── background.js            # Service Worker: selección de pestaña Eloísa, inyección in-page y gateways IA / MMRAD / SYSLAB / cuenta
├── content.js               # Puente same-origin inyectable (token Rayen confinado; nunca accede a claves IA)
├── inpage/                  # Capa in-page dentro de Eloísa (1 archivo por flujo + 1 MutationObserver compartido):
│   ├── dom.js               # Helpers XSS-safe, setters React, observador DOM único, selectores Eloísa y toast compartido
│   ├── recipe-copier.js     # Renovador rápido de recetas previas en el formulario oficial de Eloísa
│   ├── clinical-accelerators.js # Copiar Dx previos, presets de OA y actividades favoritas
│   ├── encounter-ux.js      # Flujo Atención: snippets/macros + fármacos activos, semáforo pre-cierre, Ctrl+S / Ctrl+K
│   ├── agenda-ux.js         # Flujo Agenda: Pacientes citados (estados, resumen, filtro) + Copiar RUN 1-clic
│   ├── eloisa-compat.css    # Elimina bloqueo de ancho mínimo (.rescheck-modal) en Eloísa
│   └── eloisa-inpage.css    # Estilos aislados (.eap-rc-*, .eap-acc-*, .eap-ux-*, .eap-ag-*) in-page
├── lib/
│   ├── lru.js               # LruCache acotado con onEvict + RequestGate anti-race-condition
│   ├── rayen-contracts.js   # Contratos Rayen núcleo (chunking >100d, ReportePDF, estado abierto, eventos, VAULT_DB_NAME)
│   ├── rayen-catalogs.js    # Matchers de arsenal farmacéutico, CIE-10 y esquema breve de fármacos (fuera del SW)
│   ├── mmrad.js             # Motor de transporte/parser MMRAD RIS + Visualizador Universitas (sesión propia Chrome)
│   ├── syslab.js            # Cliente SYSLAB Mac Mini (Bearer + ngrok-skip-browser-warning, lotes ≤3, PDF ≤4 MiB)
│   ├── firebase.js          # Gateway REST de la cuenta opcional (Identity Toolkit + Firestore, sin SDK, rutas confinadas a users/<uid>)
│   ├── ai/
│   │   └── providers.js     # Adaptadores directos Anthropic Claude, OpenAI, DeepSeek + guard PHI en salida
│   └── clinical/            # Dominio clínico ESM puro:
│       ├── formatters.js    # RUT, fechas Rayen, edad, nombres sin 2° nombre, diagnósticos
│       ├── prescriptions.js # Recetas limpias, abreviación compacta, indicaciones deduplicadas
│       ├── normalizer.js    # Normalización e hidratación inmutable de atenciones
│       ├── scheduled.js     # Normalización y reconciliación de citas agendadas (ListaPacientesCitados / DOM)
│       ├── documents.js     # Documentos emitidos (Rx, OA, IC, Ex) y parámetros ReportePDF
│       ├── queries.js       # Filtros, facetas Telemedicina/IC, agrupación por paciente, resúmenes
│       ├── patient-summary.js # Agregador determinístico longitudinal sin IA (alergias, Dx, fármacos, OA/IC)
│       ├── patient-profile.js # Normalizador de previsión (FONASA/PRAIS), teléfonos y adjuntos externos (GestorDocumento)
│       ├── orders-common.js / orders-lab.js / orders-imaging.js / orders.js
│       ├── document-generator.js # Modelo de documentos clínicos HHR/neutros, plantillas y prerrelleno
│       ├── deidentify.js    # Motor de desidentificación clínica (doble capa + verificador fail-closed)
│       ├── ai-context.js    # Empaquetador ClinicalCaseV1, presupuesto de tokens y 5 presets clínicos
│       ├── ai-sources.js    # Fuentes opcionales del contexto IA (antecedentes, fármacos en uso, laboratorio, imágenes) ya desidentificadas
│       ├── ai-providers.js  # Accessor ESM de proveedores IA
│       ├── pdf-text.js / pdf-merge.js # Flujo de texto a PDF y unidor único (portada, índice, numeración, omitidos)
│       ├── record-export.js / referral-report.js # Modelo de la ficha completa en PDF y del informe de derivación de una página
│       ├── mmrad.js / syslab.js # Accessors ESM de motores MMRAD y SYSLAB
│       ├── write-contracts.js # Elegibilidad de escritura, normalización de borradores IA y contratos v4.0
│       └── types.js         # Contratos JSDoc canónicos verificados con tsc --noEmit
├── ui/
│   ├── bridge.js            # Frontera ÚNICA para APIs chrome.* (runtime, storage local/sync/session, tabs, permissions)
│   ├── dom.js               # Render XSS-safe (textContent), el({ icon, iconText }), createDropdownMenu, debounce
│   ├── icons.js             # Set único de iconos SVG de trazo (currentColor): svgIcon, iconLabel, ranuras data-icon de sidepanel.html
│   ├── doc-menus.js / binary.js # Menús desplegables unificados (Rx, OA, IC, Ex, Adj) y utilidades binarias
│   ├── store.js             # Estado canónico reactivo con slices sucios
│   ├── modal-registry.js    # Registro central de los 11 modales clínicos y enrutador de acciones
│   ├── session-cache.js     # Caché RAM de sesión (TTL 4h, aislamiento por profesional, cero disco)
│   ├── encrypted-vault.js   # Bóveda local cifrada AES-GCM 256 (IndexedDB) solo para atenciones cerradas (TTL 72h, purga en logout)
│   ├── ai-key-vault.js      # Bóveda nube cifrada PBKDF2/AES-GCM para claves API IA en storage.sync (cero texto plano)
│   ├── account-crypto.js / account-session.js # Cuenta opcional: cifrado PBKDF2/AES-GCM en el equipo y sesión correo+contraseña
│   ├── account-sync.js / account-sync-items.js / account.js / account-modal.js # Sincronización local-first, qué viaja y diálogo «Cuenta y sincronización»
│   ├── data-loader.js       # Orquestación SWR caché/bóveda/red, búsqueda global por RUN, historial paciente y deduplicación
│   ├── filter-bar.js        # Filtros clínicos dinámicos (Estado, Telemedicina/tipo, IC, píldoras y progreso)
│   ├── hydrator.js          # Cola de hidratación en segundo plano con concurrencia acotada (máx. 3)
│   ├── pdf-viewer.js / print-document.js / print-host.js
│   ├── pdf-bundle.js / export-actions.js / section-print.js / syslab-pdf-menu.js # PDF unidos, impresora por sección y menú «PDF unido» de SYSLAB
│   ├── record-export-modal.js / patient-history-fetch.js # Diálogo «Ficha completa en un PDF» y lectura del historial completo
│   ├── clinical-sources.js  # Lecturas fail-closed de SYSLAB, MMRAD y Exalab para exportación, derivación, IA y moldes (nunca pide token, permiso ni sesión)
│   ├── referral-report.js   # Acción «Informe de derivación» del Resumen clínico
│   ├── ai-source-picker.js / safe-markdown.js # Fila «Fuentes» del Asistente IA y render seguro de Markdown
│   ├── order-patient-card.js / lab-order-modal.js / imaging-order-modal.js
│   ├── document-generator.js / document-sheet-view.js / document-signing-assets.js # Hoja viva editable A4/Carta + firma/timbre en IndexedDB
│   ├── ai-assistant-modal.js / ai-config-store.js / ai-config-panel.js # Asistente IA sin ID + bóveda Sync + prompts guardados
│   ├── anamnesis-editor-modal.js # Editor y guardado directo de Anamnesis en Eloísa (TimeStamp optimista)
│   ├── command-palette.js   # Paleta universal Ctrl/Cmd+K en el Panel Lateral
│   ├── upcoming-agenda.js   # Agenda futura sobre la lista: gesto de scroll hacia arriba, tramos de 14 días y barra de estado
│   ├── preconsult-drafts.js / preconsult-generator.js / preconsult-modal.js / preconsult-card.js  # Moldes de preconsulta: almacén cifrado y sincronizado, fuentes + IA desidentificada, diálogo y tarjeta del visor
│   ├── rx-text-modal.js     # Cuadro rápido de receta en texto sin PDF + copia simplificada
│   ├── patient-summary-modal.js # Cuadro instantáneo de resumen longitudinal del paciente (sin IA)
│   ├── mmrad-modal.js / syslab-modal.js / syslab-results-view.js / exalab-client.js / exalab-modal.js
│   ├── patient-extras.js    # Gestor RAM LRU de previsión, teléfonos, FarmacoEnUso y apertura SAS de adjuntos
│   ├── follow-patient.js    # Controlador de seguimiento automático al paciente activo en Eloísa
│   ├── session-controller.js # Coordinador testeable de conexión, logout, cambio de clínico, offline/online y polling
│   ├── health-status.js     # Diagnóstico estructural 100 % sin PHI para Ctrl/Cmd+K -> Estado del panel
│   ├── timeline-view.js / shortcuts.js / list-view.js / detail-header.js / detail-docs-bar.js / detail-view.js
├── styles/                  # CSS por capas 100 % tokenizado dark/light + escala tipográfica --fs-* (tokens, layout, list, detail, timeline, modal, mmrad, syslab, orders, document-generator, ai, export)
├── sidepanel.html / .css / .js
├── scripts/
│   └── check.sh             # Compuerta única canónica (manifiesto, sintaxis, higiene, tsc 100 % strictNullChecks y tests)
├── docs/
│   ├── ARCHITECTURE_MAP.md  # Mapa completo de capas, contratos de escritura (Anamnesis/Receta/OA/Cierre) y evolución v4–v6
│   ├── DECISIONS.md         # ADRs (porqué de las 6 decisiones arquitectónicas clave)
│   └── SMOKE_CHECKLIST.md   # Checklist de humo manual de 2 minutos en Eloísa real antes de etiquetar una versión
└── tests/                   # Suite unitaria en Node 22 + fake-dom compartido (sin build step ni deps)
```

## Instalación en Chrome / Opera

1. Abre `chrome://extensions/` (o `opera://extensions`).
2. Activa el **Modo de desarrollador**.
3. Haz clic en **Cargar descomprimida** (*Load unpacked*) y selecciona esta carpeta (`eloisa-atenciones-previas`).
4. Abre `https://clinicohangaroa.eloisa.cl/main`, inicia sesión y pulsa **Atenciones Previas** o `Alt + Shift + E`.

## Validación y pruebas

```bash
./scripts/check.sh            # sintaxis, 4 compuertas de higiene, tsc (100 % strictNullChecks) y suite unitaria
./scripts/check.sh --coverage # mismo flujo + cobertura real por archivo y rama
```

## Privacidad y seguridad

- `host_permissions` permanentes se limitan exclusivamente a `https://clinicohangaroa.eloisa.cl/*`.
- **Exalab SSMO.** La extensión envía el RUT de la atención seleccionada directamente por HTTPS al portal `exalab.saludoriente.cl` al pulsar **Consultar folios** y, si Exalab ya está autorizado y con sesión abierta, al preparar un molde de preconsulta, al comprobar si uno quedó desactualizado o al generar la *Ficha completa en un PDF* con la casilla de Exalab marcada. Al abrir ese diálogo solo se comprueba la sesión del portal, sin enviar ningún RUT. Chrome adjunta su sesión del portal. Los folios y PDF permanecen en memoria hasta cerrar la vista o cambiar de atención. La comprobación de identidad en el PDF usa [PDF.js 6.5.438](https://github.com/mozilla/pdf.js/releases/tag/v6.5.438) incluido en la extensión.
- Las APIs de IA (`api.anthropic.com`, `api.openai.com`, `api.deepseek.com`) y el portal radiológico MMRAD (`ris.mmrad.cl`) son **100 % opcionales** (`optional_host_permissions`), se activan solo si el clínico lo autoriza, y MMRAD reutiliza únicamente tu sesión activa del navegador (jamás guarda contraseñas). Las APIs de IA reciben únicamente casos verificados sin PHI y nunca pasan por servidores intermedios ni por `content.js`.
- **Cuenta opcional (Firebase propio).** Solo viaja configuración del profesional (nunca atenciones ni datos de pacientes), cifrada en el equipo con una frase que no se guarda. Los tres orígenes de Google son `optional_host_permissions` y se piden al guardar la configuración. Contraseña y frase nunca se almacenan; los tokens de sesión quedan en almacenamiento de sesión salvo que marques «Recordar en este equipo». Detalle en [`docs/FIREBASE_SETUP.md`](docs/FIREBASE_SETUP.md).
- **Cero nubes externas para datos clínicos:** la extensión nunca envía atenciones ni PHI a bases de datos de terceros. La caché delta local (`ui/encrypted-vault.js`) almacena únicamente atenciones cerradas cifradas en el propio equipo con Web Crypto `AES-GCM 256` (llave no-extraíble + AAD por profesional + TTL 72 h) y se elimina completamente al cerrar sesión en Eloísa o cambiar de profesional; `chrome.storage.sync` solo sincroniza preferencias genéricas sin PHI (macros, actividades favoritas, grupos de laboratorio y diseño del panel) protegidas por guardia anti-RUT/correo/secretos.
