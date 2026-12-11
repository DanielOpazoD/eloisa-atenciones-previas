# Eloísa — Atenciones Previas (Panel Lateral)

Extensión Manifest V3 para Google Chrome / Opera diseñada para el flujo clínico en `https://clinicohangaroa.eloisa.cl/main` (Hospital Hanga Roa). Agrega un Panel Lateral nativo de lectura rápida, emisión de órdenes oficiales con firma y timbre, consultas integradas bajo demanda y apoyo con IA estrictamente sin PHI.

- **Cero *build step*** y **cero dependencias npm en producción** (ESM nativo + JSDoc con TypeScript `strict: true` en CI).
- **Seguridad clínica verificable por máquina:** `0` `innerHTML`/`eval`, `0` `any` en código y tipos, `0` importaciones ESM circulares, `optional_host_permissions` por integración y desidentificación *fail-closed* antes de cualquier llamada a IA.

## Capacidades principales

- **Panel lateral clínico:** historial de atenciones, línea de tiempo editorial por especialidad/mes/año, seguimiento automático del paciente abierto, visor PDF.js con búsqueda `Ctrl+F`, rotación y exportación unida de ficha completa.
- **Escritura directa en Eloísa (solo atención abierta propia):** editor de Anamnesis con borrador IA, órdenes de control interno y cierre asistido, renovación de recetas crónicas con diff *Antes vs. Después*, registro rápido de Actividad y verificación GES, Interconsultas (SIC), órdenes de Laboratorio/OAP (EDA/Imágenes) y exportación Excel del arsenal farmacológico.
- **Integraciones clínicas opcionales (permisos bajo demanda):**
  - **SYSLAB & Exalab SSMO** (resultados de laboratorio, curvas longitudinales CKD-EPI 2021, auto-reconexión de puente Mac mini).
  - **MMRAD RIS** (informes e imágenes, rescate de dígito verificador y envío de conclusiones a Anamnesis).
  - **Ficha Médico Hospitalización** (`fichamedico.rayensalud.cl`) y **Urgencias DAU** (`api.saludenred.cl`) con bóveda local cifrada AES-256-GCM en IndexedDB.
  - **Visor Clínico SSMO** en 1 clic y **Recetario Gráfico** de lectura fácil (español y bilingüe Rapa Nui).
  - **Cuenta personal opcional (Firebase E2EE):** sincronización cifrada de preferencias, borradores pre-consulta y Pendientes Clínicos.

## Arquitectura

```text
Eloísa DOM (clinicohangaroa.eloisa.cl)
  └─ inpage/*.js + content.js        (scripts clásicos MV3, 1 MutationObserver en inpage/dom.js)
        │ chrome.runtime messaging
        ▼
background.js + lib/*.js             (Service Worker: enrutamiento, permisos opcionales, gateways)
        │ chrome.runtime messaging
        ▼
ui/bridge.js                         (ÚNICA frontera chrome.* del Panel Lateral)
        ▼
ui/store.js  ──▶  sidepanel.js + ui/*.js   (estado unidireccional, 23 modales lazy, WAI-ARIA)
        │
        ▼
lib/clinical/*.js                    (dominio clínico puro ESM: 0 DOM, 0 fetch, 0 ui/)
```

## Instalación en Chrome / Opera

1. Abre `chrome://extensions/` (o `opera://extensions`).
2. Activa el **Modo de desarrollador**.
3. Pulsa **Cargar descomprimida** (*Load unpacked*) y selecciona esta carpeta (o genera un `.zip` limpio con `./scripts/pack.sh`).
4. Abre `https://clinicohangaroa.eloisa.cl/main`, inicia sesión y pulsa **Atenciones Previas** o `Alt + Shift + E`.

## Atajos de teclado

| Contexto | Atajo | Acción |
| :--- | :--- | :--- |
| Global | `Alt + Shift + E` | Abrir el Panel Lateral |
| Eloísa (página) | `Ctrl / Cmd + S` / `K` | Guardar cajón activo / paleta de secciones |
| Panel Lateral | `Ctrl / Cmd + K` | Paleta universal de acciones y diagnóstico |
| Panel Lateral | `Alt + P` | Activar / desactivar Modo privacidad |
| Panel Lateral | `/`, `↑` / `↓`, `Home` / `End`, `Enter`, `Esc` | Buscar, navegar la lista y cerrar modales |

## Validación, pruebas y empaquetado

```bash
./scripts/check.sh             # manifiesto, sintaxis, higiene (JS/CSS/DAG/0-any/anti-PHI), tsc strict y tests
./scripts/check.sh --coverage  # mismo flujo con pisos mínimos de cobertura (líneas >= 88 %, ramas >= 68 %)
node scripts/smoke-headless.mjs # smoke real en Chromium headless (400px claro/oscuro, 0 404, 0 desborde)
./scripts/pack.sh              # empaqueta dist/eloisa-atenciones-previas-vX.Y.Z.zip verificado
```

## Privacidad y seguridad

- `host_permissions` permanentes se limitan exclusivamente a `https://clinicohangaroa.eloisa.cl/*`.
- `content_security_policy` explícita (`script-src 'self'; object-src 'none'`).
- Todas las integraciones externas usan `optional_host_permissions` bajo demanda y validación estricta de origen + identidad de paciente (*fail-closed*).
- Los datos enviados a IA pasan por desidentificación en doble capa; las bóvedas local (IndexedDB no exportable) y sincronizada (PBKDF2 210k) cifran con Web Crypto `AES-256-GCM`.
- Documentación complementaria: [`CHANGELOG.md`](CHANGELOG.md), [`docs/FIREBASE_SETUP.md`](docs/FIREBASE_SETUP.md) y [`docs/SMOKE_CHECKLIST.md`](docs/SMOKE_CHECKLIST.md).
