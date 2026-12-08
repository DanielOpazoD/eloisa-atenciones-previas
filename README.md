# Eloísa — Atenciones Previas (Panel Lateral)

Extensión de Google Chrome / Opera (Manifest V3) para `https://clinicohangaroa.eloisa.cl/main` que agrega un Panel Lateral nativo para revisar atenciones previas, emitir órdenes clínicas oficiales (con firma y timbre por profesional), consultar resultados externos opcionales (MMRAD, SYSLAB, Exalab) y apoyarse en modelos de IA sin enviar datos identificatorios (PHI).

## Instalación en Chrome / Opera

1. Abre `chrome://extensions/` (o `opera://extensions`).
2. Activa el **Modo de desarrollador**.
3. Pulsa **Cargar descomprimida** (*Load unpacked*) y selecciona esta carpeta.
4. Abre `https://clinicohangaroa.eloisa.cl/main`, inicia sesión y pulsa **Atenciones Previas** o `Alt + Shift + E`.

## Atajos de teclado

| Contexto | Atajo | Acción |
| :--- | :--- | :--- |
| Global | `Alt + Shift + E` | Abrir el Panel Lateral |
| Eloísa (página) | `Ctrl / Cmd + S` / `K` | Guardar cajón activo / paleta de secciones |
| Panel Lateral | `Ctrl / Cmd + K` | Paleta universal de acciones |
| Panel Lateral | `Alt + P` | Activar / desactivar Modo privacidad |
| Panel Lateral | `/`, `↑` / `↓`, `Home` / `End`, `Enter`, `Esc` | Buscar y navegar la lista / cerrar modales |

## Validación y pruebas

```bash
./scripts/check.sh            # manifiesto, sintaxis, compuertas de higiene, tsc y suite unitaria
./scripts/check.sh --coverage # mismo flujo con cobertura por archivo y rama
```

## Privacidad y seguridad

- `host_permissions` permanentes se limitan a `https://clinicohangaroa.eloisa.cl/*`.
- Todas las integraciones externas (IA, MMRAD, SYSLAB, Exalab, cuenta opcional Firebase) usan `optional_host_permissions` bajo demanda.
- Los datos enviados a IA pasan por desidentificación en doble capa y verificador *fail-closed*; las bóvedas local y en nube cifran con Web Crypto `AES-GCM 256`.
- Configuración de la cuenta opcional: [`docs/FIREBASE_SETUP.md`](docs/FIREBASE_SETUP.md). Checklist manual en Eloísa real: [`docs/SMOKE_CHECKLIST.md`](docs/SMOKE_CHECKLIST.md).
