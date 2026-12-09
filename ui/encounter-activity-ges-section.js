// @ts-check
/**
 * Quick Activity Registration (`ActividadAtencion`) & Principal / GES Diagnosis
 * verification (`DiagnosticoAtencion`) cards rendered inside `ui/encounter-control-modal.js`.
 *
 * Strictly XSS-safe (`el` + `textContent` only; zero `innerHTML`).
 */
import { el } from "./dom.js";
import {
  DIAGNOSIS_STATE_OPTIONS,
  rankQuickActivities,
} from "../lib/clinical/activity-ges.js";

/**
 * @import {
 *   RayenActivityOption,
 *   LiveAttentionActivity,
 *   LiveAttentionDiagnosis,
 * } from "../lib/clinical/activity-ges.js"
 */

/**
 * Renders the 1-click Activity Registration card.
 * @param {{
 *   activities: LiveAttentionActivity[],
 *   catalog: RayenActivityOption[],
 *   selectedActivityId: number,
 *   busy: boolean,
 *   onSelectActivityId: (id: number) => void,
 *   onRegisterActivity: (act: RayenActivityOption) => void,
 * }} props
 */
export function buildActivitySection({
  activities,
  catalog,
  selectedActivityId,
  busy,
  onSelectActivityId,
  onRegisterActivity,
}) {
  const quickPicks = rankQuickActivities(catalog, 5);
  const chosen =
    catalog.find((a) => a.id === selectedActivityId) || quickPicks[0] || catalog[0] || null;

  return el("section", { className: "order-card ec-card", dataset: { ecSection: "activity" } }, [
    el("div", { className: "ec-card-head" }, [
      el("strong", { text: `Actividad de la atención (${activities.length})` }),
      el("span", {
        className: `ec-stat-pill ${activities.length > 0 ? "is-ok" : "is-warn"}`,
        text: activities.length > 0 ? "Registrada" : "Pendiente",
      }),
    ]),
    activities.length > 0 &&
      el(
        "div",
        { className: "ec-oa-list" },
        activities.map((act) =>
          el("div", { className: "ec-oa-row", dataset: { ecActivityId: String(act.id || act.idActividad) } }, [
            el("div", { className: "ec-oa-info" }, [
              el("div", { className: "ec-oa-title", text: act.name }),
              el("div", { className: "ec-oa-meta", text: `Cantidad: ${act.cantidad}` }),
            ]),
          ])
        )
      ),
    catalog.length > 0
      ? el("div", { className: "ec-form-block" }, [
          el(
            "div",
            { className: "ec-chip-row" },
            quickPicks.map((act) =>
              el("button", {
                className: `ec-chip${chosen && chosen.id === act.id ? " is-active" : ""}`,
                type: "button",
                disabled: busy,
                dataset: { ecQuickActivity: String(act.id) },
                title: `Registrar «${act.name}» en 1 clic`,
                text: act.name,
                onClick: () => {
                  onSelectActivityId(act.id);
                  onRegisterActivity(act);
                },
              })
            )
          ),
          catalog.length > quickPicks.length &&
            el("div", { className: "ec-inline-row" }, [
              el(
                "select",
                {
                  className: "ec-select",
                  disabled: busy,
                  "aria-label": "Seleccionar actividad clínica",
                  dataset: { ecActivitySelect: "1" },
                  onChange: (/** @type {{ target?: { value?: string } }} */ e) => {
                    onSelectActivityId(Number(e?.target?.value || 0));
                  },
                },
                catalog.map((act) =>
                  el("option", {
                    value: String(act.id),
                    selected: Boolean(chosen && chosen.id === act.id),
                    text: act.code ? `${act.name} (${act.code})` : act.name,
                  })
                )
              ),
              el("button", {
                className: "pdf-btn primary",
                type: "button",
                disabled: busy || !chosen,
                dataset: { ecAction: "register-activity" },
                text: "Registrar",
                onClick: () => {
                  if (chosen) onRegisterActivity(chosen);
                },
              }),
            ]),
        ])
      : el("div", {
          className: "ec-oa-meta",
          text: "No se encontraron actividades habilitadas para este profesional.",
        }),
  ]);
}

/**
 * Renders the Diagnosis Principal & GES Alert Verification card.
 * @param {{
 *   diagnoses: LiveAttentionDiagnosis[],
 *   busy: boolean,
 *   onUpdateDiagnosis: (dx: LiveAttentionDiagnosis, patch: Partial<{ esPrincipal: boolean, esAuge: boolean, notifGes: boolean, estadoDiagnostico: number }>) => void,
 * }} props
 */
export function buildDiagnosesGesSection({ diagnoses, busy, onUpdateDiagnosis }) {
  const hasPrincipal = diagnoses.some((d) => d.esPrincipal);
  const pendingGes = diagnoses.filter((d) => d.esAuge && !d.notifGes).length;

  return el("section", { className: "order-card ec-card", dataset: { ecSection: "diagnoses-ges" } }, [
    el("div", { className: "ec-card-head" }, [
      el("strong", { text: `Diagnósticos y alerta GES (${diagnoses.length})` }),
      pendingGes > 0
        ? el("span", { className: "ec-stat-pill is-warn", text: `${pendingGes} GES sin notif.` })
        : diagnoses.length > 0
          ? el("span", {
              className: `ec-stat-pill ${hasPrincipal ? "is-ok" : "is-warn"}`,
              text: hasPrincipal ? "Principal OK" : "Sin Principal",
            })
          : null,
    ]),
    diagnoses.length === 0
      ? el("div", {
          className: "ec-oa-meta",
          text: "Aún no hay diagnósticos cargados en esta atención abierta.",
        })
      : el(
          "div",
          { className: "ec-oa-list" },
          diagnoses.map((dx) =>
            el("div", { className: "ec-oa-row ec-dx-row", dataset: { ecDxId: String(dx.id) } }, [
              el("div", { className: "ec-oa-info" }, [
                el("div", { className: "ec-oa-title", text: dx.nombre }),
                el("div", { className: "ec-chip-row" }, [
                  el("button", {
                    className: `ec-chip${dx.esPrincipal ? " is-active" : ""}`,
                    type: "button",
                    disabled: busy,
                    dataset: { ecDxToggle: "principal", dxId: String(dx.id) },
                    "aria-pressed": String(dx.esPrincipal),
                    ...(dx.esPrincipal
                      ? { iconText: ["check", "Principal", 10] }
                      : { text: "Marcar Principal" }),
                    onClick: () => onUpdateDiagnosis(dx, { esPrincipal: !dx.esPrincipal }),
                  }),
                  el("button", {
                    className: `ec-chip${dx.esAuge ? " is-active" : ""}`,
                    type: "button",
                    disabled: busy,
                    dataset: { ecDxToggle: "ges", dxId: String(dx.id) },
                    "aria-pressed": String(dx.esAuge),
                    ...(dx.esAuge ? { iconText: ["check", "GES / AUGE", 10] } : { text: "Marcar GES" }),
                    onClick: () => onUpdateDiagnosis(dx, { esAuge: !dx.esAuge }),
                  }),
                  dx.esAuge &&
                    el("button", {
                      className: `ec-chip${dx.notifGes ? " is-active" : ""}`,
                      type: "button",
                      disabled: busy,
                      dataset: { ecDxToggle: "notif-ges", dxId: String(dx.id) },
                      "aria-pressed": String(dx.notifGes),
                      ...(dx.notifGes
                        ? { iconText: ["check", "Notif. GES", 10] }
                        : { text: "Notificar GES" }),
                      onClick: () => onUpdateDiagnosis(dx, { notifGes: !dx.notifGes }),
                    }),
                  el(
                    "select",
                    {
                      className: "ec-select",
                      disabled: busy,
                      "aria-label": `Estado de ${dx.nombre}`,
                      dataset: { ecDxEstado: String(dx.id) },
                      onChange: (/** @type {{ target?: { value?: string } }} */ e) => {
                        onUpdateDiagnosis(dx, {
                          estadoDiagnostico: Number(e?.target?.value || dx.estadoDiagnostico),
                        });
                      },
                    },
                    DIAGNOSIS_STATE_OPTIONS.map((opt) =>
                      el("option", {
                        value: String(opt.value),
                        selected: dx.estadoDiagnostico === opt.value,
                        text: opt.label,
                      })
                    )
                  ),
                ]),
              ]),
            ])
          )
        ),
  ]);
}
