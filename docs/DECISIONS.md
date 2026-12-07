# Architectural Decision Records (ADRs)

Registro breve y vivo del **porqué** detrás de las decisiones estructurales clave de `eloisa-atenciones-previas`, para que cualquier desarrollador o agente IA entienda los fundamentos antes de proponer cambios.

---

## ADR-001: Cero paso de *build* y cero dependencias npm en producción
- **Decisión:** El código fuente se ejecuta tal cual en Chrome/Opera MV3 (ES Modules nativos en el Side Panel; scripts clásicos IIFE donde MV3 lo exige) y en Node 22 (`node --test`). No se usan Vite, Webpack, TypeScript compilado ni frameworks UI.
- **Por qué:** En un entorno hospitalario real (Hospital Hanga Roa), cargar la extensión descomprimida desde git debe tomar 5 segundos en cualquier box, sin `npm install`, sin cadenas de suministro frágiles y con trazas de error 1:1 con los archivos fuente. La seguridad de tipos se obtiene igualmente vía `checkJs` + `strictNullChecks: true` en el 100 % del repositorio (`jsconfig.json`, `tsc --noEmit`).
- **Cuándo revisarlo:** Solo si la extensión llegara a requerir compilación obligatoria de un SDK de terceros sin bundle ESM/UMD nativo.

## ADR-002: Frontera estricta Classic IIFE (`background.js`, `content.js`, `inpage/`, `lib/`) vs. ESM (`sidepanel.js`, `ui/`, `lib/clinical/`)
- **Decisión:** El Service Worker (`background.js`) y la pestaña Eloísa (`content.js` + `inpage/*.js`) usan IIFE/UMD clásicos; el dominio clínico puro (`lib/clinical/`) y toda la UI del Panel Lateral (`ui/`) usan ES Modules nativos.
- **Por qué:** Chrome MV3 content scripts no soportan `import` estático directo desde `manifest.json` sin bundler, mientras que el Side Panel soporta `<script type="module">` de forma nativa. Mantener el dominio clínico puro en ESM (`lib/clinical/*.js`) evita contaminar el Service Worker con lógica de presentación o parsers pesados.
- **Guardrail:** `tests/background.test.mjs` exige paridad exacta entre `manifest.json` y `INPAGE_CSS_FILES` / `INPAGE_SCRIPT_FILES`.

## ADR-003: Separación de privilegios por origen en `background.js` (`sender.tab`)
- **Decisión:** Los mensajes privilegiados del Panel Lateral (`BRIDGE_CALL`, `OPEN_OR_FOCUS_TAB`, `AI_*`, `MMRAD_*`, `SYSLAB_*`) solo se aceptan desde páginas internas de la extensión (`!sender.tab`). Las notificaciones desde contenido (`SESSION_CHANGED`, `ACTIVE_PATIENT_CHANGED`) solo se aceptan desde pestañas cuyo origen sea `https://clinicohangaroa.eloisa.cl`.
- **Por qué:** Defensa en profundidad: aunque los content scripts viven en un mundo aislado, separar explícitamente qué puede pedir una pestaña web versus el Side Panel minimiza la superficie de ataque y evita purgas falsas o abuso de gateways externos.

## ADR-004: Desidentificación clínica en doble capa *fail-closed* antes de cualquier IA
- **Decisión:** Todo caso clínico destinado a IA atraviesa dos capas independientes en `lib/clinical/deidentify.js` (remoción estructural + scrubbing contextual de texto libre) más un verificador independiente en `background.js` (`assertNoObviousPhi`) antes de ejecutar `fetch`. Ante cualquier sospecha de RUT, correo o patrón residual, el envío se bloquea.
- **Por qué:** Nunca deben salir identificadores de pacientes (PHI) hacia APIs de terceros ni pasar por servidores intermedios.

## ADR-005: Doble bóveda cifrada local y en nube (cero texto plano)
- **Decisión:**
  1. **Atenciones cerradas (`ui/encrypted-vault.js`):** caché delta local en IndexedDB cifrada con `AES-GCM 256` (llave no extraíble + AAD ligado al profesional `nodeId:fnpId` + TTL 72 h + purga total al cerrar sesión). Jamás se sincroniza a la nube.
  2. **Claves API IA (`ui/ai-key-vault.js`):** bóveda opcional sincronizada en `storage.sync` cifrada en el cliente con `PBKDF2-HMAC-SHA256` (210.000 iteraciones) + `AES-GCM 256` + PIN del clínico.
- **Por qué:** Permite velocidad instantánea en consultas crónicas y portabilidad de claves entre boxes sin almacenar jamás PHI ni secretos en texto plano en `storage.sync`.

## ADR-006: Librerías pesadas vendoreadas offline (`vendor/`) y renderizado XSS-safe sin framework
- **Decisión:** `pdf-lib` y `PDF.js` viven fijadas localmente en `vendor/` (cero CDNs externos); toda la UI del Panel Lateral se construye mediante `el()` / `textContent` (`ui/dom.js`) y estado reactivo por *slices* (`ui/store.js`).
- **Por qué:** Cero superficie XSS (`innerHTML` prohibido en CI), cumplimiento estricto de CSP MV3 y funcionamiento garantizado en redes hospitalarias restringidas.

## ADR-007: Cuenta opcional sobre Firebase REST, cifrada en el cliente y *local-first*
- **Decisión:** La configuración del profesional puede seguirlo entre equipos mediante un proyecto Firebase **propio** (config pegada por el usuario, nunca en el repositorio). Sin SDK: `lib/firebase.js` llama a Identity Toolkit y Firestore por REST desde el *service worker*, igual que los demás gateways opcionales. Todo documento se cifra en el panel (`ui/account-crypto.js`, PBKDF2-SHA256 + AES-256-GCM, AAD `uid|docId`) con una frase que no se persiste; Firebase solo guarda texto cifrado. El motor (`ui/account-sync.js`) reconcilia en segundo plano y nunca bloquea el uso clínico.
- **Por qué:** `storage.sync` exige la misma cuenta de navegador en todos los equipos y no admite imágenes (8 KB por clave); el SDK de Firebase obligaría a un paso de *build* (ADR-001). Correo + contraseña evita un cliente OAuth y su consentimiento. Cifrar en el cliente mantiene la regla de cero secretos en texto plano aun si el proyecto o las reglas se configuran mal.
- **Acceso con Google (v6.11.0):** sin depender de `chrome.identity` ni de un cliente OAuth propio: el *service worker* pide a Identity Toolkit la URL de Google (`createAuthUri`, que fija el *nonce* en un `sessionId`), la abre en una pestaña normal, lee solo la URL con que Google vuelve al controlador `https://<proyecto>.firebaseapp.com/__/auth/handler` (prefijo exacto, solo esa pestaña), la cierra antes de que el controlador actúe y canjea la respuesta con `signInWithIdp`. Las API de pestañas se inyectan en `lib/firebase.js`; una carga útil del panel nunca puede reemplazarlas. Con el registro cerrado solo entran correos que ya tienen usuario.
- **Reglas de conflicto:** primer contacto de un equipo → gana la cuenta; cambio en un solo lado → gana ese lado; cambio en ambos → último cambio gana y se avisa. Las imágenes (firmas/timbres) viajan como documentos aparte y una descarga incompleta nunca se escribe.
- **Guardrail:** `tests/firebase-gateway.test.mjs` (rutas confinadas, permisos opcionales, remitente, saneo de errores, reglas por uid) y `tests/account-sync.test.mjs` (dos equipos simulados, nada en claro en el servidor, conflictos, sin red).
- **Cuándo revisarlo:** antes de sincronizar cualquier dato clínico (requiere confirmación institucional) o si se necesitara cambio de frase sin borrar la cuenta.

## ADR-008: Moldes de preconsulta — dato clínico solo sellado, con la llave de la cuenta
- **Decisión:** Un molde de preconsulta es texto clínico de un paciente, así que nunca existe en claro fuera de la memoria del panel: se sella con la llave de la cuenta (ADR-007) antes de escribirse en `storage.local` y en `users/<uid>/drafts`. Sin cuenta desbloqueada no se guarda ni se lee nada. Junto al texto cifrado quedan en claro solo un id de documento opaco (hash de usuario + cita), la hora del último cambio y, en el equipo, la fecha de la cita.
- **Por qué:** una sola llave y un solo sobre para el equipo y la nube evita un segundo esquema de cifrado local y hace que el segundo equipo pueda leer el molde con la misma frase. La fecha de la cita en claro (solo local) permite el borrado de resguardo aunque la cuenta esté bloqueada. El plan gratuito de Firebase no tiene tareas programadas, por eso todo el ciclo de vida corre en el cliente.
- **Ciclo de vida:** sin caducidad antes de la cita; borrado cuando la atención de la cita queda completada; borrado de resguardo `PRECONSULT_SAFETY_DAYS` (7) días después de la fecha de la cita; los borrados viajan como marcadores hasta que la cuenta los confirma.
- **IA:** el resumen se pide por la ruta desidentificada existente (ADR-004); el molde resultante puede contener lo que el profesional escriba, y por eso se trata como PHI.
- **Exalab como fuente:** los informes de Exalab son PDF de formato libre, sin campos estructurados. Para que su cabecera no llegue al proveedor de IA se usa una lista de admisión (`extractLabReportResultLines`): solo pasan líneas con un analito y un valor numérico o cualitativo, y toda línea que nombre a una persona, un identificador, un lugar, una fecha rotulada o una firma se descarta entera; un informe cuyo texto no conserva saltos de línea no aporta nada. Después corren el desidentificador y el verificador *fail-closed* de siempre. La lectura es sin ventana y *fail-closed*: sin permiso de host o sin sesión de ClaveÚnica la fuente queda «no disponible», nunca se abre el portal. El texto de un PDF solo se usa tras la verificación de RUT del cliente de Exalab.
- **Riesgo aceptado y pendiente:** el texto cifrado sale del equipo y de la red del hospital hacia un proyecto Firebase personal. **Requiere confirmación institucional antes de usarse con pacientes reales.**
- **Guardrail:** `tests/preconsult-drafts.test.mjs` (nada en claro en el equipo ni en la cuenta, dos equipos simulados, borrado al completar y por resguardo, IA sin identificadores, Exalab solo con filas de resultados y sin pedir permiso ni sesión) y `tests/exalab.test.mjs` (texto del informe solo tras la verificación de identidad, con un PDF sintético real).
- **Cuándo revisarlo:** si la institución exige que el dato no salga de su red (volver a un almacén solo local) o si se agregan fuentes nuevas al molde.
