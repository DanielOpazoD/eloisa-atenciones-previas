/**
 * Assisted Anamnesis Editor & Direct Save Modal for Eloísa v4.0.
 *
 * Clinical safety guarantees:
 *  - Opens ONLY for the logged-in clinician's own open encounters (`Estado === 1`).
 *  - Always fetches the live Eloísa record and fresh `TimeStamp` before allowing edits.
 *  - Never overwrites existing Eloísa prose silently when receiving a draft from Asistente IA.
 *  - Protects unsaved prose on HTTP 409 / concurrency conflicts with 1-click copy & reload.
 *  - Strictly XSS-safe (`textContent` / DOM nodes only) and zero direct browser extension APIs.
 */
import { el, svgIcon, copyTextToClipboard, createFocusRestorer } from "./dom.js";
import {
  createClinicalSnippetsStore,
  attachSlashSnippetPicker,
  buildSnippetManagerDrawer,
} from "./snippet-picker.js";

/** @import { Attention, SanitizedSession } from "../lib/clinical/types.js" */

/**
 * @typedef {{
 *   id: number,
 *   idCita?: number,
 *   motivoConsulta?: string,
 *   historiaEnfermedad?: string,
 *   timeStamp?: string,
 *   [key: string]: unknown,
 * }} EditableAnamnesisRecord
 * @typedef {{ ok?: boolean, code?: string, error?: string, record?: EditableAnamnesisRecord }} AnamnesisBridgeResponse
 *
 * @param {{
 *   modalEl: HTMLElement,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   callBridge: (msg: Record<string, unknown>) => Promise<AnamnesisBridgeResponse | null | undefined>,
 *   snippetsStore?: ReturnType<typeof createClinicalSnippetsStore> | null,
 *   onSaved?: (payload: { att: Attention | null, record: EditableAnamnesisRecord, motivo: string, historia: string }) => void,
 *   onSessionLost?: (msg?: string) => void,
 *   copyText?: (text: string) => Promise<boolean>,
 *   showToast?: (msg: string) => void,
 * }} opts
 */
export function createAnamnesisEditorModal({
  modalEl,
  clinical,
  callBridge,
  snippetsStore = null,
  onSaved = () => {},
  onSessionLost = () => {},
  copyText = copyTextToClipboard,
  showToast = () => {},
}) {
  const { ACTIONS, ERROR_CODES } = clinical;
  const snippets = snippetsStore || createClinicalSnippetsStore();

  const focusRestorer = createFocusRestorer();
  let openFlag = false;
  /** @type {Attention | null} */
  let currentAtt = null;
  /** @type {SanitizedSession | null} */
  let currentSession = null;
  /** @type {EditableAnamnesisRecord | null} */
  let liveRecord = null;
  let motivoDraft = "";
  let historiaDraft = "";
  let pendingAiDraft = "";
  let autoAppliedFromAi = false;
  let draftSourceLabel = "";
  let snippetsDrawerOpen = false;
  /** @type {ReturnType<typeof attachSlashSnippetPicker> | null} */
  let activeSnippetPicker = null;

  let loading = false;
  let saving = false;
  let conflict = false;
  let errorMsg = "";
  let savedNotice = "";
  let loadSeq = 0;

  function isDirty() {
    if (!liveRecord) return false;
    return (
      motivoDraft.trim() !== String(liveRecord.motivoConsulta || "").trim() ||
      historiaDraft.trim() !== String(liveRecord.historiaEnfermedad || "").trim()
    );
  }

  function formatNowHm() {
    const now = new Date();
    const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
    return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  }

  async function loadLiveAttention({ incomingDraft = "" } = {}) {
    if (!currentAtt) return;
    const seq = ++loadSeq;
    loading = true;
    conflict = false;
    errorMsg = "";
    savedNotice = "";
    render();

    try {
      const res = await callBridge({
        action: ACTIONS.FETCH_OPEN_ATTENTION_FOR_EDIT,
        attentionId: currentAtt.id > 0 ? currentAtt.id : 0,
        idCita: currentAtt.idCita || 0,
      });

      if (!openFlag || seq !== loadSeq) return;

      if (!res || !res.ok) {
        if (res && res.code === ERROR_CODES.ABORTED) return;
        if (clinical.isSessionLost(res)) {
          close();
          onSessionLost(res?.error);
          return;
        }
        liveRecord = null;
        errorMsg =
          (res && res.error) ||
          "No fue posible cargar la atención abierta desde Eloísa.";
        return;
      }

      liveRecord = res.record || null;
      motivoDraft = String(liveRecord?.motivoConsulta || "");
      historiaDraft = String(liveRecord?.historiaEnfermedad || "");
      autoAppliedFromAi = false;
      pendingAiDraft = "";

      const cleanIncoming = clinical.stripMarkdownForClinicalNote(incomingDraft);
      if (cleanIncoming) {
        if (!historiaDraft.trim()) {
          historiaDraft = cleanIncoming;
          autoAppliedFromAi = true;
        } else {
          pendingAiDraft = cleanIncoming;
        }
      }
    } catch (err) {
      if (!openFlag || seq !== loadSeq) return;
      liveRecord = null;
      errorMsg = `Error al consultar Eloísa: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      if (openFlag && seq === loadSeq) {
        loading = false;
        render();
      }
    }
  }

  async function handleSave() {
    if (saving || loading || !liveRecord) return;
    const motivoTrim = motivoDraft.trim();
    const historiaTrim = historiaDraft.trim();
    if (!motivoTrim && !historiaTrim) {
      errorMsg = "Escribe al menos el motivo de consulta o la historia clínica antes de guardar.";
      render();
      return;
    }

    saving = true;
    errorMsg = "";
    conflict = false;
    savedNotice = "";
    render();

    try {
      const res = await callBridge({
        action: ACTIONS.SAVE_ANAMNESIS,
        record: liveRecord,
        motivoConsulta: motivoTrim,
        historiaEnfermedad: historiaTrim,
      });

      if (!openFlag) return;

      if (!res || !res.ok) {
        if (clinical.isSessionLost(res)) {
          close();
          onSessionLost(res?.error);
          return;
        }
        if (res && res.code === ERROR_CODES.WRITE_CONFLICT) {
          conflict = true;
          errorMsg =
            res.error ||
            "La atención cambió en otra pestaña o ya fue cerrada en Eloísa. Recarga la versión actual antes de guardar.";
          return;
        }
        errorMsg = (res && res.error) || "No se pudo guardar la anamnesis en Eloísa.";
        return;
      }

      liveRecord = res.record || {
        ...liveRecord,
        motivoConsulta: motivoTrim,
        historiaEnfermedad: historiaTrim,
      };
      motivoDraft = String(liveRecord.motivoConsulta ?? motivoTrim);
      historiaDraft = String(liveRecord.historiaEnfermedad ?? historiaTrim);
      autoAppliedFromAi = false;
      pendingAiDraft = "";
      savedNotice = `Guardado en Eloísa (${formatNowHm()})`;

      onSaved({
        att: currentAtt,
        record: liveRecord,
        motivo: motivoDraft,
        historia: historiaDraft,
      });
      showToast("Anamnesis guardada en Eloísa");
    } catch (err) {
      if (!openFlag) return;
      errorMsg = `Error inesperado al guardar: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      if (openFlag) {
        saving = false;
        render();
      }
    }
  }

  /** @param {KeyboardEvent} e */
  function handleShortcutKeydown(e) {
    if ((e.metaKey || e.ctrlKey) && String(e.key || "").toLowerCase() === "s") {
      e.preventDefault();
      handleSave();
    }
  }

  function render() {
    if (!openFlag || !modalEl) return;
    if (activeSnippetPicker) {
      activeSnippetPicker.destroy();
      activeSnippetPicker = null;
    }

    const patientLabel = currentAtt?.patientName
      ? clinical.formatShortPatientName(currentAtt.patientName)
      : "Paciente";

    // 1. Header bar
    const headerBar = el("div", { className: "order-modal-bar" }, [
      el("button", {
        className: "pdf-btn back-nav-btn",
        type: "button",
        title: "Volver a la vista anterior (Esc)",
        "aria-label": "Volver desde editor de anamnesis",
        iconText: ["arrowLeft", "Volver"],
        onClick: () => close(),
      }),
      el("div", { className: "order-modal-title-wrap" }, [
        el("span", { className: "order-modal-icon" }, [svgIcon("edit", 13)]),
        el("span", { className: "order-modal-title phi" }, [
          "Anamnesis · ",
          el("span", { className: "pii", text: patientLabel }),
        ]),
        el("span", {
          className: `order-count-pill${liveRecord ? " is-active" : ""}`,
          text: loading ? "Cargando…" : liveRecord ? "Abierta" : "Sin conexión",
        }),
      ]),
    ]);

    // 2. Body
    const bodyNodes = [];

    // Live patient & safety banner
    const metaSubParts = [
      currentAtt?.rutFormatted ? `RUN ${currentAtt.rutFormatted}` : "",
      currentAtt?.fechaDisplay || "",
      liveRecord?.id ? `Atención #${liveRecord.id}` : "",
    ].filter(Boolean);

    bodyNodes.push(
      el("div", { className: "anam-safety-bar" }, [
        el("div", { className: "anam-safety-main" }, [
          el("div", {
            className: "anam-safety-title phi pii",
            text: currentAtt?.patientName || "Atención abierta",
          }),
          el("div", {
            className: "anam-safety-sub phi pii",
            text: metaSubParts.join(" · "),
          }),
        ]),
        el("button", {
          className: "ai-mini-btn",
          type: "button",
          disabled: loading || saving,
          dataset: { anamAction: "reload" },
          title: "Recargar texto actual y token TimeStamp desde Eloísa",
          iconText: ["refresh", "Recargar", 11],
          onClick: () => loadLiveAttention(),
        }),
      ])
    );

    if (loading) {
      bodyNodes.push(
        el("div", { className: "anam-loading-card" }, [
          el("span", { className: "spinner" }),
          el("span", { text: "Leyendo anamnesis actual y control de concurrencia desde Eloísa…" }),
        ])
      );
    }

    if (errorMsg) {
      const errorActions = [];
      if (conflict) {
        errorActions.push(
          el("button", {
            className: "ai-mini-btn",
            type: "button",
            dataset: { anamAction: "copy-unsaved" },
            iconText: ["copy", "Copiar mi borrador"],
            onClick: async () => {
              const combined = [
                motivoDraft.trim() ? `Motivo de consulta: ${motivoDraft.trim()}` : "",
                historiaDraft.trim(),
              ]
                .filter(Boolean)
                .join("\n\n");
              await copyText(combined);
              showToast("Borrador local copiado al portapapeles");
            },
          }),
          el("button", {
            className: "ai-mini-btn",
            type: "button",
            dataset: { anamAction: "reload-conflict" },
            iconText: ["refresh", "Recargar versión actual de Eloísa", 11],
            onClick: () => loadLiveAttention(),
          })
        );
      }
      bodyNodes.push(
        el(
          "div",
          {
            className: `ai-status-msg error${conflict ? " anam-conflict-box" : ""}`,
            dataset: { anamError: conflict ? "conflict" : "generic" },
          },
          [
            el("div", { text: errorMsg }),
            errorActions.length
              ? el("div", { className: "anam-inline-actions" }, errorActions)
              : null,
          ]
        )
      );
    }

    if (savedNotice) {
      bodyNodes.push(
        el("div", {
          className: "ai-status-msg ok",
          dataset: { anamStatus: "saved" },
          iconText: ["check", savedNotice],
        })
      );
    }

    if (!loading && liveRecord) {
      if (pendingAiDraft) {
        const previewText =
          pendingAiDraft.length > 260 ? `${pendingAiDraft.slice(0, 260)}…` : pendingAiDraft;
        bodyNodes.push(
          el(
            "section",
            {
              className: "anam-draft-banner",
              dataset: { anamDraftBanner: "pending" },
            },
            [
              el("div", {
                className: "anam-draft-title",
                iconText: ["spark", `Borrador recibido de ${draftSourceLabel || "Asistente IA"} (Eloísa ya tiene texto guardado)`],
              }),
              el("div", { className: "anam-draft-preview", text: previewText }),
              el("div", { className: "anam-inline-actions" }, [
                el("button", {
                  className: "ai-mini-btn",
                  type: "button",
                  dataset: { anamAction: "draft-append" },
                  iconText: ["plus", "Agregar al final", 11],
                  onClick: () => {
                    historiaDraft = clinical.mergeDraftIntoAnamnesis(
                      historiaDraft,
                      pendingAiDraft,
                      "append"
                    );
                    pendingAiDraft = "";
                    render();
                  },
                }),
                el("button", {
                  className: "ai-mini-btn",
                  type: "button",
                  dataset: { anamAction: "draft-replace" },
                  iconText: ["swap", "Reemplazar texto", 11],
                  onClick: () => {
                    historiaDraft = clinical.mergeDraftIntoAnamnesis(
                      historiaDraft,
                      pendingAiDraft,
                      "replace"
                    );
                    pendingAiDraft = "";
                    render();
                  },
                }),
                el("button", {
                  className: "ai-mini-btn danger",
                  type: "button",
                  dataset: { anamAction: "draft-dismiss" },
                  text: "Descartar",
                  onClick: () => {
                    pendingAiDraft = "";
                    render();
                  },
                }),
              ]),
            ]
          )
        );
      } else if (autoAppliedFromAi) {
        bodyNodes.push(
          el("div", { className: "anam-draft-applied", dataset: { anamDraftBanner: "applied" } }, [
            el("span", {
              iconText: ["spark", `Borrador de ${draftSourceLabel || "Asistente IA"} precargado (revisa y edita antes de guardar).`],
            }),
            el("button", {
              className: "ai-mini-btn",
              type: "button",
              dataset: { anamAction: "draft-undo" },
              iconText: ["undo", "Deshacer", 11],
              onClick: () => {
                historiaDraft = String(liveRecord?.historiaEnfermedad || "");
                autoAppliedFromAi = false;
                render();
              },
            }),
          ])
        );
      }

      const motivoInput = el("input", {
        className: "ai-input anam-motivo-input",
        type: "text",
        maxlength: "250",
        placeholder: "Ej: Control crónico HTA / DM2, revisión de exámenes…",
        dataset: { anamInput: "motivo" },
        value: motivoDraft,
        onInput: (/** @type {Event} */ e) => {
          motivoDraft = /** @type {HTMLInputElement} */ (e.target).value;
          savedNotice = "";
        },
        onKeydown: handleShortcutKeydown,
      });
      /** @type {HTMLInputElement} */ (motivoInput).value = motivoDraft;

      const charCounter = el("span", {
        className: "anam-char-count",
        text: `${historiaDraft.length} car.`,
      });

      const historiaArea = el("textarea", {
        className: "ai-textarea anam-historia-textarea",
        rows: "11",
        placeholder: "Escribe o pega aquí la anamnesis / evolución clínica… (escribe / para plantillas)",
        dataset: { anamInput: "historia" },
        value: historiaDraft,
        onInput: (/** @type {Event} */ e) => {
          historiaDraft = /** @type {HTMLTextAreaElement} */ (e.target).value;
          savedNotice = "";
          charCounter.textContent = `${historiaDraft.length} car.`;
        },
        onKeydown: handleShortcutKeydown,
      });
      /** @type {HTMLTextAreaElement} */ (historiaArea).value = historiaDraft;

      const getSnippetContext = () =>
        typeof clinical.buildSnippetContextFromAttention === "function"
          ? clinical.buildSnippetContextFromAttention(currentAtt)
          : {};

      const snippetToggleBtn = el("button", {
        className: `ai-mini-btn snippet-toggle-btn${snippetsDrawerOpen ? " is-active" : ""}`,
        type: "button",
        "aria-pressed": String(snippetsDrawerOpen),
        dataset: { anamAction: "toggle-snippets" },
        title: "Insertar o administrar plantillas rápidas (también disponibles escribiendo /)",
        iconText: ["zap", "Plantillas /", 10],
        onClick: () => {
          snippetsDrawerOpen = !snippetsDrawerOpen;
          render();
        },
      });

      const snippetDrawerNode = snippetsDrawerOpen
        ? buildSnippetManagerDrawer({
            snippetsStore: snippets,
            getContext: getSnippetContext,
            onInsertText: (expanded) => {
              historiaDraft = clinical.mergeDraftIntoAnamnesis(historiaDraft, expanded, "append");
              savedNotice = "";
              snippetsDrawerOpen = false;
              render();
            },
            onClose: () => {
              snippetsDrawerOpen = false;
              render();
            },
            showToast,
          })
        : null;

      bodyNodes.push(
        el("section", { className: "ai-card anam-form-card" }, [
          el("label", { className: "ai-field" }, [
            el("span", { text: "Motivo de consulta" }),
            motivoInput,
          ]),
          el("div", { className: "ai-field" }, [
            el("div", { className: "anam-label-row" }, [
              el("span", { text: "Historia de la enfermedad actual / Evolución" }),
              el("div", { className: "anam-label-meta" }, [snippetToggleBtn, charCounter]),
            ]),
            snippetDrawerNode,
            el("div", { className: "snippet-field-wrap" }, [historiaArea]),
          ]),
          el("div", { className: "anam-footer-bar" }, [
            el("span", {
              className: "anam-footer-hint",
              text: "Guarda directo en Eloísa sin cerrar la atención · Ctrl/Cmd+S",
            }),
            el("div", { className: "anam-footer-actions" }, [
              el("button", {
                className: "ai-mini-btn",
                type: "button",
                disabled: saving,
                dataset: { anamAction: "cancel" },
                text: isDirty() ? "Descartar" : "Cerrar",
                onClick: () => close(),
              }),
              el(
                "button",
                {
                  className: "ai-run-btn anam-save-btn",
                  type: "button",
                  disabled: saving || loading,
                  dataset: { anamAction: "save" },
                  onClick: () => handleSave(),
                },
                [
                  svgIcon("edit", 13),
                  el("span", { text: saving ? "Guardando en Eloísa…" : "Guardar en Eloísa" }),
                ]
              ),
            ]),
          ]),
        ])
      );
      activeSnippetPicker = attachSlashSnippetPicker({
        textarea: /** @type {HTMLTextAreaElement} */ (historiaArea),
        getSnippets: () => snippets.getAll(),
        getContext: getSnippetContext,
        onValueApplied: (nextVal) => {
          historiaDraft = nextVal;
          savedNotice = "";
          charCounter.textContent = `${historiaDraft.length} car.`;
        },
      });
    }

    modalEl.replaceChildren(
      headerBar,
      el("div", { className: "ai-modal-body anam-modal-body" }, bodyNodes)
    );
  }

  /**
   * @param {Attention | null | undefined} att
   * @param {SanitizedSession | null} [session]
   * @param {{ draftText?: string, draftSourceLabel?: string }} [options]
   */
  async function open(att, session = null, options = {}) {
    if (!att || !modalEl) return false;
    if (!clinical.canEditAttentionAnamnesis(att, session)) {
      showToast("Solo puedes editar la anamnesis en tus propias atenciones abiertas.");
      return false;
    }

    if (!openFlag) focusRestorer.capture();
    currentAtt = att;
    currentSession = session;
    liveRecord = null;
    motivoDraft = "";
    historiaDraft = "";
    pendingAiDraft = "";
    autoAppliedFromAi = false;
    draftSourceLabel = options.draftSourceLabel || "Asistente IA";
    conflict = false;
    errorMsg = "";
    savedNotice = "";
    saving = false;
    snippetsDrawerOpen = false;
    openFlag = true;
    modalEl.classList.remove("hidden");
    void snippets.load();

    await loadLiveAttention({ incomingDraft: options.draftText || "" });
    return true;
  }

  function close() {
    const wasOpen = openFlag;
    openFlag = false;
    loading = false;
    saving = false;
    snippetsDrawerOpen = false;
    if (activeSnippetPicker) {
      activeSnippetPicker.destroy();
      activeSnippetPicker = null;
    }
    loadSeq += 1;
    if (modalEl) {
      modalEl.classList.add("hidden");
      modalEl.replaceChildren();
    }
    if (wasOpen) focusRestorer.restore();
  }

  function isOpen() {
    return openFlag;
  }

  return {
    open,
    close,
    isOpen,
    getLiveRecord: () => liveRecord,
  };
}
