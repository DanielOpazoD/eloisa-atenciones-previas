/**
 * Modular clinical encounter detail controller (banner, sticky scroll strip,
 * menus, timeline toggle, and section composition via `ui/detail-clinical-sections.js`).
 */
import { el } from "./dom.js";
import { buildTimelineNodes } from "./timeline-view.js";
import { renderPatientBanner, buildActionsMenuWrap } from "./detail-header.js";
import { renderEmittedDocumentsSection } from "./detail-docs-bar.js";
import {
  makeSection,
  renderScheduledAppointmentSection,
  renderAmendedSection,
  renderAnamnesisSection,
  renderDiagnosesSection,
  renderIndicationsSection,
  renderPrescriptionsSection,
  renderExamsSection,
  renderAttachmentsSection,
  renderPhysicalExamSection,
  renderUrgencySection,
  renderFormsSection,
  renderAntecedentesSection,
} from "./detail-clinical-sections.js";

/** @import { Attention, EmittedDocument } from "../lib/clinical/types.js" */

/**
 * @typedef {{
 *   detailEmpty: HTMLElement,
 *   detailContentWrap: HTMLElement,
 *   detailBody: HTMLElement,
 * }} DetailViewDom
 * @typedef {{
 *   onCopy: (text: string, msg: string) => void,
 *   onSelectFromTimeline: (att: Attention) => void,
 *   onOpenHistory?: ((att: Attention) => void) | null,
 *   onPrintOption?: ((att: Attention, option: string) => void) | null,
 *   onClinicalAction?: ((att: Attention, action: string) => void) | null,
 *   onCollapseReader?: (() => void) | null,
 *   onOpenDoc: (doc: EmittedDocument, mode?: string) => void,
 *   onOpenDocGroup?: ((docs: EmittedDocument[]) => void) | null,
 *   onOpenRxText?: ((att: Attention, docs?: EmittedDocument[]) => void) | null,
 *   onOpenAttachment?: ((att: Attention, doc: NonNullable<Attention["archivosAdjuntos"]>[number]) => void) | null,
 *   getPatientExtras?: ((att: Attention) => { attachments?: unknown[] } | null) | null,
 *   getHospitalizationEpisodes?: ((att: Attention) => ReadonlyArray<import("../lib/clinical/fichamedico.js").HospitalizationEpisode>) | null,
 *   onOpenHospitalizationReport?: ((att: Attention, ep: import("../lib/clinical/fichamedico.js").HospitalizationEpisode, reportType: import("../lib/clinical/fichamedico.js").HospitalizationReportType) => void) | null,
 *   getUrgenciaEpisodes?: ((att: Attention) => ReadonlyArray<import("../lib/clinical/urgencia.js").UrgenciaDauEpisode>) | null,
 *   onOpenUrgenciaDau?: ((att: Attention, ep: import("../lib/clinical/urgencia.js").UrgenciaDauEpisode) => void) | null,
 *   onToggleTimelineOnlyMedical?: (() => void) | null,
 *   exportActions?: import("./detail-clinical-sections.js").SectionPrintContext["actions"] | null,
 * }} DetailViewCallbacks
 */

/**
 * @param {{
 *   dom: DetailViewDom,
 *   store: ReturnType<typeof import("./store.js").createStore>,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   callbacks: DetailViewCallbacks,
 * }} deps
 */
export function createDetailView({ dom, store, clinical, callbacks }) {
  /** @type {number|"TIMELINE"|null} */
  let lastRenderedDetailId = null;
  /** @type {{ wrap: HTMLElement, close: () => void }|null} */
  let openPrintMenu = null;
  let pendingRenderAfterMenuClose = false;

  /** Ultra-compact sticky identity strip shown only when detailBody scrolls past the banner. */
  const stickyBarEl = el("div", {
    className: "detail-sticky-bar",
    dataset: { stickyBar: "1" },
    "aria-hidden": "true",
  });
  let stickyBarMounted = false;
  let stickyBarHasContent = false;

  function ensureStickyBarMounted() {
    if (stickyBarMounted) return;
    if (
      dom.detailContentWrap &&
      dom.detailBody &&
      dom.detailContentWrap !== dom.detailBody
    ) {
      if (typeof dom.detailContentWrap.insertBefore === "function") {
        dom.detailContentWrap.insertBefore(stickyBarEl, dom.detailBody);
        stickyBarMounted = true;
      } else if (typeof dom.detailContentWrap.appendChild === "function") {
        dom.detailContentWrap.appendChild(stickyBarEl);
        stickyBarMounted = true;
      }
    }
  }

  function syncStickyVisibility() {
    if (!stickyBarMounted) return;
    const scrolled = stickyBarHasContent && Number(dom.detailBody?.scrollTop || 0) > 56;
    stickyBarEl.classList.toggle("is-visible", scrolled);
    stickyBarEl.setAttribute("aria-hidden", String(!scrolled));
  }

  /** @param {Partial<Attention> | null | undefined} att */
  function updateStickyBar(att) {
    ensureStickyBarMounted();
    if (!stickyBarMounted) return;
    if (!att) {
      stickyBarHasContent = false;
      stickyBarEl.replaceChildren();
      syncStickyVisibility();
      return;
    }
    const cleanName =
      (typeof clinical?.formatOrderPatientName === "function" &&
        clinical.formatOrderPatientName(att.patientName)) ||
      att.patientName ||
      "Paciente";
    const rutConDv = att.rutRaw || clinical?.normalizeRut?.(att.rutFormatted) || "";
    const rutLabel = att.rutFormatted || rutConDv;
    const compactAge =
      typeof clinical?.formatCompactAge === "function"
        ? clinical.formatCompactAge(att.ageText)
        : att.ageText || "";
    const alergias = Array.isArray(att.antecedentes?.alergias) ? att.antecedentes.alergias : [];
    const allergyList = alergias.map((a) => a.text || a.extra).filter(Boolean);

    stickyBarEl.replaceChildren(
      el("div", { className: "detail-sticky-identity" }, [
        el("span", { className: "detail-sticky-name phi", text: cleanName, title: att.patientName }),
        rutLabel &&
          el("button", {
            className: "rut-copy-btn detail-sticky-meta phi",
            type: "button",
            text: rutLabel,
            title: `Clic para copiar RUT (${rutConDv})`,
            onClick: (/** @type {MouseEvent} */ e) => {
              e.stopPropagation();
              callbacks.onCopy?.(rutConDv, `RUT copiado (${rutConDv})`);
            },
          }),
        compactAge &&
          el("span", { className: "detail-sticky-meta", text: `· ${compactAge}` }),
        allergyList.length > 0 &&
          el("span", {
            className: "detail-sticky-allergy",
            text: allergyList.length === 1 ? "Alergia" : `Alergias (${allergyList.length})`,
            title: `Alergias registradas: ${allergyList.join(" · ")}`,
          }),
      ]),
      el("button", {
        className: "detail-sticky-top-btn",
        type: "button",
        title: "Volver arriba",
        "aria-label": "Volver arriba",
        icon: ["arrowUp", 11],
        onClick: () => {
          if (dom.detailBody) dom.detailBody.scrollTop = 0;
          syncStickyVisibility();
        },
      })
    );
    stickyBarHasContent = true;
    syncStickyVisibility();
  }

  function onDetailBodyScroll() {
    syncStickyVisibility();
  }

  if (dom.detailBody && typeof dom.detailBody.addEventListener === "function") {
    dom.detailBody.addEventListener("scroll", onDetailBodyScroll, { passive: true });
  }

  function isMenuOpen() {
    return Boolean(openPrintMenu);
  }

  function closeMenus({ flushDeferred = true } = {}) {
    if (!openPrintMenu) return false;
    openPrintMenu.close();
    openPrintMenu = null;
    if (flushDeferred && pendingRenderAfterMenuClose) {
      pendingRenderAfterMenuClose = false;
      render();
    }
    return true;
  }

  /** @param {{ wrap: HTMLElement, close: () => void } | null} next */
  function registerOpenMenu(next) {
    if (openPrintMenu && openPrintMenu !== next) {
      openPrintMenu.close();
    }
    openPrintMenu = next;
    if (!openPrintMenu && pendingRenderAfterMenuClose) {
      pendingRenderAfterMenuClose = false;
      render();
    }
  }

  /** @param {PointerEvent} e */
  function onDocumentPointerDown(e) {
    if (!openPrintMenu) return;
    const target = /** @type {Node|null} */ (e.target);
    if (target && openPrintMenu.wrap && openPrintMenu.wrap.contains(target)) return;
    closeMenus();
  }

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("pointerdown", onDocumentPointerDown);
  }

  function destroy() {
    closeMenus({ flushDeferred: false });
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("pointerdown", onDocumentPointerDown);
    }
    if (dom.detailBody && typeof dom.detailBody.removeEventListener === "function") {
      dom.detailBody.removeEventListener("scroll", onDetailBodyScroll);
    }
    if (stickyBarMounted && typeof stickyBarEl.remove === "function") {
      stickyBarEl.remove();
      stickyBarMounted = false;
    }
  }

  function renderTimelineView() {
    pendingRenderAfterMenuClose = false;
    closeMenus({ flushDeferred: false });
    const { state } = store;
    const visible = store.getVisibleAttentions();

    dom.detailEmpty.classList.add("hidden");
    dom.detailContentWrap.classList.remove("hidden");

    const actionsMenuNode = visible.length
      ? buildActionsMenuWrap(visible[0], {
          state,
          clinical,
          onClinicalAction: callbacks.onClinicalAction,
          registerOpenMenu,
          labelled: false,
        })
      : null;

    const nodes = buildTimelineNodes({
      state,
      visible,
      clinical,
      actionsMenuNode,
      registerOpenMenu,
      callbacks: {
        onCopy: callbacks.onCopy,
        onSelectFromTimeline: callbacks.onSelectFromTimeline,
        onOpenDoc: callbacks.onOpenDoc,
        onOpenDocGroup: callbacks.onOpenDocGroup || undefined,
        onOpenRxText: callbacks.onOpenRxText || undefined,
        onOpenAttachment: callbacks.onOpenAttachment || undefined,
        getPatientExtras: callbacks.getPatientExtras || undefined,
        onToggleTimelineOnlyMedical: callbacks.onToggleTimelineOnlyMedical || undefined,
      },
    });
    if (visible.length) lastRenderedDetailId = "TIMELINE";
    dom.detailBody.replaceChildren(...nodes);
    updateStickyBar(visible[0] || state.patientContext || null);
  }

  function render({ deferIfMenuOpen = false } = {}) {
    const { state } = store;

    if (state.mode === "patientHistory" && state.patientHistoryView === "timeline") {
      renderTimelineView();
      return;
    }

    const displayId = store.getDisplayedAttentionId();
    if (deferIfMenuOpen && openPrintMenu && displayId === lastRenderedDetailId) {
      pendingRenderAfterMenuClose = true;
      return;
    }

    pendingRenderAfterMenuClose = false;
    closeMenus({ flushDeferred: false });

    const att = store.findAttentionById(displayId);

    if (!att) {
      lastRenderedDetailId = null;
      updateStickyBar(null);
      dom.detailEmpty.classList.remove("hidden");
      dom.detailContentWrap.classList.add("hidden");
      return;
    }

    dom.detailEmpty.classList.add("hidden");
    dom.detailContentWrap.classList.remove("hidden");

    const query = state.searchQuery;
    const sectionPrint = callbacks.exportActions
      ? { clinical, actions: callbacks.exportActions, registerOpenMenu }
      : null;
    const copyCtx = {
      state,
      clinical,
      onCopy: callbacks.onCopy,
      onClinicalAction: callbacks.onClinicalAction,
      sectionPrint,
    };

    const nodes = [
      renderPatientBanner(att, {
        state,
        clinical,
        onCopy: callbacks.onCopy,
        onOpenHistory: callbacks.onOpenHistory,
        onPrintOption: callbacks.onPrintOption,
        onClinicalAction: callbacks.onClinicalAction,
        onCollapseReader: callbacks.onCollapseReader,
        registerOpenMenu,
      }),
    ];

    if (att.detailLoading) {
      nodes.push(
        el("div", { className: "detail-skeleton", "aria-busy": "true", "aria-live": "polite" }, [
          el("div", { className: "detail-loading-pill" }, [
            el("span", { className: "spinner" }),
            el("span", { text: "Cargando detalle completo…" }),
          ]),
          el("div", { className: "skeleton-line is-w60", "aria-hidden": "true" }),
          el("div", { className: "skeleton-line is-w95", "aria-hidden": "true" }),
          el("div", { className: "skeleton-line is-w78", "aria-hidden": "true" }),
        ])
      );
    } else if (att.detailError) {
      nodes.push(
        el("div", {
          className: "inline-error",
          text: `Mostrando resumen base. Detalle complementario no disponible: ${att.detailError}`,
        })
      );
    }

    const extras =
      typeof callbacks.getPatientExtras === "function" ? callbacks.getPatientExtras(att) : null;
    const mergedAttachments =
      typeof clinical?.mergeClinicalAttachments === "function"
        ? clinical.mergeClinicalAttachments(att, extras?.attachments || [])
        : {
            encounter: Array.isArray(att.archivosAdjuntos) ? att.archivosAdjuntos : [],
            other: [],
            all: Array.isArray(att.archivosAdjuntos) ? att.archivosAdjuntos : [],
          };

    const sections = [
      renderScheduledAppointmentSection(att, {
        state,
        clinical,
        onOpenHistory: callbacks.onOpenHistory,
        onClinicalAction: callbacks.onClinicalAction,
      }),
      renderAmendedSection(att),
      renderEmittedDocumentsSection(att, {
        clinical,
        mergedAttachments,
        hospitalizations:
          typeof callbacks.getHospitalizationEpisodes === "function"
            ? callbacks.getHospitalizationEpisodes(att)
            : [],
        urgencias:
          typeof callbacks.getUrgenciaEpisodes === "function"
            ? callbacks.getUrgenciaEpisodes(att)
            : [],
        onOpenDoc: callbacks.onOpenDoc,
        onOpenDocGroup: callbacks.onOpenDocGroup,
        onOpenRxText: callbacks.onOpenRxText,
        onOpenAttachment: callbacks.onOpenAttachment,
        onOpenHospitalizationReport: callbacks.onOpenHospitalizationReport || null,
        onOpenAllHospitalizations: callbacks.onClinicalAction
          ? (targetAtt) => callbacks.onClinicalAction?.(targetAtt, "fichamedico")
          : null,
        onOpenUrgenciaDau: callbacks.onOpenUrgenciaDau || null,
        onOpenAllUrgencias: callbacks.onClinicalAction
          ? (targetAtt) => callbacks.onClinicalAction?.(targetAtt, "urgencia")
          : null,
        registerOpenMenu,
      }),
      renderDiagnosesSection(att, query, copyCtx),
      renderAnamnesisSection(att, query, copyCtx),
      renderPrescriptionsSection(att, query, copyCtx),
      renderIndicationsSection(att, query, copyCtx),
      renderExamsSection(att, query, clinical, sectionPrint),
      renderAttachmentsSection(att, {
        clinical,
        mergedAttachments,
        onOpenAttachment: callbacks.onOpenAttachment,
        sectionPrint,
      }),
      renderPhysicalExamSection(att),
      renderUrgencySection(att),
      att.observacionPostCierre
        ? makeSection("Observación post-cierre", [
            att.fechaPostCierre && el("div", { className: "item-sub", text: att.fechaPostCierre }),
            el("p", { className: "clinical-prose phi", text: att.observacionPostCierre }),
          ])
        : null,
      att.observacionGrupal
        ? makeSection("Observación grupal", [
            el("p", { className: "clinical-prose phi", text: att.observacionGrupal }),
          ])
        : null,
      att.licencias.length
        ? makeSection(
            "Licencias médicas",
            [
              el(
                "ul",
                { className: "item-list" },
                att.licencias.map((/** @type {string} */ l) =>
                  el("li", { className: "item-row" }, [el("div", { className: "item-main phi", text: l })])
                )
              ),
            ],
            { kind: "leave" }
          )
        : null,
      renderFormsSection(att),
      renderAntecedentesSection(att, clinical),
    ].filter(/** @returns {s is HTMLElement} */ (s) => Boolean(s));

    nodes.push(...sections);

    if (sections.length === 0 && !att.detailLoading) {
      nodes.push(
        el("div", {
          className: "list-empty",
          text: "Esta atención no tiene texto clínico adicional registrado.",
        })
      );
    }

    const isSameAttention = lastRenderedDetailId === att.id;
    const savedScrollTop = isSameAttention ? dom.detailBody.scrollTop : 0;
    lastRenderedDetailId = att.id;
    dom.detailBody.replaceChildren(...nodes);
    dom.detailBody.scrollTop = savedScrollTop;
    updateStickyBar(att);
  }

  return { render, closeMenus, isMenuOpen, destroy };
}
