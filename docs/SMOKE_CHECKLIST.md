# Checklist de humo en Eloísa real (2 minutos)

> Los tests unitarios protegen los contratos internos, pero **Eloísa en producción tiene la última palabra**.
> Recorre estos 8 puntos tras recargar (`↻`) la extensión en Chrome/Opera antes de etiquetar una versión.

1. **Sesión y lista del día**
   - [ ] Abre `https://clinicohangaroa.eloisa.cl/main` y el Panel Lateral (`Alt + Shift + E`).
   - [ ] Verifica que cargan tus atenciones y *Pacientes citados* sin errores en consola ni advertencias de permiso.
   - [ ] En la lista principal, cada fila muestra nombre y `RUN · edad` (sin diagnóstico; el diagnóstico solo aparece en las filas del historial de un paciente); las atenciones completadas no llevan icono y las abiertas o inasistentes sí (junto al nombre). El contador dice `N atenciones · M pacientes`.
   - [ ] Al abrir una atención, la cabecera muestra el botón **Acciones** con texto, el RUN al inicio de la segunda línea y los chips de documentos (`Rx`, `OA`, `IC`) con contorno; el chip con icono de lista despliega el detalle documento por documento.
   - [ ] Con la lista en su tope, haz scroll hacia arriba: aparece *¿Cargar tu agenda de las próximas 2 semanas?*; un segundo scroll hacia arriba la carga sobre la lista con un separador por día y la marca *Hoy y anteriores*. Otro scroll hacia arriba en el tope trae dos semanas más sin preguntar; `✕` la oculta.
   - [ ] Con la cuenta desbloqueada, abre una cita futura: el visor ofrece **Preparar**. Genera el resumen con IA, agrega un pendiente y guarda: la fila muestra la marca de *preparado* y el visor el molde con **Copiar**. Con la cuenta bloqueada, el diálogo avisa y no permite guardar.
   - [ ] Con Exalab autorizado y la sesión de ClaveÚnica abierta, genera un molde: la línea de fuentes muestra **Laboratorio (Exalab) (N)** y el resumen menciona valores de esos informes. Cierra la sesión de Exalab y regenera: debe decir *Laboratorio (Exalab): no disponible* sin abrir el portal.
   - [ ] Pulsa `Ctrl/Cmd + K` → `🩺 Estado del panel` y confirma versión, `Conectada`, bóveda y sync (sin PHI).

2. **Seguimiento automático y privacidad**
   - [ ] Activa `Seguir` y selecciona otro paciente en *Pacientes citados*: el panel debe saltar solo a ese paciente.
   - [ ] Pulsa `Alt + P`: nombre y RUT deben difuminarse y revelarse solo al pasar el cursor.

3. **Historial, Resumen clínico y Adjuntos**
   - [ ] Abre **Historial completo** → **Resumen**: revisa diagnósticos, `FarmacoEnUso`, previsión, teléfono 1-clic y sección de adjuntos (`GestorDocumento`).
   - [ ] Abre una receta rápida con `Rx ▾` → *Ver texto rápido* y otra en **PDF**; cierra con `Esc` y confirma que el foco vuelve al botón original.

4. **Órdenes clínicas (Laboratorio e Imágenes)**
   - [ ] Abre *Orden de laboratorio*: confirma previsión FONASA/PRAIS preseleccionada y **`N° Ficha` vacío**.
   - [ ] Prueba `Imprimir` y la vista previa (icono de ojo) en Laboratorio o Imágenes.
   - [ ] Con el panel angosto (~400 px), revisa la cabecera de *Orden de laboratorio*, *Orden de imágenes*, MMRAD y SYSLAB: título, píldora de paciente y botones no se superponen (las acciones pueden bajar a una segunda fila).

5. **Escritura y aceleradores dentro de Eloísa**
   - [ ] En una atención abierta propia, confirma que aparece `Editar` en Anamnesis y las píldoras in-page (`Copiar receta previa`, `Copiar diagnósticos previos`, presets OA, `/macros`).
   - [ ] Si hay atenciones abiertas, verifica que aparezca la píldora `N abiertas` (icono de candado abierto) y desaparezca cuando todas estén cerradas.

6. **Cierre de sesión y seguridad (hueso sagrado)**
   - [ ] Al cerrar sesión en Eloísa, el Panel Lateral debe limpiar inmediatamente la pantalla y purgar la caché local.
   - [ ] Recargar la extensión en `chrome://extensions` con Eloísa abierto **no** debe dejar botones duplicados ni errores `Extension context invalidated`.

7. **Red hospitalaria, tema, MMRAD y SYSLAB**
   - [ ] Prueba alternar tema y densidad cómoda desde el menú **Más opciones** de la barra superior (o `Ctrl/Cmd + K`): contraste legible y PDFs/órdenes siempre en papel blanco.
   - [ ] Abre **`📋+ ▾` → Imágenes e informes MMRAD**: autoriza `ris.mmrad.cl`, confirma lista de estudios con sesión activa, expande/copia un informe, abre PDF oficial y abre **Universitas ↗**.
   - [ ] Abre **`📋+ ▾` → Resultados Lab SYSLAB**: pega `SYSLAB_EXTENSION_TOKEN` en `Config`, autoriza el túnel HTTPS del Mac Mini, prueba `Probar /health`, despliega resultados, compara 2–3 órdenes y abre un PDF oficial.
   - [ ] Si la pestaña pasa brevemente a *Offline* (DevTools → Network → Offline) y vuelve a *Online*, el panel avisa sin congelarse y reconecta automáticamente al volver la red.

8. **Impresión, exportación y fuentes de IA (`v6.4.0`)**
   - [ ] **Impresora `▾` → Ficha completa en un PDF…**: genera con *Último año* y confirma portada, índice, páginas numeradas y que los documentos oficiales de Eloísa se leen completos. Si SYSLAB o MMRAD no están autorizados, sus casillas deben aparecer desactivadas con el motivo. Con Exalab autorizado y la sesión de ClaveÚnica abierta, la casilla **Laboratorio Exalab** queda marcada y el PDF incluye sus folios; sin sesión aparece desactivada con el motivo.
   - [ ] En el visor, usa la impresora pequeña de *Recetas* o *Exámenes* (texto de la sección y documentos unidos) y la de *Adjuntos*: la **vista previa en el panel** debe mostrar el PDF o la imagen con anterior/siguiente; anota si algún adjunto solo abre por enlace (sin imprimir ni descargar).
   - [ ] En *Resultados Lab SYSLAB* prueba **PDF unido `▾`** (visibles y solo alteradas) y, en *Exalab SSMO*, **PDF unido (N)**.
   - [ ] En **Resumen clínico**, pulsa **Informe de derivación** y confirma que cabe en una página y que los datos coinciden con el resumen.
   - [ ] En **Asistente IA**, marca *Laboratorio* e *Imágenes* en **Fuentes**, revisa el contador de tokens y, con *Copiar para IA*, confirma que el texto copiado no contiene nombre, RUN ni fechas absolutas.
