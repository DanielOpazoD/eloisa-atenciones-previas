/**
 * One attention row of the master list: name, state icons, date, identity line
 * (RUN · age; provider · primary diagnosis in history / grouped rows) and document
 * chips. Pure builders over `el()`; the list controller lives in `ui/list-view.js`.
 */
import { el, svgIcon, buildHighlightedNodes } from "./dom.js";
import { DOC_KIND_META, resolveEncounterAttachments } from "./doc-menus.js";
import { classifyAttentionIdentity } from "../lib/clinical/attention-identity.js";

export function buildOpenLockNode(title = "Atención abierta (aún no cerrada)") {
  return el(
    "span",
    {
      className: "open-lock-icon",
      title,
      "aria-label": title,
    },
    [svgIcon("unlock", 11)]
  );
}

/**
 * @typedef {import("../lib/clinical/types.js").Attention & { isUpcoming?: boolean }} ListAttention
 * @typedef {import("../lib/clinical/types.js").EmittedDocument} EmittedDocument
 * @typedef {typeof import("../lib/clinical/index.js")} ClinicalApi
 * @typedef {{ kind: string, code: string, name: string, cls: string }} DocKindMeta
 * @typedef {NonNullable<import("../lib/clinical/types.js").Attention["archivosAdjuntos"]>[number]} ClinicalAttachment
 * @typedef {{
 *   clinical: ClinicalApi,
 *   getPatientExtras?: ((att: ListAttention) => unknown) | null,
 *   onOpenDocGroup?: ((att: ListAttention, docs: EmittedDocument[]) => void) | null,
 *   onOpenRxMenu?: ((att: ListAttention, group: EmittedDocument[], anchorEl: HTMLElement | null) => void) | null,
 *   onOpenDocMenu?: ((att: ListAttention, meta: DocKindMeta, group: EmittedDocument[], anchorEl: HTMLElement | null) => void) | null,
 *   onOpenAttachment?: ((att: ListAttention, attachment: ClinicalAttachment) => void) | null,
 *   onOpenAttachmentMenu?: ((att: ListAttention, attachments: ClinicalAttachment[], anchorEl: HTMLElement | null) => void) | null,
 * }} RowDocOptions
 * @typedef {RowDocOptions & {
 *   state: {
 *     pinnedId: number | null,
 *     searchQuery: string,
 *     session?: { fnpId?: number } | null,
 *   },
 *   compactPatient: boolean,
 *   onPin: (att: ListAttention) => void,
 *   onExpand: (att: ListAttention) => void,
 *   getDraftState?: ((att: ListAttention) => "none" | "ready" | "outdated" | null) | null,
 * }} CompactRowOptions
 */

/**
 * @param {ListAttention} att
 * @param {RowDocOptions} opts
 */
function buildDocMiniButtons(
  att,
  {
    clinical,
    getPatientExtras = null,
    onOpenDocGroup,
    onOpenRxMenu = null,
    onOpenDocMenu = null,
    onOpenAttachment = null,
    onOpenAttachmentMenu = null,
  }
) {
  const docs = clinical.getEmittedDocuments(att);
  const attachments = resolveEncounterAttachments(att, clinical, getPatientExtras);
  if (!docs.length && !attachments.length) return [];

  /** @type {Map<string, import("../lib/clinical/types.js").EmittedDocument[]>} */
  const byKind = new Map();
  for (const d of docs) {
    let bucket = byKind.get(d.kind);
    if (!bucket) {
      bucket = [];
      byKind.set(d.kind, bucket);
    }
    bucket.push(d);
  }

  const buttons = [];
  for (const meta of DOC_KIND_META) {
    const group = byKind.get(meta.kind);
    if (!group || !group.length) continue;
    const summary = group.map((g) => g.label).join(" | ");
    const useRxMenu = meta.kind === "receta" && typeof onOpenRxMenu === "function";
    const useDocMenu =
      !useRxMenu && group.length > 1 && typeof onOpenDocMenu === "function";
    const hasMenu = useRxMenu || useDocMenu;
    buttons.push(
      el("button", {
        className: `doc-icon-btn ${meta.cls}${hasMenu ? " has-menu" : ""}`,
        type: "button",
        text: hasMenu ? `${meta.code} ▾` : meta.code,
        title: useRxMenu
          ? group.length > 1
            ? `Recetas (${group.length} · clic para ver texto rápido o elegir PDF): ${summary}`
            : `Receta (clic para ver texto rápido o imprimir PDF): ${summary}`
          : useDocMenu
            ? `${meta.name} (${group.length} · clic para ver detalle e imprimir): ${summary}`
            : `${meta.name} (clic para ver/imprimir PDF): ${summary}`,
        "aria-label": useRxMenu
          ? "Opciones de receta"
          : useDocMenu
            ? `Ver ${group.length} ${meta.name}`
            : `Imprimir ${meta.name}`,
        "aria-haspopup": hasMenu ? "menu" : undefined,
        dataset: useRxMenu
          ? { rxListTrigger: att.id }
          : useDocMenu
            ? { docListTrigger: `${meta.kind}:${att.id}` }
            : undefined,
        onClick: (/** @type {MouseEvent} */ e) => {
          e.stopPropagation();
          const anchorEl = /** @type {HTMLElement | null} */ (e.currentTarget);
          if (useRxMenu) {
            onOpenRxMenu(att, group, anchorEl);
          } else if (useDocMenu) {
            onOpenDocMenu(att, meta, group, anchorEl);
          } else if (onOpenDocGroup) {
            onOpenDocGroup(att, group);
          }
        },
      })
    );
  }

  if (attachments.length > 0) {
    const useAttachMenu = attachments.length > 1 && typeof onOpenAttachmentMenu === "function";
    const first = attachments[0];
    const summary = attachments
      .map((/** @type {{ studyType?: { isSpecific?: boolean, label?: string }, fileName?: string }} */ a) =>
        a.studyType?.isSpecific ? `${a.studyType.label}: ${a.fileName}` : a.fileName
      )
      .join(" | ");
    buttons.push(
      el("button", {
        className: `doc-icon-btn doc-icon-adj${useAttachMenu ? " has-menu" : ""}`,
        type: "button",
        text: useAttachMenu ? "Adj ▾" : "Adj",
        title: useAttachMenu
          ? `Archivos adjuntos (${attachments.length} · clic para elegir): ${summary}`
          : `Archivo adjunto (${first.studyType?.label || "Adjunto"}): ${first.fileName}`,
        "aria-label": useAttachMenu
          ? `Ver ${attachments.length} archivos adjuntos`
          : `Abrir archivo adjunto ${first.studyType?.label || ""}`.trim(),
        "aria-haspopup": useAttachMenu ? "menu" : undefined,
        dataset: { attachListTrigger: att.id },
        onClick: (/** @type {MouseEvent} */ e) => {
          e.stopPropagation();
          if (useAttachMenu) {
            onOpenAttachmentMenu(att, attachments, /** @type {HTMLElement | null} */ (e.currentTarget));
          } else if (typeof onOpenAttachment === "function") {
            onOpenAttachment(att, first);
          }
        },
      })
    );
  }
  return buttons;
}

/**
 * @param {import("../lib/clinical/types.js").Attention | null | undefined} att
 * @param {typeof import("../lib/clinical/index.js")} clinical
 */
function resolveRowStatus(att, clinical) {
  if (!att) return null;
  if (att.appointmentStatus && att.appointmentStatusLabel) {
    return { key: att.appointmentStatus, label: att.appointmentStatusLabel };
  }
  if (typeof clinical?.classifyAppointmentStatus === "function") {
    const meta = clinical.classifyAppointmentStatus({
      idEstadoPacienteCita: att.idEstadoPacienteCita,
      estadoAtencion: att.estadoAtencion,
      isOpen: Boolean(att.flags?.abierta),
      hasAttention: !att.isScheduledOnly,
    });
    if (meta) return { key: meta.key, label: meta.label };
  }
  return null;
}

/**
 * "Completado" is the state of almost every row, so marking it says nothing and
 * hides the rows that do need a look. Only the exceptions below get an icon.
 */
const QUIET_STATUS_KEYS = new Set(["completado"]);

/** @type {Readonly<Record<string, { icon: string, size: number, title: string }>>} */
const ICON_STATUS_META = Object.freeze({
  iniciado: { icon: "unlock", size: 10.5, title: "Iniciado (atención abierta)" },
  inasistente: { icon: "userX", size: 11, title: "Inasistente" },
  agendado: { icon: "calendar", size: 10.5, title: "Agendado" },
  espera: { icon: "clock", size: 10.5, title: "En espera" },
  pendiente: { icon: "clock", size: 10.5, title: "Pendiente" },
  cancelado: { icon: "ban", size: 10.5, title: "Cancelado" },
});

/**
 * @param {import("../lib/clinical/types.js").Attention | null | undefined} att
 * @param {typeof import("../lib/clinical/index.js")} clinical
 */
function buildStatusBadgeNode(att, clinical) {
  const status = resolveRowStatus(att, clinical);
  if (!status || !status.label) return null;
  const key = status.key || "agendado";
  if (QUIET_STATUS_KEYS.has(key)) return null;
  const iconMeta = ICON_STATUS_META[key];
  if (iconMeta) {
    return el(
      "span",
      {
        className: `att-status-badge is-icon status-${key}`,
        title: iconMeta.title,
        "aria-label": status.label,
        dataset: { status: key },
      },
      [svgIcon(iconMeta.icon, iconMeta.size)]
    );
  }
  return el("span", {
    className: `att-status-badge status-${key}`,
    title: status.label,
    "aria-label": status.label,
    dataset: { status: key },
    text: status.label,
  });
}

/**
 * Primary diagnosis for the second line of history / grouped rows (never the main
 * list). Hydration can bring it after the first paint (lightweight lists), so it
 * lives in a slot `updateRowIndicators` refills.
 * @param {ListAttention | null | undefined} att
 * @param {ClinicalApi} clinical
 * @param {string} query
 * @param {boolean} withSeparator
 * @returns {HTMLElement[]}
 */
function buildDiagnosisNodes(att, clinical, query, withSeparator) {
  const first = att?.diagnosticos?.[0];
  const dxLabel = first ? clinical.getPrimaryDiagnosisLabel(first) : "";
  if (!dxLabel) return [];
  /** @type {HTMLElement[]} */
  const nodes = [];
  if (withSeparator) {
    nodes.push(el("span", { className: "att-meta-sep", text: "·" }));
  }
  nodes.push(
    el(
      "span",
      { className: "att-sub-item att-dx phi", title: dxLabel },
      buildHighlightedNodes(dxLabel, query)
    )
  );
  return nodes;
}

function buildAmendedBadgeNode() {
  return el("span", {
    className: "att-flag-badge is-amended",
    title: "Atención enmendada: revisa la enmienda en el visor",
    text: "Enmendada",
  });
}

/**
 * @param {import("../lib/clinical/types.js").Attention | null | undefined} att
 * @param {typeof import("../lib/clinical/index.js")} clinical
 */
function shouldShowSeparateLock(att, clinical) {
  if (!att?.flags?.abierta) return false;
  const status = resolveRowStatus(att, clinical);
  // Avoid duplicating the amber unlock icon when the status slot already displays Iniciado
  return status?.key !== "iniciado";
}

/** @type {Record<string, { icon: string, label: string }>} */
const DRAFT_MARKS = {
  none: { icon: "edit", label: "Preconsulta sin preparar" },
  ready: { icon: "fileText", label: "Preconsulta preparada" },
  outdated: { icon: "refresh", label: "Preconsulta desactualizada: hay datos nuevos del paciente" },
};

/**
 * Pre-consultation draft mark of an agenda row (nothing for rows that hold no draft).
 * @param {"none" | "ready" | "outdated" | null} draftState
 */
function buildDraftMarkNodes(draftState) {
  const meta = draftState ? DRAFT_MARKS[draftState] : null;
  if (!meta) return [];
  return [
    el("span", {
      className: "att-draft-mark",
      role: "img",
      title: meta.label,
      "aria-label": meta.label,
      dataset: { draftState },
      icon: [meta.icon, 11],
    }),
  ];
}

/**
 * Refreshes the draft marks in place (a draft was saved, synced or deleted).
 * @param {HTMLElement | null | undefined} listEl
 * @param {(id: number) => ListAttention | null | undefined} findAttention
 * @param {((att: ListAttention) => "none" | "ready" | "outdated" | null) | null} getDraftState
 */
export function syncDraftMarks(listEl, findAttention, getDraftState) {
  if (!listEl || typeof getDraftState !== "function") return;
  for (const slot of listEl.querySelectorAll("[data-draft-slot]")) {
    const att = findAttention(Number(/** @type {HTMLElement} */ (slot).dataset.draftSlot));
    slot.replaceChildren(...buildDraftMarkNodes(att ? getDraftState(att) : null));
  }
}

/**
 * @param {HTMLElement | null} listEl
 * @param {ListAttention | null | undefined} att
 * @param {RowDocOptions} opts
 */
export function updateRowIndicators(
  listEl,
  att,
  {
    clinical,
    getPatientExtras = null,
    onOpenDocGroup,
    onOpenRxMenu = null,
    onOpenDocMenu = null,
    onOpenAttachment = null,
    onOpenAttachmentMenu = null,
  }
) {
  if (!listEl || !att) return;
  const docSlots = listEl.querySelectorAll(`[data-doc-slot="${att.id}"]`);
  for (const slot of docSlots) {
    const buttons = buildDocMiniButtons(att, {
      clinical,
      getPatientExtras,
      onOpenDocGroup,
      onOpenRxMenu,
      onOpenDocMenu,
      onOpenAttachment,
      onOpenAttachmentMenu,
    });
    slot.replaceChildren(...buttons);
  }
  const lockSlots = listEl.querySelectorAll(`[data-lock-slot="${att.id}"]`);
  for (const slot of lockSlots) {
    if (shouldShowSeparateLock(att, clinical)) slot.replaceChildren(buildOpenLockNode());
    else slot.replaceChildren();
  }
  const statusSlots = listEl.querySelectorAll(`[data-status-slot="${att.id}"]`);
  for (const slot of statusSlots) {
    const badge = buildStatusBadgeNode(att, clinical);
    if (badge) slot.replaceChildren(badge);
    else slot.replaceChildren();
  }
  const dxSlots = listEl.querySelectorAll(`[data-dx-slot="${att.id}"]`);
  for (const slot of dxSlots) {
    // Filled rows keep their search highlight; only late arrivals are painted here.
    if (slot.firstChild) continue;
    const withSeparator = /** @type {HTMLElement} */ (slot).dataset.dxSep === "1";
    slot.replaceChildren(...buildDiagnosisNodes(att, clinical, "", withSeparator));
  }
}

/**
 * @param {HTMLElement} listEl
 * @param {{ pinnedId: number | null }} state
 */
export function syncListSelectionClasses(listEl, state) {
  const cards = listEl.querySelectorAll(".att-card[data-id]");
  for (const card of cards) {
    const id = Number(/** @type {HTMLElement} */ (card).dataset.id);
    card.classList.toggle("is-pinned", state.pinnedId === id);
    card.setAttribute("aria-selected", String(state.pinnedId === id));
  }
}

/**
 * @param {ListAttention} att
 * @param {CompactRowOptions} opts
 */
export function buildCompactRow(
  att,
  {
    state,
    clinical,
    getPatientExtras = null,
    compactPatient,
    onPin,
    onExpand,
    onOpenDocGroup,
    onOpenRxMenu = null,
    onOpenDocMenu = null,
    onOpenAttachment = null,
    onOpenAttachmentMenu = null,
    getDraftState = null,
  }
) {
  const isPinned = state.pinnedId === att.id;
  const query = state.searchQuery;
  const dateLabel = clinical.formatCompactDateTime(att.fechaRaw);

  let topLeftNode;
  const leftMetaNodes = [];

  if (compactPatient) {
    topLeftNode = el(
      "span",
      { className: "att-patient", title: att.tipoDeAtencion || "Atención clínica" },
      buildHighlightedNodes(att.tipoDeAtencion || "Atención clínica", query)
    );
    const isMine = clinical.isOwnAttention(att, state.session?.fnpId);
    const provider = isMine ? "Propia" : att.funcionarios[0]?.nombre || "";
    if (provider) {
      leftMetaNodes.push(el("span", { className: "att-sub-item att-provider", text: provider }));
    }
    // Diagnosis only where the patient is already fixed (history / grouped rows):
    // it is what tells one attention from the next. The main list stays name + RUN.
    const dxNeedsSeparator = leftMetaNodes.length > 0;
    leftMetaNodes.push(
      el(
        "span",
        {
          className: "att-dx-slot",
          dataset: { dxSlot: att.id, dxSep: dxNeedsSeparator ? "1" : "0" },
        },
        buildDiagnosisNodes(att, clinical, query, dxNeedsSeparator)
      )
    );
  } else {
    // Same given-name + two-surname format as the detail banner and printed orders.
    const displayName = clinical.formatOrderPatientName(att.patientName) || att.patientName;
    topLeftNode = el(
      "span",
      { className: "att-patient phi", title: att.patientName },
      buildHighlightedNodes(displayName, query)
    );
    if (att.rutFormatted) {
      leftMetaNodes.push(
        el("span", { className: "att-rut phi" }, buildHighlightedNodes(att.rutFormatted, query))
      );
    }
    const compactAge = clinical.formatCompactAge(att.ageText);
    if (compactAge) {
      if (leftMetaNodes.length) {
        leftMetaNodes.push(el("span", { className: "att-meta-sep", text: "·" }));
      }
      leftMetaNodes.push(
        el("span", { className: "att-age", text: compactAge, title: att.ageText })
      );
    }
    if (!leftMetaNodes.length && (att.razonCita || att.tipoDeAtencion)) {
      leftMetaNodes.push(
        el("span", {
          className: "att-sub-item",
          text: [att.razonCita, att.tipoDeAtencion].filter(Boolean).join(" · "),
        })
      );
    }
  }

  const statusBadge = buildStatusBadgeNode(att, clinical);

  const docIcons = buildDocMiniButtons(att, {
    clinical,
    getPatientExtras,
    onOpenDocGroup,
    onOpenRxMenu,
    onOpenDocMenu,
    onOpenAttachment,
    onOpenAttachmentMenu,
  });

  const isMedical =
    typeof clinical?.isMedicalAttention === "function"
      ? clinical.isMedicalAttention(att)
      : true;
  const identity = classifyAttentionIdentity(att, { isMedical });

  return el(
    "div",
    {
      className: [
        "att-card",
        identity.cssClass,
        isPinned ? "is-pinned" : "",
        att.flags.enmendada ? "is-amended" : "",
        att.isScheduledOnly ? "is-scheduled-only" : "",
      ]
        .filter(Boolean)
        .join(" "),
      role: "option",
      "aria-selected": String(isPinned),
      dataset: { id: att.id, attKind: identity.kind },
      onClick: () => onPin(att),
      onDblclick: () => onExpand(att),
    },
    [
      el("div", { className: "att-top" }, [
        el("div", { className: "att-name-wrap" }, [
          el(
            "span",
            {
              className: `att-kind-icon ${identity.cssClass}`,
              title: identity.label,
              "aria-hidden": "true",
            },
            [svgIcon(identity.icon, 11)]
          ),
          topLeftNode,
          el(
            "span",
            { className: "att-status-slot", dataset: { statusSlot: att.id } },
            statusBadge ? [statusBadge] : []
          ),
          el(
            "span",
            { className: "att-lock-slot", dataset: { lockSlot: att.id } },
            shouldShowSeparateLock(att, clinical) ? [buildOpenLockNode()] : []
          ),
          att.flags.enmendada && buildAmendedBadgeNode(),
          el(
            "span",
            { className: "att-draft-slot", dataset: { draftSlot: att.id } },
            buildDraftMarkNodes(typeof getDraftState === "function" ? getDraftState(att) : null)
          ),
        ]),
        el("span", { className: "att-date", text: dateLabel }),
      ]),
      el("div", { className: "att-meta" }, [
        el("div", { className: "att-meta-left" }, leftMetaNodes),
        el(
          "div",
          { className: "att-doc-icons", dataset: { docSlot: att.id } },
          docIcons
        ),
      ]),
    ]
  );
}
