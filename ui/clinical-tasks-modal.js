// @ts-check
/**
 * Personal Encrypted Clinical Follow-up Tasks UI ("Pendientes Clínicos"):
 *  1. `createClinicalTasksIndicator`: discreet topbar button + subtle open/urgent count pill.
 *  2. `createClinicalTasksModal`: E2EE follow-up composer, presets, due dates, filters,
 *     Firebase sync trigger, and direct jump to each patient's record.
 *
 * Strictly XSS-safe (`el` + `textContent` only; zero `innerHTML`), zero PHI in clear.
 */
import { el, svgIcon, createModalShell } from "./dom.js";
import {
  CLINICAL_TASK_PRESETS,
  CLINICAL_TASK_DUE_PRESETS,
  buildClinicalTaskPatientRef,
  computeDueTimestampFromDays,
  formatDueDateInput,
  parseDueDateInput,
  classifyTaskDue,
} from "../lib/clinical/clinical-tasks.js";

/**
 * @import { Attention } from "../lib/clinical/types.js"
 * @import { ClinicalTask, ClinicalTaskPatientRef } from "../lib/clinical/clinical-tasks.js"
 * @typedef {ReturnType<typeof import("./clinical-tasks-store.js").createClinicalTasksStore>} ClinicalTasksStore
 * @typedef {"no-config" | "signed-out" | "locked" | "ready"} AccountPhase
 */

/**
 * Builds the discreet topbar button + subtle numeric counter inside `#clinicalTasksSlot`.
 * @param {{
 *   mount: HTMLElement | null,
 *   tasksStore: ClinicalTasksStore,
 *   getAccountPhase: () => AccountPhase,
 *   onOpen: () => void,
 * }} opts
 */
export function createClinicalTasksIndicator({
  mount,
  tasksStore,
  getAccountPhase,
  onOpen,
}) {
  if (!mount) return { render: () => {} };

  function render() {
    if (!mount) return;
    const phase = getAccountPhase();
    const unlocked = phase === "ready" && tasksStore.isAvailable();
    const summary = unlocked ? tasksStore.getSummary() : null;
    const openCount = summary ? summary.openCount : 0;
    const urgentCount = summary ? summary.urgentCount : 0;

    let tooltip = "Pendientes clínicos (cifrados en tu cuenta Firebase)";
    if (unlocked) {
      if (openCount === 0) tooltip = "Pendientes clínicos (sin pendientes abiertos)";
      else if (urgentCount > 0) {
        tooltip = `Pendientes clínicos: ${openCount} abierto${openCount === 1 ? "" : "s"} (${urgentCount} vencido${urgentCount === 1 ? "" : "s"} o para hoy)`;
      } else {
        tooltip = `Pendientes clínicos: ${openCount} abierto${openCount === 1 ? "" : "s"}`;
      }
    } else if (phase === "locked") {
      tooltip = "Pendientes clínicos (desbloquea tu cuenta Firebase)";
    }

    const badgeText = openCount > 99 ? "99+" : String(openCount);
    const btn = el(
      "button",
      {
        id: "btnClinicalTasks",
        className: `icon-btn clinical-tasks-trigger${openCount > 0 ? " has-open" : ""}${urgentCount > 0 ? " is-urgent" : ""}`,
        type: "button",
        title: tooltip,
        "aria-label": tooltip,
        onClick: () => onOpen(),
      },
      [
        svgIcon("clipboard", 12),
        openCount > 0 &&
          el("span", {
            className: `clinical-tasks-count${urgentCount > 0 ? " is-urgent" : ""}`,
            text: badgeText,
          }),
      ]
    );

    mount.replaceChildren(btn);
  }

  tasksStore.subscribe(render);
  render();
  return { render };
}

/**
 * Full-panel encrypted Clinical Tasks dialog.
 * @param {{
 *   modalEl: HTMLElement | null,
 *   tasksStore: ClinicalTasksStore,
 *   getAccountStatus: () => { phase: AccountPhase, email?: string },
 *   getActiveAttention: () => Attention | null,
 *   onOpenAccount: () => void,
 *   onOpenPatient: (task: ClinicalTask) => void,
 *   showToast: (msg: string) => void,
 *   now?: () => number,
 * }} deps
 */
export function createClinicalTasksModal({
  modalEl,
  tasksStore,
  getAccountStatus,
  getActiveAttention,
  onOpenAccount,
  onOpenPatient,
  showToast,
  now = () => Date.now(),
}) {
  const shell = createModalShell(modalEl);

  /** @type {"open" | "urgent" | "done"} */
  let filterTab = "open";
  let onlyActivePatient = false;
  /** @type {ClinicalTaskPatientRef | null} */
  let draftPatient = null;
  let draftTitle = "";
  let draftNote = "";
  let draftDueDays = /** @type {number | null} */ (7);
  let draftDueInput = "";
  let saving = false;

  /** @param {Attention | null | undefined} att */
  function seedPatientFrom(att) {
    const ref = buildClinicalTaskPatientRef(att);
    draftPatient = ref.patientKey || ref.patientName ? ref : null;
  }

  function resetDraftForm() {
    draftTitle = "";
    draftNote = "";
    draftDueDays = 7;
    draftDueInput = formatDueDateInput(computeDueTimestampFromDays(7, now()));
  }

  /** @param {AccountPhase} phase */
  function accountLockMessage(phase) {
    if (phase === "no-config") {
      return "Configura tu cuenta personal de Firebase para guardar y sincronizar tus pendientes clínicos con cifrado de extremo a extremo (0 PHI en claro).";
    }
    if (phase === "signed-out") {
      return "Inicia sesión en tu cuenta personal de Firebase para acceder a tus pendientes clínicos cifrados.";
    }
    return "Tu cuenta Firebase está bloqueada en este panel. Ingresa tu frase de cifrado para leer y guardar pendientes clínicos.";
  }

  async function handleSave() {
    if (saving) return;
    const trimmed = draftTitle.trim();
    if (!trimmed) {
      showToast("Escribe qué debes revisar o hacer");
      return;
    }
    saving = true;
    render();
    try {
      const dueAt = draftDueInput ? parseDueDateInput(draftDueInput) : 0;
      const res = await tasksStore.save({
        ...(draftPatient || {
          patientKey: "",
          idUsuario: 0,
          rutRaw: "",
          rutFormatted: "",
          patientName: "",
        }),
        title: trimmed,
        note: draftNote.trim(),
        dueAt,
        status: "open",
      });
      if (!res.ok) {
        showToast(res.error || "No se pudo guardar el pendiente");
        return;
      }
      resetDraftForm();
      filterTab = "open";
      showToast(
        res.synced
          ? "Pendiente guardado y cifrado en Firebase"
          : "Pendiente cifrado local · sincronizará con Firebase"
      );
    } finally {
      saving = false;
      render();
    }
  }

  async function handleManualSync() {
    const res = await tasksStore.sync();
    if (!res.ok) {
      showToast(res.error || "No se pudo sincronizar con Firebase");
      return;
    }
    const changes = res.pushed + res.pulled + res.removed;
    showToast(
      changes > 0
        ? `Sincronizado con Firebase (${res.pushed}↑ · ${res.pulled}↓)`
        : "Pendientes al día con Firebase"
    );
  }

  /** @param {ClinicalTask} task */
  function buildTaskCard(task) {
    const due = classifyTaskDue(task, now());
    const isDone = task.status === "done";
    const hasPatient = Boolean(task.patientName || task.rutFormatted || task.idUsuario > 0);
    const canJump = Boolean(task.idUsuario > 0 || task.rutRaw);

    return el(
      "article",
      {
        className: `ct-card${isDone ? " is-done" : ""}${due.tone === "danger" ? " is-overdue" : ""}${due.tone === "warn" ? " is-today" : ""}`,
        dataset: { taskId: task.id, taskStatus: task.status },
      },
      [
        el(
          "button",
          {
            className: `ct-check-btn${isDone ? " is-checked" : ""}`,
            type: "button",
            title: isDone ? "Reabrir pendiente" : "Marcar como resuelto",
            "aria-label": isDone ? "Reabrir pendiente" : "Marcar pendiente como resuelto",
            "aria-pressed": String(isDone),
            onClick: async () => {
              const res = await tasksStore.toggleDone(task.id);
              if (res.ok && res.task) {
                showToast(
                  res.task.status === "done" ? "Pendiente marcado como resuelto" : "Pendiente reabierto"
                );
              }
            },
          },
          [isDone ? svgIcon("check", 11) : null]
        ),
        el("div", { className: "ct-card-main" }, [
          el("div", { className: "ct-card-top" }, [
            el("span", { className: "ct-card-title", text: task.title }),
            el("span", {
              className: `ct-due-pill tone-${due.tone}`,
              text: due.label,
            }),
          ]),
          task.note && el("p", { className: "ct-card-note", text: task.note }),
          el("div", { className: "ct-card-foot" }, [
            hasPatient
              ? el("span", {
                  className: "ct-patient-chip phi",
                  text: [task.patientName, task.rutFormatted].filter(Boolean).join(" · "),
                })
              : el("span", { className: "ct-patient-chip is-general", text: "General" }),
            el("div", { className: "ct-card-actions" }, [
              canJump &&
                el("button", {
                  className: "ct-mini-btn",
                  type: "button",
                  dataset: { ctJumpBtn: "1" },
                  title: "Abrir historial del paciente en el panel",
                  iconText: ["history", "Ficha", 11],
                  onClick: () => {
                    close();
                    onOpenPatient(task);
                  },
                }),
              el(
                "button",
                {
                  className: "ct-mini-btn is-danger",
                  type: "button",
                  title: "Eliminar pendiente definitivamente",
                  "aria-label": "Eliminar pendiente",
                  onClick: async () => {
                    const res = await tasksStore.remove(task.id);
                    if (res.ok) showToast("Pendiente eliminado");
                  },
                },
                [svgIcon("trash", 11)]
              ),
            ]),
          ]),
        ]),
      ]
    );
  }

  function render() {
    if (!modalEl || !shell.isOpen()) return;
    const acc = getAccountStatus();
    const unlocked = acc.phase === "ready" && tasksStore.isAvailable();
    const syncState = tasksStore.getSyncStatus();
    const activeAtt = getActiveAttention();

    const header = el("div", { className: "order-modal-bar" }, [
      el("button", {
        type: "button",
        className: "pdf-btn back-nav-btn",
        "aria-label": "Volver",
        iconText: ["arrowLeft", "Volver", 12],
        onClick: () => close(),
      }),
      el("div", { className: "order-modal-title-wrap" }, [
        el("h2", { className: "order-modal-title", text: "Pendientes clínicos" }),
        el("span", {
          className: "order-modal-patient",
          text: unlocked
            ? `Cifrado E2EE · ${acc.email || "Firebase"}`
            : "0 PHI en claro · Cuenta Firebase",
        }),
      ]),
      unlocked &&
        el(
          "button",
          {
            type: "button",
            className: "pdf-btn",
            disabled: syncState.syncing,
            title: "Sincronizar pendientes cifrados con Firebase",
            "aria-label": "Sincronizar pendientes con Firebase",
            onClick: () => void handleManualSync(),
          },
          [svgIcon("refresh", 12)]
        ),
    ]);

    if (!unlocked) {
      const body = el("div", { className: "order-modal-body ct-body" }, [
        el("div", { className: "ct-locked-card" }, [
          el("div", { className: "ct-locked-icon", "aria-hidden": "true" }, [svgIcon("lock", 20)]),
          el("h3", { className: "ct-locked-title", text: "Requiere cuenta Firebase desbloqueada" }),
          el("p", { className: "ct-locked-copy", text: accountLockMessage(acc.phase) }),
          el("div", { className: "ct-locked-badge" }, [
            svgIcon("shield", 12),
            el("span", { text: "AES-256-GCM en el navegador · nunca se guarda PHI en claro" }),
          ]),
          el("button", {
            type: "button",
            className: "pdf-btn primary ct-unlock-btn",
            dataset: { openAccountBtn: "1" },
            text: acc.phase === "locked" ? "Desbloquear cuenta Firebase" : "Abrir Cuenta y sincronización",
            onClick: () => {
              close();
              onOpenAccount();
            },
          }),
        ]),
      ]);
      modalEl.replaceChildren(header, body);
      return;
    }

    const summary = tasksStore.getSummary();
    const activePatientTasks = activeAtt ? tasksStore.listForPatient(activeAtt) : [];
    const visibleTasks = tasksStore.list({
      status: filterTab,
      att: onlyActivePatient && activeAtt ? activeAtt : null,
    });

    const titleInput = /** @type {HTMLInputElement} */ (
      el("input", {
        type: "text",
        className: "ct-input",
        placeholder: "Ej.: Revisar biopsia / TAC / Exalab…",
        "aria-label": "Descripción del pendiente clínico",
        dataset: { ctTitleInput: "1" },
        onInput: (/** @type {Event} */ e) => {
          draftTitle = String(/** @type {HTMLInputElement} */ (e.target).value || "");
        },
        onKeydown: (/** @type {KeyboardEvent} */ e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void handleSave();
          }
        },
      })
    );
    titleInput.value = draftTitle;

    const noteInput = /** @type {HTMLInputElement} */ (
      el("input", {
        type: "text",
        className: "ct-input ct-input-note",
        placeholder: "Nota breve opcional (cifrada E2EE)…",
        "aria-label": "Nota adicional del pendiente",
        onInput: (/** @type {Event} */ e) => {
          draftNote = String(/** @type {HTMLInputElement} */ (e.target).value || "");
        },
      })
    );
    noteInput.value = draftNote;

    const dateInput = /** @type {HTMLInputElement} */ (
      el("input", {
        type: "date",
        className: "ct-date-input",
        "aria-label": "Fecha límite de revisión",
        onInput: (/** @type {Event} */ e) => {
          draftDueInput = String(/** @type {HTMLInputElement} */ (e.target).value || "");
          draftDueDays = null;
        },
      })
    );
    dateInput.value = draftDueInput;

    const composer = el("section", { className: "ct-composer", "aria-label": "Nuevo pendiente clínico" }, [
      el("div", { className: "ct-composer-target" }, [
        draftPatient
          ? el("span", { className: "ct-target-pill phi" }, [
              el("span", {
                className: "ct-target-text",
                text: [draftPatient.patientName, draftPatient.rutFormatted].filter(Boolean).join(" · "),
              }),
              el(
                "button",
                {
                  type: "button",
                  className: "ct-target-clear",
                  title: "Desvincular paciente (tarea general)",
                  "aria-label": "Desvincular paciente",
                  onClick: () => {
                    draftPatient = null;
                    render();
                  },
                },
                [svgIcon("close", 10)]
              ),
            ])
          : el("div", { className: "ct-target-empty-row" }, [
              el("span", { className: "ct-target-muted", text: "Pendiente general (sin paciente)" }),
              activeAtt &&
                el("button", {
                  type: "button",
                  className: "ct-link-patient-btn",
                  text: "Vincular paciente actual",
                  onClick: () => {
                    seedPatientFrom(activeAtt);
                    render();
                  },
                }),
            ]),
      ]),
      el(
        "div",
        { className: "ct-presets-row" },
        CLINICAL_TASK_PRESETS.map((preset) =>
          el("button", {
            type: "button",
            className: `ct-chip${draftTitle === preset ? " is-active" : ""}`,
            text: preset,
            onClick: () => {
              draftTitle = preset;
              render();
              const input = modalEl?.querySelector("[data-ct-title-input]");
              if (input && typeof /** @type {HTMLInputElement} */ (input).focus === "function") {
                /** @type {HTMLInputElement} */ (input).focus();
              }
            },
          })
        )
      ),
      titleInput,
      noteInput,
      el("div", { className: "ct-due-row" }, [
        el("div", { className: "ct-due-chips" }, [
          ...CLINICAL_TASK_DUE_PRESETS.map((preset) =>
            el("button", {
              type: "button",
              className: `ct-chip${draftDueDays === preset.days ? " is-active" : ""}`,
              text: preset.label,
              onClick: () => {
                draftDueDays = preset.days;
                draftDueInput = formatDueDateInput(computeDueTimestampFromDays(preset.days, now()));
                render();
              },
            })
          ),
          el("button", {
            type: "button",
            className: `ct-chip${draftDueInput === "" ? " is-active" : ""}`,
            text: "Sin fecha",
            onClick: () => {
              draftDueDays = null;
              draftDueInput = "";
              render();
            },
          }),
        ]),
        el("div", { className: "ct-submit-row" }, [
          dateInput,
          el("button", {
            type: "button",
            className: "pdf-btn primary ct-save-btn",
            disabled: saving,
            dataset: { ctSaveBtn: "1" },
            iconText: ["plus", saving ? "Guardando…" : "Guardar", 11],
            onClick: () => void handleSave(),
          }),
        ]),
      ]),
    ]);

    const filterRow = el("div", { className: "ct-filter-bar" }, [
      el("div", { className: "ct-tabs", role: "tablist", "aria-label": "Filtrar pendientes" }, [
        el("button", {
          type: "button",
          role: "tab",
          className: `ct-tab${filterTab === "open" ? " is-active" : ""}`,
          "aria-selected": String(filterTab === "open"),
          text: `Abiertos (${summary.openCount})`,
          onClick: () => {
            filterTab = "open";
            render();
          },
        }),
        el("button", {
          type: "button",
          role: "tab",
          className: `ct-tab${filterTab === "urgent" ? " is-active" : ""}${summary.urgentCount > 0 ? " has-urgent" : ""}`,
          "aria-selected": String(filterTab === "urgent"),
          text: `Hoy / Venc. (${summary.urgentCount})`,
          onClick: () => {
            filterTab = "urgent";
            render();
          },
        }),
        el("button", {
          type: "button",
          role: "tab",
          className: `ct-tab${filterTab === "done" ? " is-active" : ""}`,
          "aria-selected": String(filterTab === "done"),
          text: `Cerrados (${summary.doneCount})`,
          onClick: () => {
            filterTab = "done";
            render();
          },
        }),
      ]),
      activeAtt &&
        activePatientTasks.length > 0 &&
        el("button", {
          type: "button",
          className: `ct-chip ct-scope-toggle${onlyActivePatient ? " is-active" : ""}`,
          "aria-pressed": String(onlyActivePatient),
          text: `Solo paciente (${activePatientTasks.length})`,
          onClick: () => {
            onlyActivePatient = !onlyActivePatient;
            render();
          },
        }),
    ]);

    const syncBanner = syncState.lastSyncError
      ? el("div", { className: "ct-sync-warn", text: syncState.lastSyncError })
      : null;

    const listEl = el(
      "div",
      { className: "ct-list" },
      visibleTasks.length > 0
        ? visibleTasks.map((task) => buildTaskCard(task))
        : [
            el("div", {
              className: "ct-empty",
              text:
                filterTab === "done"
                  ? "Aún no tienes pendientes cerrados."
                  : filterTab === "urgent"
                    ? "Sin pendientes vencidos ni programados para hoy."
                    : "Sin pendientes abiertos. Agrega una revisión arriba para no perderla de vista.",
            }),
          ]
    );

    const body = el("div", { className: "order-modal-body ct-body" }, [
      composer,
      syncBanner,
      filterRow,
      listEl,
    ]);
    modalEl.replaceChildren(header, body);
  }

  /** @param {Attention | null} [att] */
  function open(att = null) {
    if (!modalEl) return;
    const targetAtt = att || getActiveAttention();
    seedPatientFrom(targetAtt);
    resetDraftForm();
    onlyActivePatient = false;
    filterTab = "open";
    shell.show();
    render();
    if (tasksStore.isAvailable() && !tasksStore.isLoaded()) {
      tasksStore.load().then(() => tasksStore.sync()).catch(() => {});
    }
  }

  function close() {
    shell.hide();
  }

  tasksStore.subscribe(() => {
    if (shell.isOpen()) render();
  });

  return {
    open,
    close,
    isOpen: () => shell.isOpen(),
    refreshIfOpen: () => {
      if (shell.isOpen()) render();
    },
  };
}
