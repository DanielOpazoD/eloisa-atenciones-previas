# Changelog

Registro curado de hitos funcionales, arquitectónicos y de seguridad de **Eloísa — Atenciones Previas**.

## v6.28.4
- **Empaquetado y endurecimiento:** nuevo script reproducible `scripts/pack.sh` con verificación automática de assets contra `manifest.json` y HTML; `content_security_policy` explícita en `manifest.json` (`script-src 'self'; object-src 'none'`); actualización integral de `README.md` y creación de `CHANGELOG.md`.

## v6.28.3
- **Mantenibilidad CSS y verificación real:** `styles/orders.css` (`1,631 L`) dividido en 5 hojas cohesivas con presupuesto de líneas CSS en CI; smoke test real en Chromium headless (`scripts/smoke-headless.mjs`, 400 px claro/oscuro, 0 dependencias) ejecutado en GitHub Actions; cobertura global elevada sobre **90.5 % de líneas** con pisos mínimos en `scripts/check.sh --coverage`.

## v6.28.2
- **Calidad y accesibilidad:** TypeScript al 100 % en modo `"strict": true` con **0 `any`** en todo el código productivo y `types/*.d.ts` (versión `typescript@5.9.3` fijada en CI); focus trap WAI-ARIA (`Tab`/`Shift+Tab`) unificado en `createModalShell`; ring buffer diagnóstico zero-PHI en RAM integrado en «Copiar diagnóstico».

## v6.28.1
- **Sanitización estructural:** bóveda AES-256-GCM compartida (`ui/device-crypto-vault.js`) y transporte común de portales Rayen (`lib/rayen-portal-http.js`), compresión de módulos sobre 660–700 L, extracción de `styles/portal-modal.css` y guardián permanente de **0 ciclos ESM (DAG)** en `tests/repo-hygiene.test.mjs`.

## v6.28.0
- **Urgencias SaludEnRed (DAU):** auto-conexión cifrada AES-256-GCM, búsqueda verificada *fail-closed* por RUN, descarga e impresión de DAU oficial (`DAU_C.pdf`), chip inline en ficha, integración en Bandeja Unificada y exportación de ficha completa.

## v6.27.0
- **Informes de Hospitalización (Ficha Médico Rayen):** detección de sesión Chrome y auto-conexión cifrada AES-256-GCM con soporte MFA OTP, descarga de Epicrisis médica/enfermería, historia clínica e informe farmacológico, chip `Hosp` en ficha e inclusión en ficha completa.

## v6.26.0
- **Aligeramiento Zen/Tao:** instanciación *lazy* de los 23 modales, recorte de 33 módulos bajo el techo duro `<= 700 L` y eliminación total de `any` explícitos en producción.

## v6.25.0
- **Navegación por intención clínica:** reestructuración de menús superiores y barra de acciones del paciente para reducir ruido visual.

## v6.23.0 – v6.24.0
- **Arsenal farmacológico HHR:** exportación en 1 clic a Excel (`.xlsx`) desde Eloísa en vivo y abreviación curada de 383 fármacos en ficha, copias y recetario gráfico.

## v6.20.0 – v6.22.1
- **Integración clínica profunda:** visor PDF.js con búsqueda `Ctrl+F` y rotación; Pendientes Clínicos cifrados E2EE en Firebase; Centro de Ajustes unificado (6 pestañas); Recetario Gráfico bilingüe español / Rapa Nui; Visor Clínico SSMO en 1 clic; Interconsultas (SIC), Laboratorio/OAP (EDA/Imágenes) con alertas ASA y actividad/GES directos en Eloísa; auto-reconexión de puente Exalab.

## v6.19.0
- **Bandeja unificada y control de atención:** resultados cronológicos unificados (SYSLAB, Exalab, MMRAD), órdenes de control interno con cierre doblemente confirmado y renovación asistida de recetas crónicas con diff *Antes vs. Después*.
