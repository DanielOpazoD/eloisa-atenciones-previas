/**
 * Patient banner and primary clinical actions menu renderer for the Detail Viewer.
 * Extracted from `ui/detail-view.js` to keep banner/menu chrome cleanly separated
 * from clinical body sections.
 *
 * Same reading order as a list row: the name line carries the state (only the
 * exceptions; a completed attention is silent) and the second line always starts
 * with the RUN.
 */
import { el, svgIcon, createDropdownMenu } from "./dom.js";

/**
 * Exceptions only: "completado" is the state of almost every attention, so it draws nothing.
 * @type {Readonly<Record<string, { icon: string, size: number, title: string }>>}
 */
const STATUS_ICON_META = Object.freeze({
  iniciado: { icon: "unlock", size: 11, title: "Iniciado (atención abierta)" },
  inasistente: { icon: "userX", size: 11.5, title: "Inasistente" },
  agendado: { icon: "calendar", size: 11, title: "Agendado" },
  espera: { icon: "clock", size: 11, title: "En espera" },
  pendiente: { icon: "clock", size: 11, title: "Pendiente" },
  cancelado: { icon: "ban", size: 11, title: "Cancelado" },
});

const QUIET_STATUS_KEYS = new Set(["completado"]);

/**
 * State badge for the name line, or null when there is nothing to flag.
 * @param {{ key: string, label: string } | null} status
 */
export function buildBannerStatusNode(status) {
  if (!status?.label || QUIET_STATUS_KEYS.has(status.key)) return null;
  const iconMeta = STATUS_ICON_META[status.key];
  if (!iconMeta) {
    return el("span", {
      className: "badge badge-blue banner-status-badge",
      title: status.label,
      dataset: { status: status.key },
      text: status.label,
    });
  }
  return el(
    "span",
    {
      className: `badge badge-icon banner-status-badge status-${status.key}`,
      title: iconMeta.title,
      "aria-label": status.label,
      role: "img",
      dataset: { status: status.key },
    },
    [svgIcon(iconMeta.icon, iconMeta.size)]
  );
}

/**
 * Clinical actions menu. `labelled` (default) shows the "Acciones" text next to the icon;
 * the timeline header passes `labelled: false` because its title line has no room for it.
 * @param {import("../lib/clinical/types.js").Attention | null | undefined} att
 * @param {{
 *   state: Pick<ReturnType<typeof import("./store.js").createStore>["state"], "session">,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   onClinicalAction?: ((att: import("../lib/clinical/types.js").Attention, action: string) => void) | null,
 *   registerOpenMenu?: ((entry: { wrap: HTMLElement, close: () => void } | null) => void) | null,
 *   labelled?: boolean,
 * }} ctx
 */
export function buildActionsMenuWrap(
  att,
  { state, clinical, onClinicalAction, registerOpenMenu, labelled = true }
) {
  if (!onClinicalAction || !att) return null;

  /** @param {{ icon: string, label: string, sub?: string, action: string, accent?: boolean }} item */
  const makeActionItem = ({ icon, label, sub, action, accent = false }) => ({
    className: `print-menu-item actions-menu-item${accent ? " is-accent" : ""}`,
    dataset: { clinicalAction: action },
    children: [
      el("span", { className: "actions-menu-icon" }, [svgIcon(icon, 13)]),
      el("span", { className: "actions-menu-copy" }, [
        el("span", { className: "actions-menu-label", text: label }),
        sub && el("span", { className: "actions-menu-sub", text: sub }),
      ]),
    ],
    onSelect: () => onClinicalAction(att, action),
  });

  /** @param {{ icon: string, label: string, title: string, action: string }} pill */
  const makeQuickPill = ({ icon, label, title, action }) => ({
    className: "menu-quick-pill",
    title,
    dataset: { clinicalAction: action },
    children: [svgIcon(icon, 11), el("span", { text: label })],
    onSelect: () => onClinicalAction(att, action),
  });

  const canEditAnamnesis =
    typeof clinical?.canEditAttentionAnamnesis === "function" &&
    clinical.canEditAttentionAnamnesis(att, state?.session);

  const isPreconsult =
    typeof clinical?.isPreconsultCandidate === "function" &&
    clinical.isPreconsultCandidate(att);

  /** @type {import("./dom.js").DropdownMenuEntry[]} */
  const items = [];

  if (canEditAnamnesis) {
    items.push(
      { kind: "section", label: "En esta atención abierta", tone: "accent" },
      makeActionItem({
        icon: "edit",
        label: "Editar anamnesis",
        sub: "Guardar directo en Eloísa",
        action: "edit-anamnesis",
        accent: true,
      }),
      makeActionItem({
        icon: "flask",
        label: "Órdenes Rayen (Lab · EDA · OAP)",
        sub: "Lab interno · Procedimientos · ASA",
        action: "rayen-orders",
        accent: true,
      }),
      makeActionItem({
        icon: "arrowRight",
        label: "Interconsulta (SIC)",
        sub: "Asistida por ficha/IA · Red SSMO",
        action: "sic-interconsult",
        accent: true,
      }),
      makeActionItem({
        icon: "calendar",
        label: "Actividad, GES y cierre",
        sub: "Dx principal · Control · Cerrar",
        action: "encounter-control",
        accent: true,
      })
    );
  }

  items.push(
    { kind: "section", label: "Consulta y resultados" },
    makeActionItem({
      icon: "clipboard",
      label: "Resumen clínico",
      sub: "Alergias · Dx · Fármacos · Controles",
      action: "patient-summary",
    }),
    makeActionItem({
      icon: "list",
      label: "Resultados unificados",
      sub: "SYSLAB · Exalab · MMRAD · Hosp. · DAU",
      action: "unified-results",
    }),
    makeActionItem({
      icon: "hospital",
      label: "Informes de hospitalización",
      sub: "Epicrisis · Enfermería · Historial · Fármacos",
      action: "fichamedico",
    }),
    makeActionItem({
      icon: "pulse",
      label: "Urgencias · Informes DAU",
      sub: "Atenciones de urgencia · PDF DAU oficial",
      action: "urgencia",
    }),
    {
      kind: "pills",
      items: [
        makeQuickPill({ icon: "flask", label: "SYSLAB", title: "Resultados Lab SYSLAB HHR", action: "syslab" }),
        makeQuickPill({ icon: "flask", label: "Exalab", title: "Resultados Exalab SSMO", action: "exalab" }),
        makeQuickPill({ icon: "xray", label: "MMRAD", title: "Imágenes e informes MMRAD", action: "mmrad" }),
        makeQuickPill({ icon: "external", label: "SSMO", title: "Visor Clínico SSMO en 1 clic", action: "visor-ssmo" }),
      ],
    },
    { kind: "section", label: "Recetas y seguimiento" },
    makeActionItem({
      icon: "pill",
      label: "Recetas crónicas y renovación",
      sub: "Vigencia · Diff · Emitir en Eloísa",
      action: "prescription-renewal",
    }),
    makeActionItem({
      icon: "sun",
      label: "Recetario gráfico de horarios",
      sub: "Letra grande · Español / Rapa Nui",
      action: "rx-schedule",
    }),
    makeActionItem({
      icon: "clock",
      label: "Pendientes clínicos",
      sub: "Recordatorio cifrado personal",
      action: "clinical-tasks",
    }),
    ...(isPreconsult
      ? [
          makeActionItem({
            icon: "edit",
            label: "Preparar preconsulta",
            sub: "Antecedentes y pendientes previos",
            action: "preconsult",
          }),
        ]
      : []),
    { kind: "section", label: "Documentos e IA" },
    makeActionItem({
      icon: "fileText",
      label: "Generar documento",
      sub: "Receta/Orden externa · Informe",
      action: "generate-document",
    }),
    makeActionItem({
      icon: "spark",
      label: "Asistente IA (sin ID)",
      sub: "Resumen · Evolución · Fármacos",
      action: "ai",
    }),
    {
      kind: "pills",
      className: "menu-footer-pills",
      items: [
        makeQuickPill({
          icon: "flask",
          label: "Lab PDF",
          title: "Orden de laboratorio HHR imprimible",
          action: "lab",
        }),
        makeQuickPill({
          icon: "scan",
          label: "Imágenes PDF",
          title: "Solicitud de imágenes · Contraste · Consentimiento",
          action: "imaging",
        }),
        makeQuickPill({
          icon: "search",
          label: "Ctrl+K",
          title: "Paleta rápida: buscar cualquier acción del panel (Ctrl/Cmd+K)",
          action: "command-palette",
        }),
      ],
    }
  );

  return createDropdownMenu({
    wrapClass: "print-menu-wrap actions-menu-wrap",
    triggerClass: `icon-act-btn primary print-menu-trigger actions-menu-trigger${labelled ? " is-labelled" : ""}`,
    menuClass: "print-menu actions-menu",
    triggerTitle: "Acciones clínicas: documentos, órdenes, resultados y asistente",
    triggerAriaLabel: "Acciones clínicas",
    menuAriaLabel: "Acciones clínicas",
    triggerChildren: [
      svgIcon("actions", 13),
      labelled && el("span", { className: "actions-menu-trigger-label", text: "Acciones" }),
      el("span", { className: "print-caret", text: "▾" }),
    ].filter(Boolean),
    items,
    registerOpenMenu,
  });
}

/**
 * @param {import("../lib/clinical/types.js").Attention} att
 * @param {{
 *   state: ReturnType<typeof import("./store.js").createStore>["state"],
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   onCopy: (text: string, msg: string) => void,
 *   onOpenHistory?: ((att: import("../lib/clinical/types.js").Attention) => void) | null,
 *   onPrintOption?: ((att: import("../lib/clinical/types.js").Attention, option: string) => void) | null,
 *   onClinicalAction?: ((att: import("../lib/clinical/types.js").Attention, action: string) => void) | null,
 *   onCollapseReader?: (() => void) | null,
 *   registerOpenMenu?: ((entry: { wrap: HTMLElement, close: () => void } | null) => void) | null,
 * }} ctx
 */
export function renderPatientBanner(
  att,
  {
    state,
    clinical,
    onCopy,
    onOpenHistory,
    onPrintOption,
    onClinicalAction,
    onCollapseReader,
    registerOpenMenu,
  }
) {
  const isMine = clinical.isOwnAttention(att, state.session?.fnpId);
  const otherProviders = isMine
    ? ""
    : att.funcionarios
        .map((f) => (f.instrumento ? `${f.nombre} (${f.instrumento})` : f.nombre))
        .join(", ");

  const resolvedStatus =
    att.appointmentStatus && att.appointmentStatusLabel
      ? { key: att.appointmentStatus, label: att.appointmentStatusLabel }
      : typeof clinical?.classifyAppointmentStatus === "function"
        ? clinical.classifyAppointmentStatus({
            idEstadoPacienteCita: att.idEstadoPacienteCita,
            estadoAtencion: att.estadoAtencion,
            isOpen: Boolean(att.flags?.abierta),
            hasAttention: !att.isScheduledOnly,
          })
        : null;

  const statusNode = buildBannerStatusNode(resolvedStatus);
  const metaParts = [];

  const rutConDv = att.rutRaw || clinical.normalizeRut(att.rutFormatted);
  if (att.rutFormatted || rutConDv) {
    metaParts.push(
      el("button", {
        className: "rut-copy-btn phi",
        type: "button",
        text: att.rutFormatted || rutConDv,
        title: `Clic para copiar RUT sin puntos ni guion (${rutConDv})`,
        onClick: (/** @type {MouseEvent} */ e) => {
          e.stopPropagation();
          onCopy(rutConDv, `RUT copiado (${rutConDv})`);
        },
      })
    );
  }
  const compactAge =
    typeof clinical?.formatCompactAge === "function"
      ? clinical.formatCompactAge(att.ageText)
      : att.ageText;
  if (compactAge) {
    metaParts.push(el("span", { text: `· ${compactAge}`, title: att.ageText || compactAge }));
  }
  if (att.sexLabel) metaParts.push(el("span", { text: `· ${att.sexLabel[0]}` }));

  const encBadges = [];
  if (att.flags.esUrgencia) encBadges.push(el("span", { className: "badge badge-red", text: "Urgencia" }));
  if (att.flags.esENO) encBadges.push(el("span", { className: "badge badge-amber", text: "ENO" }));
  if (att.flags.enmendada) encBadges.push(el("span", { className: "badge badge-amber", text: "Enmendada" }));

  /** @type {import("./dom.js").DropdownMenuEntry[]} */
  const printItems = [];
  if (onPrintOption) {
    if (!att.isScheduledOnly && att.id > 0) {
      printItems.push(
        { kind: "section", label: "Esta atención" },
        {
          text: "Imprimir atención actual",
          onSelect: () => onPrintOption(att, "current"),
        }
      );
    }
    printItems.push(
      { kind: "section", label: "Ficha del paciente" },
      {
        text: "Imprimir todas las atenciones médicas",
        onSelect: () => onPrintOption(att, "medical"),
      },
      { text: "Imprimir toda la ficha clínica", onSelect: () => onPrintOption(att, "full") },
      { text: "Ficha completa en un PDF…", onSelect: () => onPrintOption(att, "record-pdf") },
      { text: "Informes de hospitalización (PDF)…", onSelect: () => onPrintOption(att, "hosp-reports") },
      { text: "Informes de urgencia DAU (PDF)…", onSelect: () => onPrintOption(att, "dau-reports") }
    );
  }

  const printMenuWrap = onPrintOption
    ? createDropdownMenu({
        triggerTitle: "Opciones de impresión",
        triggerAriaLabel: "Opciones de impresión",
        menuAriaLabel: "Opciones de impresión",
        triggerChildren: [svgIcon("printer", 13), el("span", { className: "print-caret", text: "▾" })],
        items: printItems,
        registerOpenMenu,
      })
    : null;

  const actionsMenuWrap = buildActionsMenuWrap(att, {
    state,
    clinical,
    onClinicalAction,
    registerOpenMenu,
  });

  const actions = [
    actionsMenuWrap,
    printMenuWrap,
    state.mode !== "patientHistory" &&
      onOpenHistory &&
      el(
        "button",
        {
          className: "icon-act-btn",
          type: "button",
          title: "Historial completo del paciente",
          "aria-label": "Historial completo del paciente",
          onClick: () => onOpenHistory(att),
        },
        [svgIcon("history", 13)]
      ),
  ].filter(Boolean);

  const cleanName =
    (typeof clinical?.formatOrderPatientName === "function" &&
      clinical.formatOrderPatientName(att.patientName)) ||
    att.patientName;

  // Discreet contextual subline only when it adds distinct clinical context
  const showContextSubline = Boolean(
    otherProviders ||
      state.mode === "patientHistory" ||
      att.flags.esUrgencia ||
      (att.tipoDeAtencion && /tlm|telemed|urgenc|hosp|proced/i.test(att.tipoDeAtencion))
  );
  const contextParts = [att.tipoDeAtencion, otherProviders].filter(Boolean);
  const contextLine =
    showContextSubline && contextParts.length > 0
      ? el("div", {
          className: "patient-banner-context",
          title: contextParts.join(" · "),
          text: contextParts.join(" · "),
        })
      : null;

  const backToListBtn =
    state.readerExpanded && onCollapseReader
      ? el("button", {
          className: "banner-back-list-btn",
          type: "button",
          title: "Volver a vista dividida con la lista (Esc)",
          iconText: ["arrowLeft", "Lista", 11],
          onClick: (/** @type {MouseEvent} */ e) => {
            e.stopPropagation();
            onCollapseReader();
          },
        })
      : null;

  return el("div", { className: "patient-banner" }, [
    el("div", { className: "patient-banner-row" }, [
      backToListBtn,
      el("div", { className: "patient-banner-identity" }, [
        el("div", { className: "patient-name-wrap" }, [
          el("h2", {
            className: "patient-banner-name phi",
            text: cleanName,
            title: att.patientName,
          }),
          statusNode,
          att.flags.abierta &&
            resolvedStatus?.key !== "iniciado" &&
            el(
              "span",
              {
                className: "open-lock-icon",
                title: "Atención abierta (aún no cerrada)",
                "aria-label": "Atención abierta",
              },
              [svgIcon("unlock", 11)]
            ),
          isMine &&
            el(
              "span",
              {
                className: "mine-indicator",
                title: "Atención realizada por ti",
              },
              [svgIcon("mine", 12)]
            ),
        ]),
        el("div", { className: "patient-banner-meta" }, [...metaParts, ...encBadges]),
      ]),
      el("div", { className: "patient-banner-actions" }, actions),
    ]),
    contextLine,
  ]);
}
