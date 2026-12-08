# AGENTS.md — `eloisa-atenciones-previas`

Chrome / Opera MV3 Side Panel extension for **Eloísa / Rayen** (`https://clinicohangaroa.eloisa.cl/main`).
Automated gates in `./scripts/check.sh` enforce syntax, XSS/CSP, MV3 bridge (`ui/bridge.js`), state immutability (`ui/store.js`), classic-vs-ESM and pure-domain boundaries, CSS tokens, icon/visual rules, strict JSDoc types (zero new explicit `any`), anti-PHI/secret scanning, and file-size budgets.

## Irreducible Domain Rules (Not Caught by Static Lints)

1. **Zero PHI anywhere in git:** use synthetic patients only (e.g., `Paciente Sintetico Prueba`, `12345678-5`). Never copy real patient names, RUTs, or diagnoses from screenshots or HAR captures.
2. **Verify external API contracts:** never invent Eloísa/Rayen, MMRAD, SYSLAB, or Exalab fields. Inspect `lib/rayen-contracts.js`, `lib/clinical/coercion.js`, and `types/rayen-wire.d.ts` (executable Rayen `PUT` wire schemas & envelopes).
3. **Clinical write safety:** any Eloísa write must read a fresh record, propagate optimistic `TimeStamp` across chained `PUT`s, abort on `409`, enforce own-open attention (`Estado === 1`, `IdFuncionarioPrestador === session.fnpId`), guard single-flight, require explicit confirmation before closing, and invalidate RAM caches after write.
4. **Cloud clinical data requires institutional sign-off:** never flip cloud upload of clinical drafts to on-by-default.
5. **Tests & visual check:** add synthetic (0 PHI) tests in `tests/` for every fix/feature; verify visible UI changes in headless Chrome.

## Validation & Workflow

- Run `./scripts/check.sh` before committing (identical to CI; `--coverage` for coverage).
- Work on a short branch from `main`, bump `manifest.json` `version` on behavioral changes, open a PR, wait for CI green, squash-merge, and `git pull --ff-only`.
