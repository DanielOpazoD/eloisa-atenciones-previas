# Mapa de Arquitectura y Contratos Clínicos — Eloísa

Este documento consolida la arquitectura vigente de **`eloisa-atenciones-previas`** (Panel Lateral + capa `inpage/` dentro de Eloísa) y mantiene documentados los contratos reales de **lectura, guardado de formularios clínicos (Anamnesis, Recetas, Orden de Atención Interna, Atención) y cierre de atención** en la API de Eloísa / Rayen (`/API/api/rayen/...`). Para las reglas operativas diarias de contribución e IA, consulta [AGENTS.md](../AGENTS.md).

> **Privacidad:** todos los esquemas y ejemplos de este documento son 100 % estructurales y libres de datos identificatorios de pacientes o profesionales (cero PHI, cero tokens).

---

## 1. Mapa actual de capas

```mermaid
flowchart TB
  subgraph ELOISA["Pestaña Eloísa (Same-Origin · Classic IIFE)"]
    DOMBASE["inpage/dom.js\nHelpers React-safe · 1 único MutationObserver\nSelectores canónicos Eloísa · Toast compartido"]
    CS["content.js + inpage/rayen-dom-reader.js + inpage/rayen-{action,write}-handlers.js\nPuente autenticado (token confinado) · lectura DOM · 15 handlers RPC Rayen"]
    INP["Módulos in-page (1 archivo por flujo)\ninpage/recipe-copier.js (+ recipe-form-driver, recipe-copier-view) · diagnosis-copier.js · clinical-accelerators.js\ninpage/encounter-ux.js (+ encounter-quick-nav) · agenda-ux.js\n+ eloisa-compat.css · eloisa-inpage.css"]
    DOMBASE --> CS
    DOMBASE --> INP
    CS <--> INP
  end

  subgraph SW["Service Worker MV3 (Classic · importScripts)"]
    BG["background.js\nLista única INPAGE_CSS/SCRIPT_FILES\nSelección de pestaña, auto-inyección, relay sin PHI, gateways IA / MMRAD / SYSLAB (+ keepalive MV3)"]
    AIP["lib/ai/providers.js + lib/mmrad{-parser,}.js + lib/syslab.js (transporte) + lib/firebase.js (cuenta) + lib/lru.js + lib/rayen-contracts.js\nAnthropic Claude (5.5/5.2) · OpenAI · DeepSeek · MMRAD RIS · Puente SYSLAB · Firebase REST (cuenta opcional)"]
    BG --> AIP
  end

  subgraph PANEL["Side Panel (ES Modules nativos, sin build step)"]
    BR["ui/bridge.js\nFrontera única chrome.* (runtime, storage local/sync/session, tabs, permissions)"]
    ST["ui/store.js\nEstado reactivo + slices sucios (privacyMode, theme, density, followActivePatient, openOnlyFilter)"]
    DL["ui/data-loader.js + session-cache.js + encrypted-vault.js + ai-key-vault.js + hydrator.js + patient-extras.js\nSWR RAM (<50 ms) + Bóveda local AES-GCM (72h) + Bóveda nube IA PBKDF2/AES-GCM + extras RAM LRU"]
    DOM["lib/clinical/* (fachada lib/clinical/index.js)\nformatters · prescriptions · normalizer (+ record-updates) · scheduled · documents · queries · patient-summary\npatient-profile · orders-{common,lab,imaging} · order-signing · document-generator · deidentify · ai-context\nai-providers · mmrad · syslab (+ syslab-clinical, syslab-format, lab-trends) · snippets · write-contracts · types · contracts"]
    UI["Vistas, Menús y Registro de Modales XSS-safe (ui/modal-registry.js)\nlist-view · detail-header · detail-view · timeline-view · doc-menus · binary · filter-bar · header-bar · search-bar · follow-patient\nsession-controller · health-status · command-palette · shortcuts · pdf-viewer · print-document · print-host · snippet-picker\norder-patient-card · order-signing-panel · lab/imaging-order-modal · document-generator (+ sheet-view, signing-assets)\nrx-text-modal · patient-summary-modal · mmrad-modal (+ results-view) · syslab-modal (+ config-store, data-controller, results-view, panels-view, lab-trends-view) · exalab-{client,modal}\nai-assistant-modal (+ ai-assistant-view, ai-config-store, ai-config-panel, ai-source-picker, safe-markdown) · anamnesis-editor-modal\npdf-bundle · export-actions · section-print · syslab-pdf-menu · record-export-modal · clinical-sources · referral-report\naccount (+ account-session, account-crypto, account-sync, account-sync-items, account-modal)"]
    BR <--> ST
    DL <--> ST
    DOM --> ST
    ST --> UI
  end

  CS <--> BG
  BG <--> BR
```

### Catálogo de archivos

Única lista de archivos con su responsabilidad (el README remite aquí). Un módulo nuevo se agrega en esta lista en el mismo PR.

```text
├── AGENTS.md                # Constitución operativa para IA y desarrolladores (invariantes, gates CI, comandos)
├── manifest.json            # MV3, sidePanel, host_permissions (Eloísa) + optional_host_permissions (IA, MMRAD, Exalab, SYSLAB, cuenta Firebase)
├── background.js            # Service Worker: selección de pestaña Eloísa, inyección in-page y gateways IA / MMRAD / SYSLAB / cuenta
├── content.js               # Puente same-origin inyectable (token Rayen confinado; nunca accede a claves IA)
├── inpage/                  # Capa in-page dentro de Eloísa (1 archivo por flujo + 1 MutationObserver compartido):
│   ├── dom.js               # Helpers XSS-safe, setters React, observador DOM único, selectores Eloísa y toast compartido
│   ├── rayen-dom-reader.js  # Lector no invasivo del DOM de Eloísa (Pacientes citados, paciente activo)
│   ├── rayen-write-handlers.js # Las únicas acciones que escriben en Eloísa: lectura fresca y PUT de anamnesis (single-flight, 409)
│   ├── rayen-action-handlers.js # Acciones RPC de lectura del puente (historial, citas, catálogos previos, adjuntos) + las de escritura
│   ├── recipe-form-driver.js # Escribe un fármaco en los cajones oficiales de receta de Eloísa (nunca guarda)
│   ├── recipe-copier-view.js # Constructor DOM puro sin estado del modal «Copiar receta previa»
│   ├── recipe-copier.js     # Controlador y orquestación del selector «Copiar receta previa» sobre el driver
│   ├── diagnosis-copier.js  # Copiar diagnósticos previos (CIE-10) en el formulario oficial de Eloísa
│   ├── clinical-accelerators.js # Presets de OA y actividades favoritas
│   ├── encounter-ux.js      # Flujo Atención: snippets/macros + fármacos activos y semáforo pre-cierre
│   ├── encounter-quick-nav.js # Ctrl/Cmd+S (Guardar del cajón superior) y paleta Ctrl/Cmd+K de la atención
│   ├── agenda-ux.js         # Flujo Agenda: Pacientes citados (estados, resumen, filtro) + Copiar RUN 1-clic
│   ├── eloisa-compat.css    # Elimina bloqueo de ancho mínimo (.rescheck-modal) en Eloísa
│   └── eloisa-inpage.css    # Estilos aislados (.eap-rc-*, .eap-acc-*, .eap-ux-*, .eap-ag-*) in-page
├── lib/
│   ├── lru.js               # LruCache acotado con onEvict + RequestGate anti-race-condition
│   ├── rayen-contracts.js   # Contratos Rayen núcleo (chunking >100d, ReportePDF, estado abierto, eventos, VAULT_DB_NAME)
│   ├── rayen-catalogs.js    # Matchers de arsenal farmacéutico, CIE-10 y esquema breve de fármacos (fuera del SW)
│   ├── mmrad-parser.js      # Parser puro MMRAD RIS (HTML, URLs, RUT/DV, secciones de informe, PDF embebido; cero red)
│   ├── mmrad.js             # Transporte HTTP/sesión MMRAD RIS + rescate secuencial de DV (reexporta API completa)
│   ├── syslab.js            # Cliente SYSLAB Mac Mini (Bearer + ngrok-skip-browser-warning, lotes ≤3, PDF ≤4 MiB)
│   ├── firebase.js          # Gateway REST de la cuenta opcional (Identity Toolkit + Firestore, sin SDK, rutas confinadas a users/<uid>)
│   ├── ai/
│   │   └── providers.js     # Adaptadores directos Anthropic Claude, OpenAI, DeepSeek + guard PHI en salida
│   └── clinical/            # Dominio clínico ESM puro:
│       ├── index.js         # Fachada única del dominio (lo que importan sidepanel.js y ui/)
│       ├── formatters.js    # RUT, fechas Rayen, edad, nombres sin 2° nombre, diagnósticos
│       ├── prescriptions.js # Recetas limpias, abreviación compacta, indicaciones deduplicadas
│       ├── normalizer.js    # Normalización e hidratación inmutable de atenciones
│       ├── record-updates.js # Cómo cambia un registro: refetch reciente, estado/usuario resuelto, anamnesis guardada
│       ├── scheduled.js     # Normalización y reconciliación de citas agendadas (ListaPacientesCitados / DOM)
│       ├── documents.js     # Documentos emitidos (Rx, OA, IC, Ex) y parámetros ReportePDF
│       ├── queries.js       # Filtros, facetas Telemedicina/IC, agrupación por paciente, resúmenes
│       ├── patient-summary.js # Agregador determinístico longitudinal sin IA (alergias, Dx, fármacos, OA/IC)
│       ├── patient-profile.js # Normalizador de previsión (FONASA/PRAIS), teléfonos y adjuntos externos (GestorDocumento)
│       ├── orders-common.js / order-signing.js / orders-lab.js / orders-imaging.js / orders.js
│       ├── document-generator.js # Modelo de documentos clínicos HHR/neutros, plantillas y prerrelleno
│       ├── deidentify.js    # Motor de desidentificación clínica (doble capa + verificador fail-closed)
│       ├── ai-context.js    # Empaquetador ClinicalCaseV1, presupuesto de tokens y 5 presets clínicos
│       ├── ai-sources.js    # Fuentes opcionales del contexto IA (antecedentes, fármacos en uso, laboratorio, imágenes) ya desidentificadas
│       ├── ai-providers.js  # Accessor ESM de proveedores IA
│       ├── pdf-text.js / pdf-merge.js # Flujo de texto a PDF y unidor único (portada, índice, numeración, omitidos)
│       ├── record-export.js / referral-report.js # Modelo de la ficha completa en PDF y del informe de derivación de una página
│       ├── mmrad.js / syslab.js # Accessors ESM de motores MMRAD y SYSLAB
│       ├── syslab-clinical.js / syslab-format.js # SYSLAB: muestras, rangos y prioridad; párrafo HHR, chips y comparación
│       ├── lab-trends.js    # Curvas longitudinales de laboratorio + VFG CKD-EPI 2021 sin raza + estadios KDIGO
│       ├── snippets.js      # Plantillas rápidas (/) sin PHI, disparador seguro y expansión de variables clínicas
│       ├── preconsult.js    # Reglas puras de moldes de preconsulta (llave por cita, huella de fuentes, ciclo de vida)
│       ├── write-contracts.js # Elegibilidad de escritura, normalización de borradores IA y contratos v4.0
│       └── types.js         # Contratos JSDoc canónicos verificados con tsc --noEmit
├── ui/
│   ├── bridge.js            # Frontera ÚNICA para APIs chrome.* (runtime, storage local/sync/session, tabs, permissions)
│   ├── dom.js               # Render XSS-safe (textContent), el({ icon, iconText }), createDropdownMenu, debounce
│   ├── icons.js             # Set único de iconos SVG de trazo (currentColor): svgIcon, iconLabel, ranuras data-icon de sidepanel.html
│   ├── doc-menus.js / binary.js # Menús desplegables unificados (Rx, OA, IC, Ex, Adj) y utilidades binarias
│   ├── store.js             # Estado canónico reactivo con slices sucios
│   ├── preferences.js       # Preferencias de vista: valores válidos, saneo y forma guardada (nunca el modo privacidad)
│   ├── modal-registry.js    # Registro central de los 11 modales clínicos y enrutador de acciones
│   ├── session-cache.js     # Caché RAM de sesión (TTL 4h, aislamiento por profesional, cero disco)
│   ├── encrypted-vault.js   # Bóveda local cifrada AES-GCM 256 (IndexedDB) solo para atenciones cerradas (TTL 72h, purga en logout)
│   ├── ai-key-vault.js      # Bóveda nube cifrada PBKDF2/AES-GCM para claves API IA en storage.sync (cero texto plano)
│   ├── account-crypto.js / account-session.js # Cuenta opcional: cifrado PBKDF2/AES-GCM en el equipo y sesión (correo+contraseña o Google)
│   ├── account-sync.js / account-sync-items.js / account.js / account-modal.js # Sincronización local-first, qué viaja y diálogo «Cuenta y sincronización»
│   ├── data-loader.js       # Orquestación SWR caché/bóveda/red, búsqueda global por RUN, historial paciente y deduplicación
│   ├── filter-bar.js        # Filtros clínicos dinámicos (Estado, Telemedicina/tipo, IC, píldoras, progreso) y sus controles (fechas, cajón de opciones)
│   ├── header-bar.js / search-bar.js # Barra de sesión, banner «En Eloísa», barra de historial; buscador y búsqueda por RUN
│   ├── topbar-menu.js       # Menú «Más opciones»: visor ampliado, tema, densidad y cuenta
│   ├── hydrator.js          # Cola de hidratación en segundo plano con concurrencia acotada (máx. 3)
│   ├── pdf-viewer.js / print-document.js / print-host.js
│   ├── pdf-bundle.js / export-actions.js / section-print.js / syslab-pdf-menu.js # PDF unidos, impresora por sección y menú «PDF unido» de SYSLAB
│   ├── record-export-modal.js / patient-history-fetch.js # Diálogo «Ficha completa en un PDF» y lectura del historial completo
│   ├── clinical-sources.js  # Lecturas fail-closed de SYSLAB, MMRAD y Exalab para exportación, derivación, IA y moldes (nunca pide token, permiso ni sesión)
│   ├── referral-report.js   # Acción «Informe de derivación» del Resumen clínico
│   ├── ai-source-picker.js / safe-markdown.js # Fila «Fuentes» del Asistente IA y render seguro de Markdown
│   ├── order-patient-card.js / order-signing-panel.js / lab-order-modal.js / imaging-order-modal.js
│   ├── document-generator.js / document-sheet-view.js / document-signing-assets.js # Hoja viva editable A4/Carta + firma/timbre en IndexedDB
│   ├── ai-assistant-modal.js / ai-assistant-view.js / ai-config-store.js / ai-config-panel.js # Asistente IA sin ID + vista + bóveda Sync + prompts guardados
│   ├── anamnesis-editor-modal.js / snippet-picker.js # Editor directo de Anamnesis + selector/gestor de plantillas rápidas (/) sin PHI
│   ├── command-palette.js   # Paleta universal Ctrl/Cmd+K en el Panel Lateral
│   ├── upcoming-agenda.js   # Agenda futura sobre la lista: gesto de scroll hacia arriba, tramos de 14 días y barra de estado
│   ├── preconsult-drafts.js / preconsult-generator.js / preconsult-modal.js / preconsult-card.js  # Moldes de preconsulta: almacén cifrado y sincronizado, fuentes + IA desidentificada, diálogo y tarjeta del visor
│   ├── rx-text-modal.js     # Cuadro rápido de receta en texto sin PDF + copia simplificada
│   ├── patient-summary-modal.js # Cuadro instantáneo de resumen longitudinal del paciente (sin IA)
│   ├── mmrad-modal.js / mmrad-results-view.js / syslab-modal.js / syslab-data-controller.js / syslab-config-store.js / syslab-results-view.js / syslab-panels-view.js / lab-trends-view.js / exalab-client.js / exalab-modal.js
│   ├── patient-extras.js    # Gestor RAM LRU de previsión, teléfonos, FarmacoEnUso y apertura SAS de adjuntos
│   ├── follow-patient.js    # Controlador de seguimiento automático al paciente activo en Eloísa
│   ├── session-controller.js # Coordinador testeable de conexión, logout, cambio de clínico, offline/online y polling
│   ├── health-status.js     # Diagnóstico estructural + telemetría local de red en RAM (p50/p95 y errores por servicio, 0 PHI) para Ctrl/Cmd+K -> Estado del panel
│   ├── list-view.js / list-row.js / list-warnings.js # Lista maestra, fila (nombre, RUN, chips) y avisos de lista incompleta
│   ├── timeline-view.js / shortcuts.js / detail-header.js / detail-docs-bar.js / detail-view.js
├── styles/                  # CSS por capas 100 % tokenizado dark/light + escala tipográfica --fs-* (tokens, layout, topbar, list, detail, detail-header, timeline, modal, mmrad, syslab, orders, document-generator, ai, export, account, preconsult, snippets)
├── sidepanel.html / .css / .js
├── print.html               # Pestaña de impresión unificada (Chrome y Opera)
├── firestore.rules          # Reglas de la cuenta opcional: cada usuario solo lee y escribe users/<uid>/{sync,drafts}
├── jsconfig.json / jsconfig.strict.json / types/globals.d.ts # Tipado JSDoc verificado con tsc (100 % strictNullChecks + noImplicitAny en lib/, background.js, content.js y núcleo ui/, sin build) y globales compartidos
├── vendor/                  # pdf-lib y PDF.js incluidos tal cual (sin npm en producción)
├── forms/ / icons/          # Formularios PDF de imagenología y consentimiento; iconos y logos
├── scripts/
│   └── check.sh             # Compuerta única canónica (manifiesto, sintaxis, higiene, tsc strictNullChecks + core/transport/bridge noImplicitAny y tests con cobertura sin vendor/)
├── docs/
│   ├── ARCHITECTURE_MAP.md  # Este catálogo, capas, contratos de escritura (Anamnesis/Receta/OA/Cierre) e historial de versiones
│   ├── DECISIONS.md         # ADRs: el porqué de cada decisión estructural
│   ├── EVALUACION.md        # Nota 1–7 vigente, cómo se mide y plan de mejora
│   ├── FIREBASE_SETUP.md    # Guía de la cuenta opcional (Firebase propio)
│   └── SMOKE_CHECKLIST.md   # Checklist de humo manual de 2 minutos en Eloísa real antes de etiquetar una versión
└── tests/                   # Suite unitaria en Node 22 + fake-dom compartido (sin build step ni deps); panel-boot arranca sidepanel.html real en Chrome headless (helpers/panel-stub.js)
```

### Gates de integridad exigidos por CI (`.github/workflows/ci.yml` → `scripts/check.sh`)
1. **Seguridad XSS/CSP:** cero `.innerHTML =`, `.outerHTML =`, `document.write(`, `eval(`, `new Function(` en raíz, `inpage/*.js`, `lib/**` y `ui/*.js`.
2. **Frontera única MV3 y privilegios `sender.tab`:** cero llamadas o referencias a `chrome.*` en `sidepanel.js`, `ui/*.js` o `lib/clinical/*.js` fuera de `ui/bridge.js`, verificación de paridad de IDs `sidepanel.html ↔ sidepanel.js`, y separación de privilegios por origen en `background.js` (`!sender.tab` para acciones privilegiadas; origen `clinicohangaroa.eloisa.cl` para broadcasts desde contenido).
3. **Inmutabilidad de estado:** cero mutaciones directas de `state.*` fuera de `ui/store.js`.
4. **Paridad de inyección, bóveda y CSS dark/light:** tests contractuales que verifican coincidencia exacta entre `manifest.json` y `INPAGE_CSS_FILES` / `INPAGE_SCRIPT_FILES` en `background.js`, cobertura de `optional_host_permissions`, fuente única `VAULT_DB_NAME`, paridad `:root[data-theme="dark"] ↔ @media (prefers-color-scheme: dark)` y cero hex UI sueltos en `styles/*.css`.
   - **Sistema visual (`tests/visual-system.test.mjs`):** escala tipográfica `--fs-*` (ningún texto del Panel Lateral bajo 11 px; `--fs-2xs` de 10 px solo en chips/badges con peso ≥ 600; el papel imprimible queda exento), contraste ≥ 4,5:1 de los datos secundarios (`--slate-600`) y de los pills activos de la barra superior (`--topbar-pill-active-*`) en claro y oscuro, todo nombre de icono usado existe en `ui/icons.js` (y ninguno sobra), cero emojis/glifos usados como iconos en `sidepanel.html`, `sidepanel.js` y `ui/*.js`, y `title` + `aria-label` en todo botón solo-icono.
   - **Cabecera de modales (`tests/modal-header-bar.test.mjs`):** la barra `.order-modal-bar` puede partirse en dos filas, el título nunca se encoge, la píldora junto al título es la pieza flexible (parte de ancho 0, crece hasta su texto y trunca con elipsis) y los grupos de acciones conservan su ancho; además verifica que Orden de laboratorio, Orden de imágenes, MMRAD y SYSLAB construyen la estructura `volver · título + píldora · acciones` a la que apuntan esas reglas.
5. **Tipado estático real con 100 % `strictNullChecks: true` y `noImplicitAny: true` en núcleo, transportes y puente sin build step:** `types/globals.d.ts` + `jsconfig.json` (`checkJs: true`, `strictNullChecks: true`) + `jsconfig.strict.json` (`noImplicitAny: true` en `lib/**/*.js`, `background.js` y `content.js` + puente `inpage/rayen-*` / `inpage/dom.js`) + contratos de dominio `Attention` / `SanitizedSession` / `EmittedDocument` en `lib/clinical/`, **0 errores**, **0 `@ts-ignore`** y suite Node (`tests/*.test.mjs`, incluido benchmark de 400 filas en Chrome *headless*) 100 % verde con cobertura real sin `vendor/` (`./scripts/check.sh --coverage`) (+ checklist manual de 2 minutos en `docs/SMOKE_CHECKLIST.md`).

---

## 2. Ciclo de Vida de Escritura Clínica y Cierre de Atención (Eloísa / Rayen)

Flujo real capturado en consulta ambulatoria completa (apertura de atención iniciada → edición de anamnesis → consulta de fármacos en uso y guardado de recetas externa y crónica → guardado de orden de atención interna → búsqueda de actividad → guardado consolidado de atención → cierre atómico con cambio de estado de cita):

```mermaid
sequenceDiagram
  autonumber
  participant UI as Panel / Cliente Eloísa
  participant API as /API/api/rayen

  Note over UI,API: Fase A — Apertura y lectura de estado vigente (obtener TimeStamp fresco)
  UI->>API: GET FichaClinica/Atencion/EsModificado=true;UsarEstado=true;Estado=1;IdCita=<IdCita>;EsPacientesCitados=true
  API-->>UI: [Atencion] (Id, Estado=1, Anamnesis, TimeStamp_0)

  Note over UI,API: Fase B — Guardado de Anamnesis
  UI->>API: PUT FichaClinica/Anamnesis/<IdAtencion> [Atencion + Anamnesis + TimeStamp_0]
  API-->>UI: [Atencion] (TimeStamp_1)

  Note over UI,API: Fase C — Farmacología y Recetas (Externa / Crónica)
  UI->>API: GET FichaClinica/FarmacoEnUso/IdUsuario=<IdUsuarioAps>
  UI->>API: GET Abastecimiento/ArticuloValidado/<IdNodo>?paramsFiltro=NombreGenerico=<q>;...
  UI->>API: GET Farmacia/StockBodega/<IdArticulo>
  UI->>API: GET Farmacia/Receta/id=<IdReceta>;TraerPrescripciones=true;TraerAnexoReceta=true
  API-->>UI: { Resultado: [Receta + Prescripciones + TimeStamp_R0] }
  UI->>API: PUT Farmacia/Receta/<IdReceta> [Receta + Prescripciones + TimeStamp_R0]
  API-->>UI: [Receta] (TimeStamp_R1)

  Note over UI,API: Fase D — Orden de Atención Interna (OA / Próximo control)
  UI->>API: PUT FichaClinica/OrdenAtencionInterna/<IdOA> [OA + TimeStamp_OA0]
  API-->>UI: [OA] (TimeStamp_OA1)

  Note over UI,API: Fase E — Actividad y guardado consolidado de Atención
  UI->>API: GET General/Actividad/?paramsFiltro=Nombre=<q>;Activo=1;...;IdInstrumento=7
  UI->>API: PUT FichaClinica/Anamnesis/<IdAtencion> [Anamnesis final + TimeStamp_1]
  API-->>UI: [Atencion] (TimeStamp_2)
  UI->>API: PUT FichaClinica/Atencion/<IdAtencion> [Atencion Estado=1 + TimeStamp_2]
  API-->>UI: [Atencion] (TimeStamp_3)

  Note over UI,API: Fase F — Cierre atómico de Atención + Estado de Cita = Completado (5)
  UI->>API: PUT FichaClinica/AtencionCambioEstadoCita { IdEstadoCita: 5, Entidades: [{ ...Atencion, Estado: 2, TimeStamp_3 }] }
  API-->>UI: [Atencion] (Estado=2, TimeStamp_4)
```

---

## 3. Catálogo Maestro de Endpoints de Lectura / Escritura / Cierre

Base común: `https://<host-eloisa>/API/api/rayen/`  
Headers estándar (`std`): `Authorization: Bearer <token>`, `NodeId`, `Producto: 5`, `VersionProducto: 2`, `X-Sec-Ch-Nuf: <fnpId>`, `Content-Type: application/json; charset=utf-8`.

| Dominio | Operación | Método y Ruta | Headers observados | Identificador en URL |
| :--- | :--- | :--- | :---: | :--- |
| **Agenda** | Pacientes citados del día / rango | `GET Citas/ListaPacientesCitados/<IdNodo>/FechaHoraInicio=<d0>;FechaHoraTermino=<d1>;IdsDeRecursos=<fnpId>;EsAnulado=2;EsGrupal=2;TraerLlamadosPaciente=true;TraerTeleconsulta=true` | `std` + `X-Sec-Ch-Ux` *(acepta `std` en lectura)* | `IdNodo` |
| **Agenda** | Detalle de cita | `GET Citas/Cita?paramsFiltro=Id=<IdCita>` | `std` + `X-Sec-Ch-Ux` | `IdCita` |
| **Atención** | Leer atención abierta de la cita | `GET FichaClinica/Atencion/EsModificado=true;UsarEstado=true;Estado=1;IdCita=<IdCita>;EsPacientesCitados=true` | `std` + `X-Sec-Ch-Ux` | `IdCita` |
| **Anamnesis** | Guardar / actualizar anamnesis | `PUT FichaClinica/Anamnesis/<IdAtencion>` | **`std`** | `IdAtencion` (`Id`) |
| **Farmacia** | Fármacos en uso del paciente | `GET FichaClinica/FarmacoEnUso/IdUsuario=<IdUsuarioAps>` | **`std`** | `IdUsuarioAps` |
| **Farmacia** | Buscador de fármacos validados | `GET Abastecimiento/ArticuloValidado/<IdNodo>?paramsFiltro=NombreGenerico=<q>;EsAlimento=2;EsFarmaco=1;EsInsumo=1;UsarBaseEstandar=2;TraerCaracteristicas=true;Activo=1;TraerCodigosArticulos=true;EsFarmaciaPopular=2;TraerProblemasDeSalud=true;TraerRestriccion=1;IdNodo=<IdNodo>` | **`std`** | `IdNodo` |
| **Farmacia** | Stock por bodega de un artículo | `GET Farmacia/StockBodega/<IdArticulo>` | **`std`** | `IdArticulo` |
| **Farmacia** | Leer receta + prescripciones | `GET Farmacia/Receta/id=<IdReceta>;TraerPrescripciones=true;TraerAnexoReceta=true` | **`std`** | `IdReceta` |
| **Farmacia** | Guardar / actualizar receta | `PUT Farmacia/Receta/<IdReceta>` | **`std`** | `IdReceta` (`Id`) |
| **Control (OA)** | Guardar / actualizar orden de atención interna | `PUT FichaClinica/OrdenAtencionInterna/<IdOA>` | **`std`** | `IdOA` (`Id`) |
| **Actividades** | Buscar actividad clínica | `GET General/Actividad/?paramsFiltro=Nombre=<q>;Activo=1;EsModificado=true;EsProcedimiento=false;IdFuncionario=<fnpId>;IdInstrumento=7` | **`std`** | query |
| **Atención** | Guardar atención consolidada (abierta) | `PUT FichaClinica/Atencion/<IdAtencion>` | **`std`** | `IdAtencion` (`Id`) |
| **Cierre** | Cerrar atención y completar cita | `PUT FichaClinica/AtencionCambioEstadoCita` | `std` + `X-Sec-Ch-Ux` | *(sin ID en URL)* |
| **Perfil** | Previsión (FONASA/PRAIS) y teléfonos | `GET inscripcion/usuarioAps/ids=<IdUsuarioAps>;TraerTutor=true` | **`std`** | `IdUsuarioAps` |
| **Adjuntos** | Documentos externos vigentes | `GET General/GestorDocumento/IdUsuario=<IdUsuarioAps>;TraerAsociacionDocumentos=true` | **`std`** | `IdUsuarioAps` |
| **Adjuntos** | Token SAS temporal de descarga/apertura | `GET Autentificacion/TokenGestorDocumento/<IdUsuarioAps>/<IdNodo>` | **`std`** | `IdUsuarioAps`, `IdNodo` |
| **Reloj** | Hora oficial del servidor | `GET servidor/fechaHora` | **`std`** | — |

---

## 4. Esquemas JSON Canónicos de Escritura (Sin PHI)

### 4.1 `PUT FichaClinica/Anamnesis/<IdAtencion>`
Body: arreglo de 1 elemento (`[payload]`). Actualiza `MotivoConsulta` e `HistoriaEnfermedad` y devuelve la `Atencion` completa con un **nuevo `TimeStamp`**.

```json
[
  {
    "Id": 0,
    "IdAtencion": 0,
    "IdCita": 0,
    "IdUsuarioAps": 0,
    "IdFuncionarioPrestador": 0,
    "IdFuncionarioRegistrador": 0,
    "IdInstrumento": 7,
    "IdNodo": 5576,
    "IdInstitucionPrevisional": 0,
    "IdSector": 0,
    "FechaYHoraInicio": "YYYYMMDD HHmmss",
    "FechaYHoraTermino": "YYYYMMDD HHmmss",
    "EdadUsuarioAps": "YYYYMMDD",
    "EdadGestacional": 0,
    "EvaluacionMedicoLegal": 0,
    "LactanciaMaterna": false,
    "Etapa": 0,
    "EsEspontanea": false,
    "EsOdontologica": false,
    "EsNuevo": false,
    "EsModificado": true,
    "TimeStamp": "<token-concurrencia-vigente>",
    "Anamnesis": {
      "MotivoConsulta": "string",
      "HistoriaEnfermedad": "string"
    }
  }
]
```

### 4.2 `PUT Farmacia/Receta/<IdReceta>`
Body: arreglo de 1 elemento (`[receta]`). Soporta tanto receta externa/morbilidad (`IdTipoReceta: 1`, `EsExterna: true`, `Periodicidad: 1`) como receta crónica/interna (`IdTipoReceta: 2`, `EsExterna: false`, `Periodicidad: 30`).

```json
[
  {
    "Id": 0,
    "IdAtencion": 0,
    "IdCita": 0,
    "IdNodo": 5576,
    "IdUsuarioAps": 0,
    "IdInstitucionPrevisional": 0,
    "IdFuncionarioPrestador": 0,
    "IdFuncionarRegistrador": 0,
    "IdTipoReceta": 2,
    "EsExterna": false,
    "Periodicidad": 30,
    "Estado": 1,
    "FechaGeneracion": "YYYYMMDD HHmmss",
    "TerminoVigencia": "YYYYMMDD HHmmss",
    "FechaProximoDespacho": "YYYYMMDD HHmmss",
    "FechaCita": "YYYYMMDD HHmmss",
    "NombreUsuarioAps": "string",
    "RutUsuarioAps": "string",
    "EdadUsuario": "string",
    "NombreFuncionarioPrestador": "string",
    "RutFuncionarioPrestador": "string",
    "RutResponsable": "",
    "NumeroIdentificacion": "",
    "EtapaReceta": "",
    "FolioRecetaCheque": "",
    "EsNuevo": false,
    "EsModificado": true,
    "EsBorrado": false,
    "TimeStamp": "<token-concurrencia-receta>",
    "Prescripciones": [
      {
        "Id": 0,
        "IdArticulo": 0,
        "IdArticuloGenerico": 0,
        "IdUnidadAdministracion": 1,
        "IdDiagnostico": 0,
        "Articulo": { "...": "objeto devuelto por Abastecimiento/ArticuloValidado" },
        "DescripcionArticulo": "string",
        "Descripcion": "string",
        "Observacion": "string",
        "DosisUnitaria": 1,
        "Intervalo": 24,
        "TipoUnidadIntervalo": 3,
        "Duracion": 12,
        "TipoUnidadDuracion": 6,
        "CantidadPorPrescripcion": 30,
        "ADespacharPorPeriodicidad": 30,
        "TotalRecetado": 360,
        "TotalADespachar": 360,
        "SaldoPendiente": 360,
        "FechaProximoDespacho": "YYYYMMDD HHmmss",
        "EsNuevo": false,
        "EsModificado": true,
        "EsBorrado": false,
        "TimeStamp": "<token-concurrencia-prescripcion>"
      }
    ]
  }
]
```

> **Códigos observados:** `IdTipoReceta: 1` (Externa/Morbilidad) · `2` (Crónica); `TipoUnidadIntervalo: 3` (horas); `TipoUnidadDuracion: 6` (meses); `Estado: 1` (activa/pendiente de despacho).

### 4.3 `PUT FichaClinica/OrdenAtencionInterna/<IdOA>`
Body: arreglo de 1 elemento (`[oa]`). Registra o actualiza la orden de control interno (próximo control).

```json
[
  {
    "Id": 0,
    "IdAtencion": 0,
    "IdUsuarioAps": 0,
    "IdInstrumento": 7,
    "IdFuncionarioRegistrador": 0,
    "FechaEmision": "YYYYMMDD HHmmss",
    "CuantosDiasMas": 3,
    "IdIntervalo": 2,
    "FechaSugerida": "YYYYMMDD HHmmss",
    "PrioridadAlta": false,
    "Motivo": "string",
    "Estado": 1,
    "EsBorrado": false,
    "EsNuevo": false,
    "EsModificado": true,
    "TimeStamp": "<token-concurrencia-oa>"
  }
]
```

> **Nota sobre `IdIntervalo`:** `CuantosDiasMas` + `IdIntervalo` expresan la unidad del intervalo (ej. `IdIntervalo: 2` = meses, con `FechaSugerida` precalculada respecto a `FechaEmision`).

### 4.4 `PUT FichaClinica/Atencion/<IdAtencion>` (Guardado consolidado pre-cierre)
Body: arreglo de 1 elemento (`[atencion]`) con `Estado: 1`, `Anamnesis`, `MotivoConsulta`, `HistoriaEnfermedad` y el último `TimeStamp` devuelto por `PUT Anamnesis`. Devuelve el nuevo `TimeStamp` requerido para el cierre.

### 4.5 `PUT FichaClinica/AtencionCambioEstadoCita` (Cierre atómico de atención)
Body: objeto único (no arreglo) que realiza en una sola transacción el cierre de la atención (`Estado: 2` = Completa) y la transición de la cita (`IdEstadoCita: 5` = Completado):

```json
{
  "IdEstadoCita": 5,
  "Entidades": [
    {
      "Id": 0,
      "IdAtencion": 0,
      "IdCita": 0,
      "IdUsuarioAps": 0,
      "IdFuncionarioPrestador": 0,
      "IdInstrumento": 7,
      "IdNodo": 5576,
      "Estado": 2,
      "IdEstadoCita": 0,
      "FechaYHoraInicio": "YYYYMMDD HHmmss",
      "FechaYHoraTermino": "YYYYMMDD HHmmss",
      "Anamnesis": {
        "IdAtencion": 0,
        "MotivoConsulta": "string",
        "HistoriaEnfermedad": "string",
        "EdadGestacional": 0,
        "Etapa": 0,
        "LactanciaMaterna": false,
        "EsBorrado": false
      },
      "EsBorrado": false,
      "TimeStamp": "<ultimo-TimeStamp-de-PUT-Atencion>"
    }
  ]
}
```

---

## 5. Invariantes de Seguridad Clínica para Futuras Fases de Escritura

Antes de implementar cualquier función que escriba datos en Eloísa desde el Panel Lateral, la arquitectura deberá respetar **5 invariantes no negociables**:

1. **Lectura fresca previa y cadena estricta de `TimeStamp` (concurrencia optimista):**
   - Toda operación `PUT` debe leer el registro vigente y propagar el `TimeStamp` devuelto por cada respuesta hacia el siguiente `PUT` (`Anamnesis` → `Atencion` → `AtencionCambioEstadoCita`). Si Eloísa devuelve conflicto de concurrencia, abortar sin sobrescribir y mostrar alerta clara.
2. **Solo sobre atenciones abiertas (`Estado === 1`) del propio profesional (`IdFuncionarioPrestador === session.fnpId`):**
   - Bloquear cualquier escritura sobre atenciones cerradas (`Estado === 2`) o de terceros.
3. **Bloqueo *single-flight* / idempotencia en UI y `content.js`:**
   - Un doble clic en *Guardar* o *Cerrar atención* jamás debe emitir recetas u órdenes duplicadas.
4. **Doble confirmación explícita antes de cerrar atención (`AtencionCambioEstadoCita`):**
   - Mostrar un resumen verificable previo al cierre (Motivo, Anamnesis, Recetas modificadas, Próximo control OA) con botón explícito de confirmación.
   - Respetar estrictamente la política de headers de Eloísa: los endpoints de contenido (`PUT Anamnesis`, `PUT Receta`, `PUT OrdenAtencionInterna`, `PUT Atencion`) operan con headers estándar (`std`); para `PUT AtencionCambioEstadoCita` (que en Eloísa incluye `X-Sec-Ch-Ux`), validar aceptación oficial con headers estándar o derivar el paso final de cierre al botón nativo de Eloísa sin intentar falsificar controles del cliente.
5. **Reconciliación inmediata en caché RAM y UI:**
   - Tras cualquier guardado o cierre exitoso, invalidar `detailCache` / `fullAttCache` para ese `IdAtencion`, refrescar la fila en `store` (`Iniciado` → `Completado`, actualizar chips `Rx` y `OA`) y sincronizar `session-cache`.

---

## 6. Historial de versiones

Una línea por versión; el detalle de cada cambio vive en su PR y en `git log`. La versión vigente es la de `manifest.json`.

| Versión | Qué cambió |
| :--- | :--- |
| `v4.0` | Búsqueda global por RUN y editor de anamnesis con guardado directo (`TimeStamp` verificado). |
| `v4.1` | Copiar receta previa dentro del formulario oficial de Eloísa. |
| `v4.2` | Aceleradores en la página: Dx previos, presets OA, macros, fármacos activos, semáforo pre-cierre, Pacientes citados. |
| `v4.2.1` | Inyección unificada `manifest.json ↔ background.js` y un único `MutationObserver`. |
| `v4.4.0` | Bóveda local cifrada AES-GCM para atenciones cerradas y preferencias sincronizadas sin PHI. |
| `v4.4.1–v4.5.1` | Receta en texto `Rx ▾`, Resumen clínico sin IA e impresión unificada (`print.html`). |
| `v4.6.0–v4.7.0` | Impresión 1 clic, modo privacidad, previsión FONASA/PRAIS, teléfono y adjuntos externos. |
| `v4.8.0` | Seguir al paciente activo, `FarmacoEnUso` en el Resumen y aviso de atenciones abiertas. |
| `v4.9.0–v4.9.2` | Estabilidad: auto-desmontaje MV3, reintento único seguro, accesibilidad de modales, reconexión. |
| `v5.0.0` | Tema oscuro/automático, densidad y MMRAD (imágenes e informes). |
| `v5.1.0–v5.5.1` | SYSLAB, Exalab, hoja viva de documentos, Asistente IA con bóveda cifrada y menús `▾` unificados. |
| `v6.0.0` | `AGENTS.md`, partición de 6 monolitos y `strictNullChecks`. |
| `v6.2.0–v6.2.1` | Privilegios `sender.tab`, `scripts/check.sh` ≡ CI, ADRs; avisos de lista parcial o sin revalidar. |
| `v6.3.0–v6.3.1` | Escala tipográfica, contraste e iconos SVG; cabeceras de modales a 400 px. |
| `v6.4.0` | PDF unido (SYSLAB, órdenes) y fuentes opcionales para el Asistente IA. |
| `v6.5.0–v6.6.0` | Fila de la lista, barra superior con menú «Más opciones» y cabecera del visor. |
| `v6.7.0` | Cuenta y sincronización opcional (Firebase propio, solo configuración, cifrada en el equipo). |
| `v6.8.0` | Agenda futura sobre la lista (scroll hacia arriba, tramos de 14 días). |
| `v6.9.0` | Moldes de preconsulta cifrados por cita. |
| `v6.10.0` | Exalab en la ficha completa en un PDF. |
| `v6.10.1` | Cita y atención guardada días después en una sola fila. |
| `v6.11.0` | Acceso con Google en la cuenta opcional. |
| `v6.11.1` | La anamnesis guardada se ve al instante con la agenda futura en pantalla; `store.js` delega reglas puras. |
| `v6.11.2` | El nombre del paciente leído de «Historia clínica de …» ya no arrastra el RUN; un solo transporte Rayen y una sola regla de sesión perdida. |
| `v6.11.3` | Copiar recetas/diagnósticos sin RUN en pantalla: el paciente se resuelve por nombre a palabra completa y, si el nombre calza con dos personas, se pide el RUN en vez de adivinar. |
| `v6.11.4` | Una fila recordada de la tabla de la página o un estado previo a la atención (Agendado, En espera) ya no cambian el estado de una atención; dos citas del mismo paciente el mismo día conservan su fila; la etiqueta se actualiza con el candado. **Pendiente, no zanjado:** qué prevalece cuando atención y cita se contradicen (abierta + Completada, cerrada + Iniciada); se decide con casos reales. |
| `v6.11.5` | Sesión perdida unificada: sin pestaña de Eloísa, sesión cerrada o vencida llevan a la pantalla de conexión desde cualquier lectura (detalle, historial, hidratación, datos del paciente, adjuntos, PDF, impresión, precontrol), no solo desde la lista. Un solo nombre para el aviso: `onSessionLost`. |
| `v6.12.0` | Aislamiento estricto por clínico (`nodeId:fnpId`) en cuenta Firebase y moldes en boxes compartidos, cierre de los 3 últimos lectores `onSessionLost` (12/12), contraste WCAG AAA en pills activos de topbar oscuro (`7,73:1`), opt-in explícito para subir moldes cifrados a Firebase (apagado por defecto), banner de Preconsulta oculto sin Firebase, elipsis limpia en chips, cobertura sin `vendor/` en `check.sh` y `noImplicitAny: true` en el 100 % de `lib/clinical/`. |
| `v6.13.0` | Cobertura >76 % de ramas en los 4 módulos clínicos/red críticos (`lib/syslab.js` 81,9 %, `ui/data-loader.js` 85,9 %, `ui/anamnesis-editor-modal.js` 79,0 %, `inpage/rayen-action-handlers.js` 76,9 %, global 90,50 % líneas / 71,13 % ramas); contratos de dominio reales (`Attention`, `SanitizedSession`, `EmittedDocument`) en `lib/clinical/` y `noImplicitAny: true` ampliado a 100 % de `lib/`, `background.js` y `content.js` (`jsconfig.strict.json`, 0 errores, 0 `@ts-ignore`); separación limpia de `lib/mmrad-parser.js`, `ui/mmrad-results-view.js` y `ui/syslab-config-store.js`; y benchmark real de 400 filas en Chrome *headless* (`tests/panel-boot.test.mjs`, todas las interacciones < 8 ms). |
| `v6.13.1` | Correcciones clínicas de QA en vivo: tema claro neutro (sin rojo/rosa) en sección `Archivos adjuntos`, botones `Ver`/`Abrir` y chips `Adj` (contraste AA/AAA en claro y oscuro); hidratación y promoción automática de citas `Iniciado` con datos ya guardados en Eloísa (conservando el candado abierto y mostrando `Anamnesis`, `Diagnósticos`, `Rx`, `OA` e `IC`, con respaldo `FichaClinica/Atencion` + `HistorialAtencionDetalle`); y saneamiento de marcadores vacíos de apellido (`No Refiere`, `No Registra`, `Sin Apellido`, `S/A`) en `splitPatientName`/`formatShortPatientName` para preservar siempre el apellido paterno real. |
| `v6.14.0` | 9 mejoras integrales (PRs #121–#124): auto-invalidación de `session-cache` por versión de extensión; telemetría local en RAM (0 PHI) de latencias `p50`/`p95` y errores HTTP por servicio en *Estado del panel*; `noImplicitAny: true` ampliado al núcleo `ui/` (`store`, `data-loader`, `hydrator`, `session-cache`, `health-status`, 0 errores); cabecera pegajosa ultracompacta de seguridad del paciente (identidad, RUN y alergias al hacer scroll); jerarquía visual de 3 niveles en la Cronología longitudinal (urgencias destacadas, médicas expandidas y administrativas/no médicas colapsables en 1 línea); navegación completa por teclado (`Home`/`End`/`Enter`/`h`/`l`/`m`/`e`); curvas longitudinales automáticas de laboratorio + **VFG CKD-EPI 2021 sin raza** con sparklines SVG puros en 1 clic en SYSLAB; plantillas rápidas (`/` snippets sin PHI sincronizables) en editor de anamnesis y generador de documentos; y modularización limpia de `inpage/recipe-copier.js`, `ui/syslab-modal.js`, `ui/syslab-results-view.js` y `ui/ai-assistant-modal.js` (todos bajo 800 líneas). |
