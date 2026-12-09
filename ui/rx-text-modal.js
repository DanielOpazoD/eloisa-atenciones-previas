/**
 * Quick Prescription Text Dialog (zero-PDF instant lookup + 1-click simplified copy).
 * Strictly XSS-safe (`el`, `svgIcon`, `textContent` only; zero `innerHTML`,
 * zero direct extension API calls, zero direct store mutations).
 */
import { el, svgIcon, createFocusRestorer } from "./dom.js";

/**
 * @import { Attention, EmittedDocument, Prescription } from "../lib/clinical/types.js"
 * @typedef {typeof import("../lib/clinical/index.js")} ClinicalDomainApi
 */

/**
 * @param {{
 *   modalEl: HTMLElement | null,
 *   clinical: ClinicalDomainApi,
 *   onCopy: (text: string, toastMsg: string) => void | Promise<void>,
 *   onPrintPdf?: (docs: EmittedDocument[]) => void,
 *   onOpenSchedule?: ((att: Attention) => void) | null,
 *   getLatestAttention?: ((attId: number) => Attention | null | undefined) | null,
 * }} opts
 */
export function createRxTextModal({
  modalEl,
  clinical,
  onCopy,
  onPrintPdf = () => {},
  onOpenSchedule = null,
  getLatestAttention = null,
}) {
  const focusRestorer = createFocusRestorer();
  let openFlag = false;
  /** @type {Attention | null} */
  let currentAtt = null;
  /** @type {EmittedDocument[]} */
  let currentPdfDocs = [];
  /** @type {"inline" | "list"} */
  let copyMode = "inline";

  function isOpen() {
    return openFlag && Boolean(modalEl && !modalEl.classList.contains("hidden"));
  }

  function close() {
    const wasOpen = openFlag;
    openFlag = false;
    currentAtt = null;
    currentPdfDocs = [];
    if (modalEl) {
      modalEl.classList.add("hidden");
      modalEl.replaceChildren();
    }
    if (wasOpen) focusRestorer.restore();
  }

  /**
   * @param {Attention | null | undefined} att
   * @param {EmittedDocument[] | null | undefined} explicitDocs
   * @returns {EmittedDocument[]}
   */
  function resolvePdfDocs(att, explicitDocs) {
    if (Array.isArray(explicitDocs) && explicitDocs.length > 0) {
      return explicitDocs;
    }
    if (!att || typeof clinical?.getEmittedDocuments !== "function") return [];
    return clinical.getEmittedDocuments(att).filter((d) => d.kind === "receta");
  }

  /** @param {Attention} att */
  function buildMedGroups(att) {
    const presc = Array.isArray(att?.prescripciones) ? att.prescripciones : [];
    const recetas = Array.isArray(att?.recetas) ? att.recetas : [];
    const tx = Array.isArray(att?.tratamientoPaciente) ? att.tratamientoPaciente : [];

    const recetaById = new Map();
    for (const r of recetas) {
      if (r && r.id > 0) recetaById.set(Number(r.id), r);
    }

    const active = presc.filter((p) => !p?.suspendido);
    const suspended = presc.filter((p) => p?.suspendido);

    // Group active prescriptions by recipe only when > 1 distinct recipe exists
    /** @type {Array<{ title: string, meta: string, items: Prescription[] }>} */
    const groups = [];
    if (recetas.length > 1 && active.length > 0) {
      const buckets = new Map();
      for (const p of active) {
        const rid = Number(p.idReceta || 0);
        const key = rid > 0 ? `R:${rid}` : "R:other";
        if (!buckets.has(key)) buckets.set(key, { rid, items: [] });
        buckets.get(key).items.push(p);
      }
      for (const bucket of buckets.values()) {
        const r = bucket.rid > 0 ? recetaById.get(bucket.rid) : null;
        const tipo = r?.tipo || (r?.esExterna ? "Receta externa" : "Receta");
        const metaParts = [];
        const estado = r ? clinical.sanitizeRecetaEstado(r.estado) : "";
        if (estado) metaParts.push(estado);
        if (r?.fechaProximoDespacho) metaParts.push(`Próx. despacho: ${r.fechaProximoDespacho}`);
        groups.push({
          title: /^receta/i.test(tipo) ? tipo : `Receta ${tipo}`,
          meta: metaParts.join(" · "),
          items: bucket.items,
        });
      }
    } else if (active.length > 0) {
      groups.push({ title: "", meta: "", items: active });
    }

    return { groups, suspended, tx, recetas };
  }

  function render() {
    if (!openFlag || !modalEl || !currentAtt) return;
    const att =
      (typeof getLatestAttention === "function" && currentAtt.id > 0
        ? getLatestAttention(currentAtt.id)
        : null) || currentAtt;
    currentAtt = att;

    const pdfDocs = resolvePdfDocs(att, currentPdfDocs);
    const cleanName =
      (typeof clinical?.formatOrderPatientName === "function" &&
        clinical.formatOrderPatientName(att.patientName)) ||
      att.patientName ||
      "Paciente";
    const compactDate =
      (typeof clinical?.formatCompactDateTime === "function" &&
        att.fechaRaw &&
        clinical.formatCompactDateTime(att.fechaRaw)) ||
      att.fechaDisplay ||
      "";

    const { groups, suspended, tx, recetas } = buildMedGroups(att);
    const simplifiedText = clinical.buildSimplifiedPrescriptionText(att, { mode: copyMode });
    const hasActiveMeds = groups.some((g) => g.items.length > 0) || tx.length > 0;
    const hasAnyContent = hasActiveMeds || suspended.length > 0;

    // Header
    const header = el("div", { className: "rx-text-head" }, [
      el("button", {
        className: "rx-text-back-btn",
        type: "button",
        dataset: { rxAction: "close" },
        title: "Volver (Esc)",
        onClick: close,
        iconText: ["arrowLeft", "Volver"],
      }),
      el("div", { className: "rx-text-title-wrap" }, [
        el("div", { className: "rx-text-title", text: "Receta en texto" }),
        el("div", {
          className: "rx-text-sub phi",
          text: [cleanName, compactDate].filter(Boolean).join(" · "),
        }),
      ]),
      onOpenSchedule &&
        hasActiveMeds &&
        el(
          "button",
          {
            className: "rx-text-pdf-btn",
            type: "button",
            dataset: { rxAction: "open-schedule" },
            title: "Crear recetario gráfico de horarios en letra grande (Español / Rapa Nui)",
            onClick: () => {
              const targetAtt = att;
              close();
              onOpenSchedule(targetAtt);
            },
          },
          [svgIcon("sun", 12), el("span", { text: "Horarios" })]
        ),
      pdfDocs.length > 0 &&
        el(
          "button",
          {
            className: "rx-text-pdf-btn",
            type: "button",
            dataset: { rxAction: "open-pdf" },
            title: "Abrir e imprimir PDF oficial de Eloísa",
            onClick: () => {
              const docsToPrint = [...pdfDocs];
              close();
              onPrintPdf(docsToPrint);
            },
          },
          [svgIcon("printer", 12), el("span", { text: "PDF" })]
        ),
    ]);

    // Recipe metadata pills (type / HEARTS / next dispatch)
    const metaPills = [];
    for (const r of recetas) {
      if (!r) continue;
      if (r.tipo) metaPills.push(el("span", { className: "badge badge-teal", text: r.tipo }));
      else if (r.esExterna) metaPills.push(el("span", { className: "badge badge-blue", text: "Externa" }));
      if (r.esHearts) metaPills.push(el("span", { className: "badge badge-red", text: "HEARTS" }));
      if (r.fechaProximoDespacho) {
        metaPills.push(
          el("span", {
            className: "badge badge-slate",
            text: `Próx. despacho ${r.fechaProximoDespacho}`,
          })
        );
      }
    }

    const bodyNodes = [];
    if (metaPills.length > 0) {
      bodyNodes.push(el("div", { className: "rx-text-meta-strip" }, metaPills));
    }

    if (att.detailLoading && !hasAnyContent) {
      bodyNodes.push(
        el("div", { className: "rx-text-loading" }, [
          el("span", { className: "spinner spinner-xs" }),
          el("span", { text: "Cargando fármacos de la receta…" }),
        ])
      );
    } else if (!hasAnyContent) {
      bodyNodes.push(
        el("div", {
          className: "rx-text-empty",
          text: "Esta atención registra receta emitida, pero no incluye detalle de fármacos en texto. Puedes abrir el PDF oficial con el botón superior.",
        })
      );
    } else {
      // Readable active prescriptions
      for (const g of groups) {
        const listEl = el(
          "ul",
          { className: "rx-text-list" },
          g.items.map((p) => {
            const line = clinical.formatSimplifiedPrescription(p);
            const compact = clinical.formatCompactPrescription(p);
            return el("li", { className: "rx-text-row" }, [
              el("span", { className: "rx-text-row-main phi", text: line }),
              compact &&
                el("button", {
                  className: "rx-row-copy-btn",
                  type: "button",
                  title: `Copiar «${compact}»`,
                  text: "Copiar",
                  onClick: () => onCopy(compact, "Fármaco copiado"),
                }),
            ]);
          })
        );

        bodyNodes.push(
          el("div", { className: "rx-text-group" }, [
            g.title &&
              el("div", { className: "rx-text-group-head" }, [
                el("span", { className: "rx-text-group-title", text: g.title }),
                g.meta && el("span", { className: "rx-text-group-meta", text: g.meta }),
              ]),
            listEl,
          ])
        );
      }

      if (tx.length > 0) {
        bodyNodes.push(
          el("div", { className: "rx-text-group" }, [
            el("div", { className: "rx-text-group-head" }, [
              el("span", { className: "rx-text-group-title", text: "Tratamiento del paciente" }),
            ]),
            el(
              "ul",
              { className: "rx-text-list" },
              tx.map((item) =>
                el("li", { className: "rx-text-row" }, [
                  el("span", {
                    className: "rx-text-row-main phi",
                    text: [item.text, item.extra].filter(Boolean).join(": "),
                  }),
                ])
              )
            ),
          ])
        );
      }

      if (suspended.length > 0) {
        bodyNodes.push(
          el("div", { className: "rx-text-group is-suspended" }, [
            el("div", { className: "rx-text-group-head" }, [
              el("span", { className: "rx-text-group-title", text: "Suspendidos (no incluidos al copiar)" }),
            ]),
            el(
              "ul",
              { className: "rx-text-list" },
              suspended.map((p) =>
                el("li", { className: "rx-text-row is-suspended" }, [
                  el("span", {
                    className: "rx-text-row-main phi suspended",
                    text: clinical.formatSimplifiedPrescription(p),
                  }),
                  el("span", { className: "badge badge-red", text: "Suspendido" }),
                ])
              )
            ),
          ])
        );
      }

      // Simplified text copy preview box
      if (simplifiedText) {
        const previewArea = /** @type {HTMLTextAreaElement} */ (
          el("textarea", {
            className: "rx-simplified-preview phi",
            readonly: true,
            rows: copyMode === "list" ? Math.min(8, Math.max(3, simplifiedText.split("\n").length)) : 3,
            "aria-label": "Texto simplificado de la receta",
            dataset: { rxSimplifiedPreview: "1" },
          })
        );
        previewArea.value = simplifiedText;

        bodyNodes.push(
          el("div", { className: "rx-simplified-box" }, [
            el("div", { className: "rx-simplified-bar" }, [
              el("span", { className: "rx-simplified-label", text: "Texto simplificado" }),
              el("div", { className: "segmented rx-mode-seg", role: "group", "aria-label": "Formato de copia" }, [
                el("button", {
                  className: `seg-btn${copyMode === "inline" ? " active" : ""}`,
                  type: "button",
                  dataset: { rxMode: "inline" },
                  "aria-pressed": String(copyMode === "inline"),
                  text: "1 línea",
                  onClick: () => {
                    if (copyMode === "inline") return;
                    copyMode = "inline";
                    render();
                  },
                }),
                el("button", {
                  className: `seg-btn${copyMode === "list" ? " active" : ""}`,
                  type: "button",
                  dataset: { rxMode: "list" },
                  "aria-pressed": String(copyMode === "list"),
                  text: "Lista",
                  onClick: () => {
                    if (copyMode === "list") return;
                    copyMode = "list";
                    render();
                  },
                }),
              ]),
            ]),
            previewArea,
          ])
        );
      }
    }

    // Footer primary copy action
    const footer = el("div", { className: "rx-text-footer" }, [
      el(
        "button",
        {
          className: "primary-btn rx-copy-simplified-btn",
          type: "button",
          disabled: !simplifiedText,
          dataset: { rxAction: "copy-simplified" },
          onClick: () => {
            if (!simplifiedText) return;
            onCopy(simplifiedText, "Receta simplificada copiada");
          },
        },
        [el("span", { text: "Copiar texto simplificado" })]
      ),
    ]);

    const backdrop = el(
      "div",
      {
        className: "rx-text-backdrop",
        onClick: (/** @type {MouseEvent} */ e) => {
          if (e.target === backdrop) close();
        },
      },
      [
        el("div", { className: "rx-text-card" }, [
          header,
          el("div", { className: "rx-text-body" }, bodyNodes),
          footer,
        ]),
      ]
    );

    modalEl.replaceChildren(backdrop);
  }

  /** @param {Attention} att @param {EmittedDocument[]} [pdfDocs] */
  function open(att, pdfDocs = []) {
    if (!modalEl || !att) return;
    if (!openFlag) focusRestorer.capture();
    currentAtt = att;
    currentPdfDocs = Array.isArray(pdfDocs) ? pdfDocs : [];
    openFlag = true;
    modalEl.classList.remove("hidden");
    render();
    const closeBtn = modalEl.querySelector(".rx-text-back-btn");
    if (closeBtn && typeof /** @type {HTMLElement} */ (closeBtn).focus === "function") {
      /** @type {HTMLElement} */ (closeBtn).focus();
    }
  }

  /** @param {Attention | null} [updatedAtt] */
  function refreshIfOpen(updatedAtt = null) {
    if (!openFlag || !currentAtt) return;
    if (updatedAtt && updatedAtt.id !== currentAtt.id) return;
    if (updatedAtt) currentAtt = updatedAtt;
    render();
  }

  return {
    open,
    close,
    isOpen,
    refreshIfOpen,
  };
}
