# Mapa de Arquitectura y Contratos Clínicos — Eloísa (`v6.11.1`)

Este documento consolida la arquitectura vigente de **`eloisa-atenciones-previas`** (Panel Lateral + capa `inpage/` dentro de Eloísa) y mantiene documentados los contratos reales de **lectura, guardado de formularios clínicos (Anamnesis, Recetas, Orden de Atención Interna, Atención) y cierre de atención** en la API de Eloísa / Rayen (`/API/api/rayen/...`). Para las reglas operativas diarias de contribución e IA, consulta [AGENTS.md](../AGENTS.md).

> **Privacidad:** todos los esquemas y ejemplos de este documento son 100 % estructurales y libres de datos identificatorios de pacientes o profesionales (cero PHI, cero tokens).

---

## 1. Mapa actual de capas (`v6.11.1`)

```mermaid
flowchart TB
  subgraph ELOISA["Pestaña Eloísa (Same-Origin · Classic IIFE)"]
    DOMBASE["inpage/dom.js\nHelpers React-safe · 1 único MutationObserver\nSelectores canónicos Eloísa · Toast compartido"]
    CS["content.js + inpage/rayen-dom-reader.js + inpage/rayen-action-handlers.js\nPuente autenticado (token confinado) · lectura DOM · 15 handlers RPC Rayen"]
    INP["Módulos in-page (1 archivo por flujo)\ninpage/recipe-copier.js · clinical-accelerators.js\ninpage/encounter-ux.js · agenda-ux.js\n+ eloisa-compat.css · eloisa-inpage.css"]
    DOMBASE --> CS
    DOMBASE --> INP
    CS <--> INP
  end

  subgraph SW["Service Worker MV3 (Classic · importScripts)"]
    BG["background.js\nLista única INPAGE_CSS/SCRIPT_FILES\nSelección de pestaña, auto-inyección, relay sin PHI, gateways IA / MMRAD / SYSLAB (+ keepalive MV3)"]
    AIP["lib/ai/providers.js + lib/mmrad.js + lib/syslab.js (transporte) + lib/firebase.js (cuenta) + lib/lru.js + lib/rayen-contracts.js\nAnthropic Claude (5.5/5.2) · OpenAI · DeepSeek · MMRAD RIS · Puente SYSLAB · Firebase REST (cuenta opcional)"]
    BG --> AIP
  end

  subgraph PANEL["Side Panel (ES Modules nativos, sin build step)"]
    BR["ui/bridge.js\nFrontera única chrome.* (runtime, storage local/sync/session, tabs, permissions)"]
    ST["ui/store.js\nEstado reactivo + slices sucios (privacyMode, theme, density, followActivePatient, openOnlyFilter)"]
    DL["ui/data-loader.js + session-cache.js + encrypted-vault.js + ai-key-vault.js + hydrator.js + patient-extras.js\nSWR RAM (<50 ms) + Bóveda local AES-GCM (72h) + Bóveda nube IA PBKDF2/AES-GCM + extras RAM LRU"]
    DOM["lib/clinical/* (fachada lib/clinical/index.js)\nformatters · prescriptions · normalizer (+ record-updates) · scheduled · documents · queries · patient-summary\npatient-profile · orders-{common,lab,imaging} · document-generator · deidentify · ai-context\nai-providers · mmrad · syslab (+ syslab-clinical, syslab-format) · write-contracts · types · contracts"]
    UI["Vistas, Menús y Registro de Modales XSS-safe (ui/modal-registry.js)\nlist-view · detail-header · detail-view · timeline-view · doc-menus · binary · filter-bar · header-bar · search-bar · follow-patient\nsession-controller · health-status · command-palette · shortcuts · pdf-viewer · print-document · print-host\norder-patient-card · lab/imaging-order-modal · document-generator (+ sheet-view, signing-assets)\nrx-text-modal · patient-summary-modal · mmrad-modal · syslab-modal (+ results-view) · exalab-{client,modal}\nai-assistant-modal (+ ai-config-store, ai-config-panel, ai-source-picker, safe-markdown) · anamnesis-editor-modal\npdf-bundle · export-actions · section-print · syslab-pdf-menu · record-export-modal · clinical-sources · referral-report\naccount (+ account-session, account-crypto, account-sync, account-sync-items, account-modal)"]
    BR <--> ST
    DL <--> ST
    DOM --> ST
    ST --> UI
  end

  CS <--> BG
  BG <--> BR
```

### Inventario Completo de Módulos Productivos (`v6.11.1`)
- **Raíz y automatización:** `manifest.json`, `background.js`, `content.js`, `sidepanel.html`, `sidepanel.css`, `sidepanel.js`, `print.html`, `jsconfig.json`, `AGENTS.md`, `scripts/check.sh`, `docs/DECISIONS.md`, `docs/ARCHITECTURE_MAP.md`, `docs/FIREBASE_SETUP.md`, `firestore.rules`, `docs/SMOKE_CHECKLIST.md`.
- **In-page (`inpage/`):** `dom.js`, `rayen-dom-reader.js`, `rayen-action-handlers.js`, `recipe-copier.js`, `clinical-accelerators.js`, `encounter-ux.js`, `agenda-ux.js`, `eloisa-compat.css`, `eloisa-inpage.css`.
- **Librerías compartidas (`lib/`):** `lru.js`, `rayen-contracts.js`, `rayen-catalogs.js`, `mmrad.js`, `syslab.js`, `firebase.js`, `ai/providers.js`.
- **Dominio clínico ESM (`lib/clinical/`):** `index.js`, `contracts.js`, `formatters.js`, `prescriptions.js`, `normalizer.js`, `scheduled.js`, `documents.js`, `queries.js`, `patient-summary.js`, `patient-profile.js`, `orders-common.js`, `orders-lab.js`, `orders-imaging.js`, `orders.js`, `document-generator.js`, `deidentify.js`, `ai-context.js`, `ai-sources.js`, `ai-providers.js`, `pdf-text.js`, `pdf-merge.js`, `record-export.js`, `referral-report.js`, `mmrad.js`, `syslab.js`, `firebase.js`, `syslab-clinical.js`, `syslab-format.js`, `write-contracts.js`, `preconsult.js`, `record-updates.js`, `types.js`.
- **Interfaz y controladores (`ui/`):** `bridge.js`, `dom.js`, `icons.js`, `binary.js`, `store.js`, `modal-registry.js`, `session-cache.js`, `encrypted-vault.js`, `ai-key-vault.js`, `ai-config-store.js`, `ai-config-panel.js`, `data-loader.js`, `hydrator.js`, `patient-extras.js`, `follow-patient.js`, `session-controller.js`, `health-status.js`, `shortcuts.js`, `filter-bar.js`, `header-bar.js`, `search-bar.js`, `preferences.js`, `list-view.js`, `list-row.js`, `list-warnings.js`, `upcoming-agenda.js`, `topbar-menu.js`, `detail-header.js`, `detail-docs-bar.js`, `detail-view.js`, `timeline-view.js`, `doc-menus.js`, `command-palette.js`, `pdf-viewer.js`, `print-document.js`, `print-host.js`, `order-patient-card.js`, `lab-order-modal.js`, `imaging-order-modal.js`, `document-generator.js`, `document-sheet-view.js`, `document-signing-assets.js`, `rx-text-modal.js`, `patient-summary-modal.js`, `mmrad-modal.js`, `syslab-modal.js`, `syslab-results-view.js`, `exalab-client.js`, `exalab-modal.js`, `ai-assistant-modal.js`, `anamnesis-editor-modal.js`, `pdf-bundle.js`, `export-actions.js`, `section-print.js`, `syslab-pdf-menu.js`, `record-export-modal.js`, `patient-history-fetch.js`, `clinical-sources.js`, `referral-report.js`, `ai-source-picker.js`, `safe-markdown.js`, `account.js`, `account-session.js`, `account-crypto.js`, `account-sync.js`, `account-sync-items.js`, `account-modal.js`, `preconsult-drafts.js`, `preconsult-generator.js`, `preconsult-modal.js`, `preconsult-card.js`.
- **Estilos (`styles/`) y tipos (`types/`):** `tokens.css`, `topbar.css`, `layout.css`, `list.css`, `detail.css`, `detail-header.css`, `timeline.css`, `modal.css`, `mmrad.css`, `syslab.css`, `orders.css`, `document-generator.css`, `ai.css`, `export.css`, `account.css`, `preconsult.css`, `types/globals.d.ts`.

### Gates de integridad exigidos por CI (`.github/workflows/ci.yml` → `scripts/check.sh`)
1. **Seguridad XSS/CSP:** cero `.innerHTML =`, `.outerHTML =`, `document.write(`, `eval(`, `new Function(` en raíz, `inpage/*.js`, `lib/**` y `ui/*.js`.
2. **Frontera única MV3 y privilegios `sender.tab`:** cero llamadas o referencias a `chrome.*` en `sidepanel.js`, `ui/*.js` o `lib/clinical/*.js` fuera de `ui/bridge.js`, verificación de paridad de IDs `sidepanel.html ↔ sidepanel.js`, y separación de privilegios por origen en `background.js` (`!sender.tab` para acciones privilegiadas; origen `clinicohangaroa.eloisa.cl` para broadcasts desde contenido).
3. **Inmutabilidad de estado:** cero mutaciones directas de `state.*` fuera de `ui/store.js`.
4. **Paridad de inyección, bóveda y CSS dark/light:** tests contractuales que verifican coincidencia exacta entre `manifest.json` y `INPAGE_CSS_FILES` / `INPAGE_SCRIPT_FILES` en `background.js`, cobertura de `optional_host_permissions`, fuente única `VAULT_DB_NAME`, paridad `:root[data-theme="dark"] ↔ @media (prefers-color-scheme: dark)` y cero hex UI sueltos en `styles/*.css`.
   - **Sistema visual (`tests/visual-system.test.mjs`):** escala tipográfica `--fs-*` (ningún texto del Panel Lateral bajo 11 px; `--fs-2xs` de 10 px solo en chips/badges con peso ≥ 600; el papel imprimible queda exento), contraste ≥ 4,5:1 de los datos secundarios (`--slate-600`) en claro y oscuro, todo nombre de icono usado existe en `ui/icons.js` (y ninguno sobra), cero emojis/glifos usados como iconos en `sidepanel.html`, `sidepanel.js` y `ui/*.js`, y `title` + `aria-label` en todo botón solo-icono.
   - **Cabecera de modales (`tests/modal-header-bar.test.mjs`):** la barra `.order-modal-bar` puede partirse en dos filas, el título nunca se encoge, la píldora junto al título es la pieza flexible (parte de ancho 0, crece hasta su texto y trunca con elipsis) y los grupos de acciones conservan su ancho; además verifica que Orden de laboratorio, Orden de imágenes, MMRAD y SYSLAB construyen la estructura `volver · título + píldora · acciones` a la que apuntan esas reglas.
5. **Tipado estático real con 100 % `strictNullChecks: true` sin build step:** `types/globals.d.ts` + único `jsconfig.json` (`checkJs: true`, `strictNullChecks: true`, **0 errores**, **0 `@ts-ignore`**) y suite Node (`tests/*.test.mjs`) 100 % verde (+ checklist manual de 2 minutos en `docs/SMOKE_CHECKLIST.md`).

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

## 5. Invariantes de Seguridad Clínica para Futuras Fases de Escritura (`v4.x`)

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

## 6. Estado de Hitos y Hoja de Ruta (`v4.x`, iterativa y sin sobreingeniería)

| Fase | Estado | Alcance clínico | Módulos |
| :---: | :---: | :--- | :--- |
| **`v4.0`** | **Entregado** | Búsqueda dirigida global por RUN en todo Eloísa + **Editor y guardado directo de Anamnesis** (`PUT FichaClinica/Anamnesis/<Id>`) con puente 1-clic desde Asistente IA y verificación de `TimeStamp`. | `lib/clinical/write-contracts.js`, `ui/anamnesis-editor-modal.js`, `ui/data-loader.js`, `content.js`. |
| **`v4.1`** | **Entregado** | **Renovación rápida de recetas in-page** directamente dentro del formulario oficial de Eloísa (`📋 Copiar receta previa`), respetando Vademécum, restricciones GES y validaciones nativas. | `inpage/recipe-copier.js`, `lib/rayen-contracts.js`, `content.js`. |
| **`v4.2`** | **Entregado** | **Suite in-page Tier 1–3 en Eloísa:** copiar diagnósticos previos, presets OA, actividades favoritas, snippets/`/macros` + `💊 Fármacos activos`, `Ctrl/Cmd+S` y `Ctrl/Cmd+K`, semáforo pre-cierre no bloqueante y ergonomía de *Pacientes citados* + `📋 Copiar RUN`. | `inpage/clinical-accelerators.js`, `inpage/encounter-ux.js`, `inpage/agenda-ux.js`, `inpage/eloisa-inpage.css`. |
| **`v4.2.1`** | **Entregado** | **Consolidación estructural:** inyección unificada (`background.js ↔ manifest.json`), **1 único `MutationObserver`** compartido (`inpage/dom.js`), selectores canónicos sin duplicación y carpeta simétrica `inpage/`. | `inpage/dom.js`, `background.js`, `manifest.json`, `.github/workflows/ci.yml`. |
| **`v4.4.0`** | **Entregado** | **Bóveda local cifrada `AES-GCM 256`** para atenciones cerradas inmutables (`TTL 72h`, purga en logout) + sincronización de preferencias personales sin PHI (`chrome.storage.sync`). | `ui/encrypted-vault.js`, `ui/bridge.js`, `lib/rayen-contracts.js`. |
| **`v4.4.1–v4.5.1`** | **Entregado** | **Receta rápida en texto `Rx ▾`** sin PDF, **Resumen clínico longitudinal instantáneo sin IA** e **impresión unificada en Chrome y Opera** vía pestaña completa (`print.html`). | `ui/rx-text-modal.js`, `lib/clinical/patient-summary.js`, `ui/patient-summary-modal.js`, `ui/print-host.js`. |
| **`v4.6.0–v4.7.0`** | **Entregado** | **Impresión 1-clic + `👁` vista previa** en órdenes, `Rx ▾` en Cronología, **Modo privacidad** (`Alt+P`), autocompletado de **Previsión FONASA/PRAIS** (dejando `N° Ficha` vacío), teléfono 1-clic y **Adjuntos externos (`GestorDocumento`)**. | `ui/lab-order-modal.js`, `ui/imaging-order-modal.js`, `lib/clinical/patient-profile.js`, `ui/timeline-view.js`. |
| **`v4.8.0`** | **Entregado** | **🔗 Seguir automáticamente al paciente activo en Eloísa**, **`FarmacoEnUso`** longitudinal en Resumen clínico, **🔓 micro-aviso de atenciones abiertas** y **higiene modular del Panel Lateral** (`ui/patient-extras.js`, registro único de modales, poda de código/CSS muerto). | `ui/follow-patient.js`, `ui/patient-extras.js`, `ui/command-palette.js`, `ui/filter-bar.js`, `sidepanel.js`. |
| **`v4.9.0`** | **Entregado** | **Cimientos de estabilidad, eficiencia y accesibilidad:** auto-desmontaje zombi MV3 en `inpage/dom.js`, separación de `scheduled.js` y `detail-header.js`, reintento único seguro en lecturas ante microcortes, memoización en `store.js`/`filter-bar.js`, restauración de foco en los 7 modales + `prefers-reduced-motion`, y comando `🩺 Estado del panel (sin PHI)`. | `inpage/dom.js`, `lib/clinical/scheduled.js`, `ui/detail-header.js`, `ui/health-status.js`, `content.js`, `ui/store.js`, `ui/dom.js`. |
| **`v4.9.1–v4.9.2`** | **Entregado** | **Cierre fino y deuda técnica cero:** reintento único en `ReportePDF` y `fetchSilentRayenGet` unificado sobre `rayenFetch`, reconexión `offline`/`online`, accesibilidad 8/8 modales (`pdf-viewer.js`) + `:focus-visible`, fuente única `VAULT_DB_NAME` y `stripDxStatusTags`, tipado real `EloisaContractsApi`/`EloisaAiProvidersApi` en `tsc`, extracción y tests de `ui/session-controller.js`, descomposición interna de renderizadores largos y `docs/SMOKE_CHECKLIST.md`. | `ui/session-controller.js`, `types/globals.d.ts`, `lib/rayen-contracts.js`, `background.js`, `content.js`, `ui/pdf-viewer.js`, `docs/SMOKE_CHECKLIST.md`. |
| **`v5.0.0`** | **Entregado** | **Estética clínica serena + Imágenes e Informes MMRAD:** tema oscuro/automático y densidad cómoda sincronizados sin PHI, `tabular-nums`, filetes semánticos y *skeleton* de carga; e integración opcional con **MMRAD (`ris.mmrad.cl`) + Visualizador Universitas** usando sesión propia de Chrome (cero contraseñas almacenadas, informes estructurados copiables, PDF oficial y búsqueda tolerante a DV). | `styles/tokens.css`, `lib/mmrad.js`, `lib/clinical/mmrad.js`, `ui/mmrad-modal.js`, `background.js`, `ui/bridge.js`, `manifest.json`. |
| **`v5.1.0–v5.5.1`** | **Entregado** | **SYSLAB, Exalab SSMO, Hoja viva de documentos A4/Carta, Claude 5.5/5.2 + Bóveda cifrada en nube y menús `▾` unificados:** resultados de laboratorio SYSLAB con párrafo ultra-resumido, resultados Exalab SSMO con verificación de RUT en PDF, generador de documentos editables en hoja A4/Carta, prompts guardados por tarea IA, bóveda `Sync + PIN` (PBKDF2/AES-GCM), pestañas de modalidad MMRAD, adjuntos clínicos clasificados y menús `▾` en todas las etiquetas (`Rx`, `OA`, `IC`, `Ex`, `Adj`). | `lib/syslab.js`, `ui/exalab-*.js`, `ui/document-generator.js`, `ui/ai-key-vault.js`, `ui/doc-menus.js`, `lib/clinical/patient-profile.js`. |
| **`v6.0.0`** | **Entregado** | **Consolidación arquitectónica y excelencia de ingeniería (cero build step):** constitución `AGENTS.md`, partición de los 6 monolitos (IA, SYSLAB, `content.js`, generador de documentos y `modal.css`), `strictNullChecks: true` en núcleo clínico/store (`jsconfig.strict.json` en CI), permiso ngrok flexible (`https://*.ngrok-free.dev/*`), tokens dark/light unificados en `list.css`/`ai.css`/`document-generator.css`, registro central `ui/modal-registry.js` y tests de `exalab-modal` + wiring `sidepanel.js`. | `AGENTS.md`, `jsconfig.strict.json`, `ui/modal-registry.js`, `ui/binary.js`, `ui/ai-config-*.js`, `lib/clinical/syslab-{clinical,format}.js`, `ui/syslab-results-view.js`, `inpage/rayen-*.js`, `ui/document-sheet-view.js`, `styles/{tokens,mmrad,syslab}.css`. |
| **`v6.2.0`** | **Entregado** | **Blindaje MV3, 100 % `strictNullChecks`, 100 % tokens dark/light y cobertura cerrada:** separación de privilegios `sender.tab` en `background.js`, script único canónico `scripts/check.sh` (local ≡ CI), ADRs (`docs/DECISIONS.md`), cierre de los 5 puntos ciegos de cobertura (`exalab-client`, `shortcuts`, `document-signing-assets`, `modal-registry`, `bridge`), tokenización CSS al 100 % + división `styles/timeline.css` + test anti-hex/paridad dark, adelgazamiento del Service Worker (`lib/rayen-catalogs.js` + formateo MMRAD en `lib/clinical/mmrad.js`) y **`strictNullChecks: true` unificado en el 100 % del repositorio** (0 errores, 0 `@ts-ignore`). | `background.js`, `scripts/check.sh`, `docs/DECISIONS.md`, `styles/timeline.css`, `lib/rayen-catalogs.js`, `lib/clinical/mmrad.js`, `jsconfig.json`, `tests/shortcuts-and-registry.test.mjs`. |
| **`v6.2.1`** | **Entregado** | **Cierre de riesgos silenciosos de la auditoría:** el historial cargado por tramos avisa cuando falta parte del rango (`partial`) y no se guarda en la caché de sesión; aviso persistente cuando la caché no pudo revalidarse; `SAVE_ANAMNESIS`, el permiso de IA y los mensajes sin remitente fallan cerrado; la apertura de la bóveda IndexedDB tiene tiempo máximo y ya no retiene la primera carga; el Modo privacidad cubre los nodos de identidad restantes con la clase `pii`; la compuerta XSS detecta `insertAdjacentHTML`, `createContextualFragment` e `innerHTML +=`. | `content.js`, `inpage/rayen-action-handlers.js`, `background.js`, `ui/list-warnings.js`, `ui/store.js`, `ui/data-loader.js`, `ui/encrypted-vault.js`, `styles/layout.css`, `scripts/check.sh`, `tests/data-completeness.test.mjs`, `tests/privacy-mode.test.mjs`. |
| **`v6.3.0`** | **Entregado** | **Fase 1 visual — legibilidad e iconos (sin cambios de layout ni flujos):** escala tipográfica `--fs-2xs/xs/sm/md/lg` en `styles/tokens.css` (datos clínicos ≥ 11 px; chips/badges ≥ 10 px con peso ≥ 600), datos secundarios de lista, etiquetas de fecha del Resumen y separadores de año de la Cronología en `--slate-600` (≥ 4,5:1 en claro y oscuro), y reemplazo de emojis/glifos de texto por iconos SVG de trazo con `currentColor` (`ui/icons.js`: `svgIcon`, `iconLabel`, ranuras `data-icon` hidratadas al arrancar; `el({ icon, iconText })` en `ui/dom.js`). | `styles/tokens.css`, `styles/*.css`, `ui/icons.js`, `ui/dom.js`, `sidepanel.html`, `tests/visual-system.test.mjs`. |
| **`v6.3.1`** | **Entregado** | **Cabeceras de modales sin solapes en panel angosto (400 px):** en Orden de laboratorio, Orden de imágenes, Imágenes MMRAD y Laboratorio SYSLAB el título ya no se encoge, la píldora de paciente trunca con elipsis y, si título y acciones no caben en una fila, las acciones bajan a una segunda fila alineadas a la derecha. Donde ya cabía todo, la cabecera queda idéntica. | `styles/orders.css`, `styles/mmrad.css`, `styles/document-generator.css`, `tests/modal-header-bar.test.mjs`, `tests/helpers/css-rules.mjs`. |
| **`v6.4.0`** | **Entregado** | **Impresión y exportación en PDF unido + fuentes opcionales para IA:** unidor único puro (`pdf-merge.js` + `pdf-text.js`) con portada, índice, numeración y lista de omitidos; **PDF unido** de órdenes SYSLAB (seleccionadas, visibles, últimos 30 días, solo alteradas) y de folios Exalab; diálogo **Ficha completa en un PDF** (período + casillas por fuente, topes por familia 40/10/10/15, undécimo modal del registro); impresora por sección en *Recetas*, *Indicaciones*, *Exámenes* y *Adjuntos*; **Informe de derivación** de una página desde el Resumen clínico; vista previa de adjuntos PDF/imagen en el visor con anterior/siguiente; y fila **Fuentes** del Asistente IA (antecedentes y fármacos en uso por defecto; laboratorio e imágenes *opt-in*), todo por el mismo desidentificador y verificador *fail-closed*. Las lecturas de SYSLAB/MMRAD para exportación e IA pasan por `ui/clinical-sources.js`, que nunca pide token ni permiso. Sin permisos de host nuevos. | `lib/clinical/{pdf-merge,pdf-text,record-export,referral-report,ai-sources}.js`, `ui/{pdf-bundle,export-actions,section-print,syslab-pdf-menu,record-export-modal,patient-history-fetch,clinical-sources,referral-report,ai-source-picker,safe-markdown}.js`, `styles/export.css`, `tests/{pdf-merge,pdf-bundle,export-suite,record-export,referral-report,ai-sources}.test.mjs`. |
| **`v6.5.0`** | **Entregado** | **Fase 2 visual — fila de la lista y barra superior (misma densidad, sin flujos ni peticiones nuevas):** la fila se construye en `ui/list-row.js` (extraído de `list-view.js`): *Completado* sin icono y excepciones junto al nombre, segunda línea `RUN · edad` en la lista principal (el diagnóstico principal solo en filas de historial/agrupación, junto al profesional), etiqueta `Enmendada` en vez de nombre tachado y formato único de nombre (`formatOrderPatientName`) en lista, agrupación, barra de historial y visor; contador legible (`formatResultCount`) en la línea de píldoras de filtros; barra superior con *Seguir*, *Privacidad* y *Actualizar*, y menú **Más opciones** (`ui/topbar-menu.js`, sobre `createStandaloneDropdownMenu`) para ampliar visor, tema y densidad. Cubierto por `tests/list-row-topbar.test.mjs`. |
| **`v6.6.0`** | **Entregado** | **Fase 3 visual — cabecera del visor (misma densidad, sin flujos ni peticiones nuevas):** botón *Acciones* con texto, estado solo para las excepciones junto al nombre (`buildBannerStatusNode`, misma regla que la fila) y segunda línea que empieza por el RUN; la franja de documentos pasa a `ui/detail-docs-bar.js` (extraída de `detail-view.js`, 1174 → 892 líneas) con chips con contorno, `DOC_KIND_META` único en `ui/doc-menus.js` y un chip propio para el detalle por documento; *Copiar* siempre legible con zona de clic ampliada; filete izquierdo en todas las secciones (`--accent-leave` para *Licencias médicas*); objetivos de 24 px. Estilos de la cabecera en `styles/detail-header.css` (`detail.css` 929 → 646 líneas). Cubierto por `tests/detail-header.test.mjs`. |
| **`v6.7.0`** | **Entregado** | **Cuenta y sincronización opcional (solo configuración, cero datos de pacientes):** gateway REST sin SDK en el *service worker* (`lib/firebase.js`: Identity Toolkit correo+contraseña, Secure Token y Firestore; rutas confinadas a `users/<uid>/{sync,drafts}/<id>`, tres orígenes en `optional_host_permissions`, evento `FIREBASE_CALL` solo desde páginas de la extensión). En el panel: sesión (`account-session.js`, tokens en sesión salvo «Recordar»), cifrado en el equipo (`account-crypto.js`: PBKDF2-SHA256 310.000 → AES-256-GCM por documento con AAD `uid|docId`, llave no extraíble, frase nunca persistida, `account-meta` con sal y comprobación), motor *local-first* (`account-sync.js`: `dirtySince` como hora de cambio local, primer contacto trae la cuenta, último cambio gana y se avisa, imágenes como *blobs* troceados que se descargan completos antes de escribir) y elementos (`account-sync-items.js`: preferencias de vista, grupos de laboratorio, prompts y fuentes IA, bóveda de claves IA, perfil de firma con firmas/timbres). Diálogo **Cuenta y sincronización** (duodécimo modal) desde el menú **Más opciones**. Reglas por usuario en `firestore.rules` y guía en `docs/FIREBASE_SETUP.md`. | `lib/firebase.js`, `lib/clinical/firebase.js`, `ui/account*.js`, `styles/account.css`, `firestore.rules`, `docs/FIREBASE_SETUP.md`, `tests/{firebase-gateway,account-sync}.test.mjs`, `tests/helpers/fake-firebase.mjs`. |
| **`v6.8.0`** | **Entregado** | **Agenda futura sobre la lista:** con la lista en su tope, un scroll hacia arriba pregunta si cargar la agenda de las próximas 2 semanas y el siguiente la carga; después cada scroll hacia arriba en el tope trae 14 días más sin preguntar (`createOverscrollDetector`: un disparo por gesto que *empieza* en el tope). Acción de puente propia `FETCH_SCHEDULED_APPOINTMENTS` (mismo `Citas/ListaPacientesCitados`, falla cerrado: una agenda ilegible es error, no agenda vacía). Las citas viven en `state.upcomingAttentions` (solo memoria: fuera de caché de sesión, bóveda e hidratador; se borran en `clearClinicalMemory`) y `getActiveSourceList()` las antepone a la lista propia cuando `canShowUpcoming()` (modo *mis atenciones* con rango predefinido). `list-view.js` agrega separadores por día y la marca *Hoy y anteriores*, y mantiene esa marca en su sitio al re-renderizar. *Actualizar* relee la ventana cargada en tramos de 14 días. | `ui/upcoming-agenda.js`, `ui/store.js`, `ui/list-view.js`, `ui/command-palette.js`, `inpage/rayen-action-handlers.js`, `lib/rayen-contracts.js`, `styles/list.css`, `tests/upcoming-agenda.test.mjs`. |
| **`v6.9.0`** | **Entregado** | **Moldes de preconsulta cifrados:** un molde por cita (`getAppointmentKeys`: id de cita, o paciente + día para filas leídas de la tabla) con antecedentes, pendientes en texto libre, fecha de generación y huella de sus fuentes (`buildSourceFingerprint`). `ui/preconsult-generator.js` reúne historial (`FETCH_PATIENT_HISTORY`), fármacos en uso, SYSLAB, MMRAD y Exalab (`listExalabFolios`/`getExalabReports` en `ui/clinical-sources.js`: folios de 2 años y texto de los 4 informes más recientes vía `fetchExalabReport`, que solo devuelve el texto tras la verificación de RUT del PDF; `extractLabReportResultLines` deja pasar únicamente filas de resultados) y llama al proveedor por la ruta desidentificada existente (`buildAiPromptBundle` con `PRECONSULT_INSTRUCTION` y verificación *fail-closed*); una fuente no disponible se omite y se informa. `ui/preconsult-drafts.js` guarda solo texto sellado con la llave de la cuenta (`account.getDraftVault()`, AAD `uid|docId`, id de documento = hash) en `storage.local` y en `users/<uid>/drafts`, con sincronización *last-write-wins*, marcadores de borrado y **borrado al completar la atención** o **7 días después de la cita** (`dropExpired` corre sin llave). *Desactualizado* = `diffSourceFingerprint` encontró atención, examen, informe o fármacos nuevos. Tarjeta fija arriba del visor (`ui/preconsult-card.js`), diálogo con *Guardar y siguiente* (`pickNextToPrepare`) y marca de tres estados en la fila. **Dato clínico cifrado fuera del equipo: requiere confirmación institucional (ADR-008).** | `lib/clinical/preconsult.js`, `ui/preconsult-drafts.js`, `ui/preconsult-generator.js`, `ui/preconsult-modal.js`, `ui/preconsult-card.js`, `ui/account.js`, `ui/modal-registry.js`, `ui/list-row.js`, `styles/preconsult.css`, `tests/preconsult-drafts.test.mjs`. |
| **`v6.10.0`** | **Entregado** | **Exalab en la ficha completa en un PDF:** nueva fuente `exalab` en `RECORD_EXPORT_SOURCES` (tope `RECORD_EXPORT_LIMITS.exalab` = 10 folios) entre SYSLAB y MMRAD. `ui/clinical-sources.js` suma `checkExalabAccess` (permiso de host + sesión del portal, sin nombrar paciente), `listExalabFolios(att, { sinceTs })` para el período del diálogo y `fetchExalabFolioPdf(att, folio)`, que pasa por `fetchExalabReport` y su verificación de RUT con el RUN de la atención. Cada casilla externa se habilita cuando responde su propia comprobación. Sin permiso o sin sesión la casilla queda desactivada con el motivo y la portada lo explica; nunca se abre el portal. Sin permisos de host nuevos. | `lib/clinical/record-export.js` (`describeExalabFolio`), `ui/{clinical-sources,record-export-modal}.js`, `tests/record-export.test.mjs`. |
| **`v6.10.1`** | **Entregado** | **Cita + atención guardada días después:** `mergeAttentionsWithScheduled` suma un cuarto paso: una cita que quedó sin atención (por id, id de cita, mismo día o `FechaCita`) toma la siguiente atención libre del mismo paciente (RUN o `idUsuario`) guardada en los `LATE_SAVED_ATTENTION_DAYS` (14) días posteriores; la atención conserva sus datos y su estado y solo recibe el `idCita`. No aplica a citas inasistentes o canceladas ni a atenciones ya ligadas a otra cita. Se eliminan el borde y el fondo azul de `.att-card.is-scheduled-only` y el token `--surface-scheduled`. | `lib/clinical/scheduled.js`, `styles/{list,tokens}.css`, `tests/scheduled-appointments.test.mjs`. |
| **`v6.11.0`** | **Entregado** | **Acceso con Google en la cuenta opcional:** botón **Continuar con Google** junto a *Iniciar sesión*. `lib/firebase.js` suma `createGoogleAuthUri` → `waitForGoogleRedirect` (pestaña normal; solo cuenta la URL de esa pestaña que llega al controlador `https://<proyecto>.firebaseapp.com/__/auth/handler`; la cierra, vuelve a la pestaña anterior; cerrar o 5 min cancela) → `signInWithGoogleRedirect` (`signInWithIdp` con el `sessionId` del *nonce*), operación `googleSignIn`. `background.js` inyecta su API de pestañas; la sesión (`account-session.js`) y el diálogo comparten el mismo camino que correo+contraseña. Sin depender de `chrome.identity` ni de un cliente OAuth propio. | `lib/firebase.js`, `background.js`, `ui/account{,-session,-modal}.js`, `styles/account.css`, `docs/FIREBASE_SETUP.md`, `tests/{firebase-gateway,account-sync}.test.mjs`, `tests/helpers/fake-firebase.mjs`. |
| **`v6.11.1`** | **Entregado** | **Un guardado de anamnesis se ve al instante también con la agenda futura en pantalla** (la lista combinada ya no queda en caché tras reemplazar un registro). `ui/store.js` delega las reglas de un registro a `lib/clinical/record-updates.js` y las preferencias de vista a `ui/preferences.js`. Cubierto por `tests/record-updates.test.mjs`. |
