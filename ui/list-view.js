/**
 * Encapsulated master list view with progressive rendering (zero module-level mutable state).
 */
import { el, svgIcon, buildHighlightedNodes } from "./dom.js";
import { ELOISA_SERVER_CAP } from "./store.js";

export const INITIAL_RENDER_LIMIT = 80;
export const RENDER_INCREMENT = 80;

const DOC_KIND_META = [
  { kind: "receta", code: "Rx", name: "Receta", cls: "doc-icon-rx" },
  { kind: "orden", code: "OA", name: "Orden de atención", cls: "doc-icon-oa" },
  { kind: "interconsulta", code: "IC", name: "Interconsulta", cls: "doc-icon-ic" },
  { kind: "examen", code: "Ex", name: "Exámenes", cls: "doc-icon-ex" },
];

function buildOpenLockNode(title = "Atención abierta (aún no cerrada)") {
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

function cleanDocMenuLabel(doc) {
  return String(doc?.label || doc?.code || "Documento")
    .replace(/^Orden(?:\s+de)?\s+atenci[oó]n:\s*/i, "")
    .replace(/^Interconsulta:\s*/i, "")
    .trim();
}

export function buildDocMiniButtons(
  att,
  {
    clinical,
    onOpenDocGroup,
    onOpenRxMenu = null,
    onOpenDocMenu = null,
    onOpenAttachment = null,
    onOpenAttachmentMenu = null,
  }
) {
  const docs = clinical.getEmittedDocuments(att);
  const attachments = Array.isArray(att?.archivosAdjuntos) ? att.archivosAdjuntos : [];
  if (!docs.length && !attachments.length) return [];

  const byKind = new Map();
  for (const d of docs) {
    if (!byKind.has(d.kind)) byKind.set(d.kind, []);
    byKind.get(d.kind).push(d);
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
          ? `Receta (clic para ver texto rápido o imprimir PDF): ${summary}`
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
        onClick: (e) => {
          e.stopPropagation();
          if (useRxMenu) {
            onOpenRxMenu(att, group, e.currentTarget);
          } else if (useDocMenu) {
            onOpenDocMenu(att, meta, group, e.currentTarget);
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
      .map((a) =>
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
        onClick: (e) => {
          e.stopPropagation();
          if (useAttachMenu) {
            onOpenAttachmentMenu(att, attachments, e.currentTarget);
          } else if (typeof onOpenAttachment === "function") {
            onOpenAttachment(att, first);
          }
        },
      })
    );
  }
  return buttons;
}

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

const ICON_STATUS_META = Object.freeze({
  completado: { icon: "check", size: 11, title: "Completado" },
  iniciado: { icon: "unlock", size: 10.5, title: "Iniciado (atención abierta)" },
  inasistente: { icon: "userX", size: 11, title: "Inasistente" },
  agendado: { icon: "calendar", size: 10.5, title: "Agendado" },
  espera: { icon: "clock", size: 10.5, title: "En espera" },
  pendiente: { icon: "clock", size: 10.5, title: "Pendiente" },
  cancelado: { icon: "ban", size: 10.5, title: "Cancelado" },
});

function buildStatusBadgeNode(att, clinical) {
  const status = resolveRowStatus(att, clinical);
  if (!status || !status.label) return null;
  const key = status.key || "agendado";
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

function shouldShowSeparateLock(att, clinical) {
  if (!att?.flags?.abierta) return false;
  const status = resolveRowStatus(att, clinical);
  // Avoid duplicating the amber unlock icon when the status slot already displays Iniciado
  return status?.key !== "iniciado";
}

export function updateRowIndicators(
  listEl,
  att,
  {
    clinical,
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
}

export function syncListSelectionClasses(listEl, state) {
  const cards = listEl.querySelectorAll(".att-card[data-id]");
  for (const card of cards) {
    const id = Number(/** @type {HTMLElement} */ (card).dataset.id);
    card.classList.toggle("is-pinned", state.pinnedId === id);
    card.setAttribute("aria-selected", String(state.pinnedId === id));
  }
}

function buildCompactRow(
  att,
  {
    state,
    clinical,
    compactPatient,
    onPin,
    onExpand,
    onOpenDocGroup,
    onOpenRxMenu = null,
    onOpenDocMenu = null,
    onOpenAttachment = null,
    onOpenAttachmentMenu = null,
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
      leftMetaNodes.push(el("span", { className: "att-sub-item", text: provider }));
    }
    if (att.diagnosticos[0]) {
      const dxLabel = clinical.getPrimaryDiagnosisLabel(att.diagnosticos[0]);
      if (dxLabel) {
        if (leftMetaNodes.length) {
          leftMetaNodes.push(el("span", { className: "att-meta-sep", text: "·" }));
        }
        leftMetaNodes.push(
          el("span", { className: "att-sub-item phi" }, buildHighlightedNodes(dxLabel, query))
        );
      }
    }
  } else {
    const shortName = clinical.formatShortPatientName(att.patientName);
    topLeftNode = el(
      "span",
      { className: "att-patient phi", title: att.patientName },
      buildHighlightedNodes(shortName, query)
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
  leftMetaNodes.unshift(
    el(
      "span",
      { className: "att-status-slot", dataset: { statusSlot: att.id } },
      statusBadge ? [statusBadge] : []
    )
  );

  const docIcons = buildDocMiniButtons(att, {
    clinical,
    onOpenDocGroup,
    onOpenRxMenu,
    onOpenDocMenu,
    onOpenAttachment,
    onOpenAttachmentMenu,
  });

  return el(
    "div",
    {
      className: [
        "att-card",
        isPinned ? "is-pinned" : "",
        att.flags.enmendada ? "is-amended" : "",
        att.isScheduledOnly ? "is-scheduled-only" : "",
      ]
        .filter(Boolean)
        .join(" "),
      role: "option",
      "aria-selected": String(isPinned),
      dataset: { id: att.id },
      onClick: () => onPin(att),
      onDblclick: () => onExpand(att),
    },
    [
      el("div", { className: "att-top" }, [
        el("div", { className: "att-name-wrap" }, [
          topLeftNode,
          el(
            "span",
            { className: "att-lock-slot", dataset: { lockSlot: att.id } },
            shouldShowSeparateLock(att, clinical) ? [buildOpenLockNode()] : []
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

export function createListView({ dom, store, clinical, callbacks }) {
  /** @type {{items: any[], renderedCount: number, rowBase: any, compactPatient: boolean}} */
  let progressive = {
    items: [],
    renderedCount: 0,
    rowBase: null,
    compactPatient: false,
  };

  /** @type {{ el: HTMLElement, anchor: HTMLElement | null } | null} */
  let openRxPopover = null;

  function closeMenus() {
    if (!openRxPopover) return false;
    if (openRxPopover.anchor) {
      openRxPopover.anchor.setAttribute("aria-expanded", "false");
    }
    openRxPopover.el.remove();
    openRxPopover = null;
    return true;
  }

  function positionAndMountPopover(menuEl, anchorEl, { minW = 196, estH = 74 } = {}) {
    if (anchorEl && typeof anchorEl.getBoundingClientRect === "function") {
      const rect = anchorEl.getBoundingClientRect();
      const vw = (typeof window !== "undefined" && window.innerWidth) || 400;
      const vh = (typeof window !== "undefined" && window.innerHeight) || 640;
      const menuW = minW;
      const menuH = estH;
      const preferBelow = rect.bottom + 4 + menuH <= vh - 8;
      const top = preferBelow ? rect.bottom + 4 : Math.max(8, rect.top - menuH - 4);
      const left = Math.max(8, Math.min(rect.right - menuW, vw - menuW - 8));
      menuEl.style.top = `${Math.round(top)}px`;
      menuEl.style.left = `${Math.round(left)}px`;
    }
    if (anchorEl) anchorEl.setAttribute("aria-expanded", "true");
    if (typeof document !== "undefined" && document.body) {
      document.body.appendChild(menuEl);
    }
    openRxPopover = { el: menuEl, anchor: anchorEl || null };
  }

  function openRxMenu(att, group, anchorEl) {
    if (typeof callbacks.onOpenRxText !== "function") {
      if (callbacks.onOpenDocGroup) callbacks.onOpenDocGroup(att, group);
      return;
    }
    if (openRxPopover && openRxPopover.anchor === anchorEl) {
      closeMenus();
      return;
    }
    closeMenus();

    const menuEl = el(
      "div",
      {
        className: "print-menu list-rx-popover",
        role: "menu",
        "aria-label": "Opciones de receta",
      },
      [
        el(
          "button",
          {
            className: "print-menu-item doc-rx-menu-item",
            type: "button",
            role: "menuitem",
            dataset: { rxMenuAction: "text" },
            onClick: (e) => {
              e.preventDefault();
              e.stopPropagation();
              closeMenus();
              callbacks.onOpenRxText(att, group);
            },
          },
          [svgIcon("fileText", 12), el("span", { text: "Ver texto rápido (sin PDF)" })]
        ),
        el(
          "button",
          {
            className: "print-menu-item doc-rx-menu-item",
            type: "button",
            role: "menuitem",
            dataset: { rxMenuAction: "pdf" },
            onClick: (e) => {
              e.preventDefault();
              e.stopPropagation();
              closeMenus();
              if (callbacks.onOpenDocGroup) callbacks.onOpenDocGroup(att, group);
            },
          },
          [svgIcon("printer", 12), el("span", { text: "Imprimir / ver PDF" })]
        ),
      ]
    );

    positionAndMountPopover(menuEl, anchorEl, { minW: 196, estH: 74 });
  }

  function openDocGroupMenu(att, meta, group, anchorEl) {
    if (openRxPopover && openRxPopover.anchor === anchorEl) {
      closeMenus();
      return;
    }
    closeMenus();

    const items = group.map((doc) =>
      el(
        "button",
        {
          className: "print-menu-item doc-group-menu-item",
          type: "button",
          role: "menuitem",
          dataset: { docMenuItem: String(doc.id || doc.label) },
          onClick: (e) => {
            e.preventDefault();
            e.stopPropagation();
            closeMenus();
            if (callbacks.onOpenDocGroup) callbacks.onOpenDocGroup(att, [doc]);
          },
        },
        [
          svgIcon("printer", 12),
          el("span", { className: "doc-group-menu-copy" }, [
            el("span", { className: "doc-group-menu-main phi", text: cleanDocMenuLabel(doc) }),
            doc.sublabel &&
              el("span", { className: "doc-group-menu-sub", text: doc.sublabel }),
          ]),
        ]
      )
    );

    if (group.length > 1) {
      items.push(
        el(
          "button",
          {
            className: "print-menu-item doc-group-menu-all",
            type: "button",
            role: "menuitem",
            dataset: { docMenuAction: "all" },
            onClick: (e) => {
              e.preventDefault();
              e.stopPropagation();
              closeMenus();
              if (callbacks.onOpenDocGroup) callbacks.onOpenDocGroup(att, group);
            },
          },
          [svgIcon("printer", 12), el("span", { text: `Imprimir todos (${group.length})` })]
        )
      );
    }

    const menuEl = el(
      "div",
      {
        className: "print-menu list-rx-popover list-doc-popover",
        role: "menu",
        "aria-label": `Detalle de ${meta.name}`,
      },
      items
    );
    positionAndMountPopover(menuEl, anchorEl, {
      minW: 236,
      estH: Math.min(260, items.length * 42 + 12),
    });
  }

  function openAttachmentsMenu(att, attachments, anchorEl) {
    if (openRxPopover && openRxPopover.anchor === anchorEl) {
      closeMenus();
      return;
    }
    closeMenus();

    const items = attachments.map((doc) =>
      el(
        "button",
        {
          className: "print-menu-item doc-group-menu-item",
          type: "button",
          role: "menuitem",
          disabled: Boolean(doc.restricted),
          dataset: { attachMenuItem: doc.pathAzure },
          onClick: (e) => {
            e.preventDefault();
            e.stopPropagation();
            closeMenus();
            if (typeof callbacks.onOpenAttachment === "function") {
              callbacks.onOpenAttachment(att, doc);
            }
          },
        },
        [
          svgIcon("fileText", 12),
          el("span", { className: "doc-group-menu-copy" }, [
            el("span", {
              className: "doc-group-menu-main",
              text: doc.studyType?.isSpecific ? doc.studyType.label : "Archivo adjunto",
            }),
            el("span", { className: "doc-group-menu-sub phi", text: doc.fileName }),
          ]),
        ]
      )
    );

    const menuEl = el(
      "div",
      {
        className: "print-menu list-rx-popover list-doc-popover",
        role: "menu",
        "aria-label": "Archivos adjuntos de la atención",
      },
      items
    );
    positionAndMountPopover(menuEl, anchorEl, {
      minW: 244,
      estH: Math.min(260, items.length * 44 + 12),
    });
  }

  function onDocPointerDown(e) {
    if (!openRxPopover) return;
    const target = /** @type {Node | null} */ (e.target);
    if (target && (openRxPopover.el.contains(target) || openRxPopover.anchor?.contains(target))) {
      return;
    }
    closeMenus();
  }

  function onListScroll() {
    if (openRxPopover) closeMenus();
  }

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("pointerdown", onDocPointerDown);
  }
  if (dom.attentionList && typeof dom.attentionList.addEventListener === "function") {
    dom.attentionList.addEventListener("scroll", onListScroll, { passive: true });
  }

  function destroy() {
    closeMenus();
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("pointerdown", onDocPointerDown);
    }
    if (dom.attentionList && typeof dom.attentionList.removeEventListener === "function") {
      dom.attentionList.removeEventListener("scroll", onListScroll);
    }
  }

  const rxMenuHandler = typeof callbacks.onOpenRxText === "function" ? openRxMenu : null;
  const docMenuHandler = openDocGroupMenu;
  const attachMenuHandler =
    typeof callbacks.onOpenAttachment === "function" ? openAttachmentsMenu : null;

  function appendNextFlatSlice(count = RENDER_INCREMENT) {
    const { items, renderedCount, rowBase, compactPatient } = progressive;
    if (!rowBase || renderedCount >= items.length) return false;

    const existingBtn = dom.attentionList.querySelector(".list-load-more");
    if (existingBtn) existingBtn.remove();

    const nextEnd = Math.min(items.length, renderedCount + count);
    const frag = document.createDocumentFragment();
    for (let i = renderedCount; i < nextEnd; i += 1) {
      frag.appendChild(buildCompactRow(items[i], { ...rowBase, compactPatient }));
    }

    progressive.renderedCount = nextEnd;

    if (nextEnd < items.length) {
      const remaining = items.length - nextEnd;
      frag.appendChild(
        el("button", {
          className: "list-load-more",
          type: "button",
          text: `Mostrar más (${remaining} restantes)`,
          onClick: () => appendNextFlatSlice(RENDER_INCREMENT),
        })
      );
    }

    dom.attentionList.appendChild(frag);
    return true;
  }

  function appendMoreIfNearBottom() {
    if (progressive.renderedCount >= progressive.items.length) return false;
    const listEl = dom.attentionList;
    if (listEl.scrollTop + listEl.clientHeight < listEl.scrollHeight - 160) {
      return false;
    }
    return appendNextFlatSlice(RENDER_INCREMENT);
  }

  function ensureRendered(attId) {
    if (!progressive.items.length || progressive.renderedCount >= progressive.items.length) {
      return;
    }
    const targetIdx = progressive.items.findIndex((a) => a.id === attId);
    if (targetIdx >= progressive.renderedCount) {
      appendNextFlatSlice(targetIdx - progressive.renderedCount + 20);
    }
  }

  function render() {
    closeMenus();
    const { state } = store;
    const isHistory = state.mode === "patientHistory";
    const loading = isHistory ? state.patientLoading : state.myLoading;
    const error = isHistory ? state.patientError : state.myError;
    const rawCount = isHistory ? state.patientRawCount : state.myRawCount;
    const flaggedCap = isHistory ? state.patientHitCap : state.myHitCap;

    dom.listLoading.classList.toggle("hidden", !loading);
    if (loading) {
      if (isHistory) {
        dom.listLoadingText.textContent = "Cargando historial del paciente…";
      } else if (state.datePresetDays > 100 || state.datePresetDays === -1) {
        dom.listLoadingText.textContent = "Cargando atenciones en tramos de 90 días…";
      } else {
        dom.listLoadingText.textContent = "Cargando tus atenciones…";
      }
    }

    const hitCap =
      !loading &&
      !error &&
      (flaggedCap === true || (flaggedCap == null && rawCount >= ELOISA_SERVER_CAP));
    dom.listCapWarning.classList.toggle("hidden", !hitCap);
    if (hitCap) {
      dom.listCapWarning.textContent =
        "Tope de 600 atenciones por tramo en Eloísa alcanzado. Acota el rango de fechas para ver todas.";
    }

    dom.listError.classList.toggle("hidden", !error);
    dom.listError.textContent = error || "";

    const visible = store.getVisibleAttentions();
    const groups = clinical.groupByPatient(visible);

    if (dom.resultCount) {
      dom.resultCount.textContent = isHistory
        ? `${visible.length} at.`
        : `${visible.length} · ${groups.length}p`;
      dom.resultCount.title = isHistory
        ? `${visible.length} atenciones`
        : `${visible.length} atenciones · ${groups.length} pacientes`;
    }

    progressive = { items: [], renderedCount: 0, rowBase: null, compactPatient: false };
    dom.attentionList.replaceChildren();

    if (!visible.length && !loading) {
      const hasClinicalFilter = Boolean(
        state.statusFilter || state.attentionTypeFilter || state.icFilter
      );
      const canGlobalRutLookup =
        typeof clinical.isLikelyRutQuery === "function" &&
        clinical.isLikelyRutQuery(state.searchQuery) &&
        typeof callbacks.onLookupRut === "function";
      const emptyMsg = state.searchQuery
        ? `Sin resultados en tu lista para "${state.searchQuery}".`
        : hasClinicalFilter
        ? "Sin atenciones que coincidan con los filtros activos."
        : isHistory
        ? "Sin atenciones registradas en este rango. Prueba ampliar a 2 o 5 años."
        : "No hay atenciones en este rango de fechas.";

      if (canGlobalRutLookup) {
        const formatted = clinical.formatRut(state.searchQuery);
        dom.attentionList.appendChild(
          el("div", { className: "list-empty list-empty-rut" }, [
            el("p", { className: "list-empty-msg", text: emptyMsg }),
            el("button", {
              className: "list-rut-lookup-btn",
              type: "button",
              text: `🔎 Buscar RUN ${formatted} en todo Eloísa`,
              onClick: () => callbacks.onLookupRut(state.searchQuery),
            }),
            el("p", {
              className: "list-empty-sub",
              text: "Abre el historial completo del paciente aunque nunca lo hayas atendido.",
            }),
          ])
        );
      } else {
        dom.attentionList.appendChild(el("div", { className: "list-empty", text: emptyMsg }));
      }
      return;
    }

    const rowBase = {
      state,
      clinical,
      onPin: callbacks.onPin,
      onExpand: callbacks.onExpand,
      onOpenDocGroup: callbacks.onOpenDocGroup,
      onOpenRxMenu: rxMenuHandler,
      onOpenDocMenu: docMenuHandler,
      onOpenAttachment: callbacks.onOpenAttachment || null,
      onOpenAttachmentMenu: attachMenuHandler,
    };

    if (!isHistory && state.viewMode === "patients") {
      const frag = document.createDocumentFragment();
      for (const group of groups) {
        const isExpanded =
          state.expandedPatients.has(group.key) || groups.length <= 3;
        const shortGroupName = clinical.formatShortPatientName(group.patientName);
        const compactAge = clinical.formatCompactAge(group.ageText);
        const hasOpen = group.attentions.some((a) => a.flags.abierta);

        const header = el(
          "button",
          {
            className: "patient-group-header",
            type: "button",
            onClick: () => callbacks.onTogglePatientGroup(group.key),
          },
          [
            el("div", { className: "patient-group-main" }, [
              el("div", { className: "att-top" }, [
                el("div", { className: "att-name-wrap" }, [
                  el(
                    "span",
                    { className: "att-patient phi", title: group.patientName },
                    buildHighlightedNodes(shortGroupName, state.searchQuery)
                  ),
                  hasOpen && buildOpenLockNode("Tiene al menos una atención abierta"),
                ]),
                el("span", {
                  className: "patient-group-count",
                  text: `${group.attentions.length}`,
                }),
              ]),
              el("div", { className: "att-meta" }, [
                el("div", { className: "att-meta-left" }, [
                  group.rutFormatted &&
                    el(
                      "span",
                      { className: "att-rut phi" },
                      buildHighlightedNodes(group.rutFormatted, state.searchQuery)
                    ),
                  group.rutFormatted &&
                    compactAge &&
                    el("span", { className: "att-meta-sep", text: "·" }),
                  compactAge &&
                    el("span", { className: "att-age", text: compactAge, title: group.ageText }),
                ]),
                el("span", {
                  className: "att-date",
                  text: clinical.formatCompactDateTime(group.latestAttention.fechaRaw),
                }),
              ]),
            ]),
          ]
        );

        const groupNode = el("div", { className: "patient-group" }, [header]);
        if (isExpanded) {
          groupNode.appendChild(
            el(
              "div",
              { className: "patient-group-items" },
              group.attentions.map((att) =>
                buildCompactRow(att, { ...rowBase, compactPatient: true })
              )
            )
          );
        }
        frag.appendChild(groupNode);
      }
      dom.attentionList.appendChild(frag);
      return;
    }

    progressive = {
      items: visible,
      renderedCount: 0,
      rowBase,
      compactPatient: isHistory,
    };
    appendNextFlatSlice(INITIAL_RENDER_LIMIT);
  }

  function syncSelection() {
    syncListSelectionClasses(dom.attentionList, store.state);
  }

  function updateRow(att) {
    updateRowIndicators(dom.attentionList, att, {
      clinical,
      onOpenDocGroup: callbacks.onOpenDocGroup,
      onOpenRxMenu: rxMenuHandler,
      onOpenDocMenu: docMenuHandler,
      onOpenAttachment: callbacks.onOpenAttachment || null,
      onOpenAttachmentMenu: attachMenuHandler,
    });
  }

  return {
    render,
    syncSelection,
    updateRow,
    appendMoreIfNearBottom,
    ensureRendered,
    closeMenus,
    destroy,
  };
}
