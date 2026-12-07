# AGENTS.md — Constitución Operativa de `eloisa-atenciones-previas`

Extensión Chrome / Opera **Manifest V3** para la ficha clínica **Eloísa / Rayen** del Hospital Hanga Roa (`https://clinicohangaroa.eloisa.cl/main`).  
Principio rector: **máxima fidelidad clínica, seguridad fail-closed y simplicidad operativa — cero build step, cero dependencias npm en producción.**

---

## 1. Invariantes Sagradas (Nunca se rompen; CI las bloquea)

1. **Cero PHI en código, tests, commits, PRs y documentación:** usa únicamente pacientes sintéticos (ej. `Paciente Sintetico Prueba`, RUN ficticio `12345678-5`). Nunca copies nombres reales, RUTs ni diagnósticos identificables desde capturas o HARs.
2. **Cero secretos en texto plano:** jamás escribas claves API, tokens ni PINs en el repo ni en `storage.sync`. Las claves API sincronizadas pasan obligatoriamente por cifrado cliente PBKDF2-SHA256 + AES-256-GCM ([ui/ai-key-vault.js](ui/ai-key-vault.js)).
3. **XSS-safe estricto:** cero `.innerHTML =`, `.outerHTML =`, `document.write(`, `eval(`, `new Function(`. Todo DOM se construye con `el()` / `textContent` ([ui/dom.js](ui/dom.js)).
4. **Frontera única MV3 (`ui/bridge.js`):** en `sidepanel.js`, `ui/*.js` y `lib/clinical/*.js`, **ningún archivo fuera de `ui/bridge.js` puede mencionar `chrome.`** (la compuerta de CI corre `git grep` incluso sobre comentarios JSDoc — escribe «browser sync storage» en comentarios).
5. **Estado reactivo único (`ui/store.js`):** ninguna mutación directa de `state.*` fuera de `ui/store.js`.
6. **Paridad de inyección y bóveda:** `manifest.json` (`content_scripts`) debe coincidir exactamente con `INPAGE_CSS_FILES` y `INPAGE_SCRIPT_FILES` en `background.js`; `VAULT_DB_NAME` tiene una única fuente en `lib/rayen-contracts.js`.
7. **Sin paso de build ni frameworks:** ES Modules nativos en el Side Panel y Node 22; classic IIFE solo en los puntos donde MV3 lo exige (`background.js`, `content.js`, `inpage/*.js`, `lib/*.js` compartidos con Service Worker).

---

## 2. Mapa Rápido de Arquitectura

| Capa | Ubicación | Sistema de módulos | Responsabilidad |
| :--- | :--- | :---: | :--- |
| **Pestaña Eloísa** | `content.js`, `inpage/*.js`, `lib/rayen-catalogs.js` | Classic IIFE | Token Rayen confinado, puente same-origin, catálogos de fármacos/CIE-10 y aceleradores in-page (1 `MutationObserver` en `inpage/dom.js`). |
| **Service Worker MV3** | `background.js`, `lib/{lru,rayen-contracts,mmrad,syslab,firebase}.js`, `lib/ai/providers.js` | Classic (`importScripts`) | Selección de pestaña, auto-inyección, keepalive MV3 y gateways HTTPS opcionales (IA, MMRAD, SYSLAB, cuenta Firebase) con guard PHI independiente. |
| **Dominio Clínico Puro** | `lib/clinical/*.js` (fachada: `lib/clinical/index.js`) | Native ESM | Normalización, recetas, citas, documentos, filtros, resúmenes, desidentificación, `ClinicalCaseV1`, órdenes y generador de documentos. Cero DOM, cero red. |
| **Side Panel UI** | `sidepanel.js`, `ui/*.js`, `styles/*.css` | Native ESM | `bridge.js` (MV3), `store.js` (estado), `dom.js` (render), `doc-menus.js`, bóvedas cifradas (`encrypted-vault.js`, `ai-key-vault.js`), vistas y modales clínicos. |
| **Pruebas** | `tests/*.test.mjs`, `tests/helpers/fake-dom.mjs` | Native ESM (`node:test`) | Suite completa sin frameworks externos (~1,6 s, incluye Web Crypto real en Node 22). `tests/panel-boot.test.mjs` arranca el panel real en Chrome headless con datos sintéticos (se omite si no hay Chrome). |

Ver [docs/ARCHITECTURE_MAP.md](docs/ARCHITECTURE_MAP.md) para el catálogo completo de archivos y contratos JSON de Rayen, y [docs/DECISIONS.md](docs/DECISIONS.md) para los ADRs del *porqué* de cada decisión estructural. La nota 1–7 vigente y el plan de mejora están en [docs/EVALUACION.md](docs/EVALUACION.md).

---

## 3. Reglas de Diseño para Cambios Nuevos

- **Presupuesto de tamaño:** apunta a **200–650 líneas por archivo**. Antes de hacer crecer un archivo por encima de **800–900 líneas**, extrae la lógica pura o la subvista cohesiva a un módulo hermano en lugar de apilar funciones.
- **Fuente única de verdad:** si una lógica aparece en 2 vistas (menús `▾`, normalización de adjuntos, utilidades binarias), unifícala en un helper compartido en lugar de copiar y pegar.
- **Tokens CSS obligatorios:** en `styles/*.css` del Side Panel usa variables de `styles/tokens.css` (`--white`, `--slate-*`, `--teal-*`, `--surface-*`, `--tone-*`, `--amber-*`) para garantizar soporte automático de tema claro y oscuro (salvo superficies de papel imprimible como `.document-paper`).
- **Contratos de dominio:** no inventes campos de API de Eloísa/MMRAD/SYSLAB/Exalab; verifica siempre en `lib/rayen-contracts.js`, `docs/ARCHITECTURE_MAP.md` o fixtures reales.
- **Pruebas obligatorias:** todo bugfix o feature agrega prueba sintética (0 PHI) en `tests/`. Si toca UI visual relevante, verifica también con captura real en Chromium headless antes de mergear.

---

## 4. Comando Único de Validación Local (Idéntico a CI)

Ejecuta esta batería antes de cada commit o PR (`.github/workflows/ci.yml` ejecuta exactamente este mismo script):

```bash
./scripts/check.sh            # manifiesto, sintaxis, 4 compuertas de higiene, tsc (100% strictNullChecks) y tests
./scripts/check.sh --coverage # mismo flujo + reporte nativo de cobertura por archivo/rama
```

> Nota: `scripts/check.sh` invoca `npx --yes -p typescript tsc` (nunca `npx tsc`, que intenta descargar otro paquete).

---

## 5. Flujo de Trabajo de PRs y Versionado

- Trabaja siempre en rama corta desde `main` (`feat/...`, `fix/...`, `refactor/...`, `docs/...`), incrementa `version` en `manifest.json` cuando cambie el comportamiento de la extensión, abre PR, espera **CI/validate en verde**, haz squash-merge y sincroniza `main` local (`git pull --ff-only`).
- En `docs/SMOKE_CHECKLIST.md` tienes la verificación manual de 2 minutos en Eloísa real antes de etiquetar releases mayores.
