/**
 * Ultra-dense, scannable master list of previous attentions.
 * Main view shows: Nombre + 1 apellido (+ candado abierto si no cerrada),
 * Fecha/Hora, RUT · Edad compacta, and tiny clickable Rx / OA / IC / Ex PDF icons.
 */
import { el, svgIcon, buildHighlightedNodes } from "./dom.js";
import { ELOISA_SERVER_CAP } from "./store.js";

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

export function buildDocMiniButtons(att, { clinical, onOpenDocGroup }) {
  const docs = clinical.getEmittedDocuments(att);
  if (!docs.length) return [];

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
    buttons.push(
      el("button", {
        className: `doc-icon-btn ${meta.cls}`,
        type: "button",
        text: meta.code,
        title: `${meta.name} (clic para ver/imprimir PDF): ${summary}`,
        "aria-label": `Imprimir ${meta.name}`,
        onClick: (e) => {
          e.stopPropagation();
          if (onOpenDocGroup) onOpenDocGroup(att, group);
        },
      })
    );
  }
  return buttons;
}

export function updateRowIndicators(listEl, att, { clinical, onOpenDocGroup }) {
  if (!listEl || !att) return;
  const docSlots = listEl.querySelectorAll(`[data-doc-slot="${att.id}"]`);
  for (const slot of docSlots) {
    const buttons = buildDocMiniButtons(att, { clinical, onOpenDocGroup });
    slot.replaceChildren(...buttons);
  }
  const lockSlots = listEl.querySelectorAll(`[data-lock-slot="${att.id}"]`);
  for (const slot of lockSlots) {
    if (att.flags?.abierta) {
      slot.replaceChildren(buildOpenLockNode());
    } else {
      slot.replaceChildren();
    }
  }
}

export const updateRowDocIcons = updateRowIndicators;

function buildCompactRow(
  att,
  { state, clinical, compactPatient, onPin, onExpand, onHover, onLeave, onOpenDocGroup }
) {
  const isPinned = state.pinnedId === att.id;
  const isPreviewed = state.pinnedId == null && state.previewedId === att.id;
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
  }

  const docIcons = buildDocMiniButtons(att, { clinical, onOpenDocGroup });

  return el(
    "div",
    {
      className: [
        "att-card",
        isPinned ? "is-pinned" : "",
        isPreviewed ? "is-previewed" : "",
        att.flags.enmendada ? "is-amended" : "",
      ]
        .filter(Boolean)
        .join(" "),
      role: "option",
      "aria-selected": String(isPinned || isPreviewed),
      dataset: { id: att.id },
      onClick: () => onPin(att),
      onDblclick: () => onExpand(att),
      onMouseenter: () => onHover(att),
      onMouseleave: () => onLeave(),
    },
    [
      el("div", { className: "att-top" }, [
        el("div", { className: "att-name-wrap" }, [
          topLeftNode,
          el(
            "span",
            { className: "att-lock-slot", dataset: { lockSlot: att.id } },
            att.flags.abierta ? [buildOpenLockNode()] : []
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

export function renderAttentionList({ dom, store, clinical, callbacks }) {
  const { state } = store;
  const isHistory = state.mode === "patientHistory";
  const loading = isHistory ? state.patientLoading : state.myLoading;
  const error = isHistory ? state.patientError : state.myError;
  const rawCount = isHistory ? state.patientRawCount : state.myRawCount;
  const flaggedCap = isHistory ? state.patientHitCap : state.myHitCap;

  dom.listLoading.classList.toggle("hidden", !loading);
  dom.listLoadingText.textContent = isHistory
    ? "Cargando historial del paciente…"
    : "Cargando tus atenciones…";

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

  dom.attentionList.replaceChildren();

  if (!visible.length && !loading) {
    const emptyMsg = state.searchQuery
      ? `Sin resultados para "${state.searchQuery}".`
      : "No hay atenciones en este rango de fechas.";
    dom.attentionList.appendChild(
      el("div", { className: "list-empty", text: emptyMsg })
    );
    return;
  }

  const frag = document.createDocumentFragment();
  const rowBase = {
    state,
    clinical,
    onPin: callbacks.onPin,
    onExpand: callbacks.onExpand,
    onHover: callbacks.onHover,
    onLeave: callbacks.onLeave,
    onOpenDocGroup: callbacks.onOpenDocGroup,
  };

  if (!isHistory && state.viewMode === "patients") {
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
          onMouseenter: () => {
            if (group.latestAttention) callbacks.onHover(group.latestAttention);
          },
          onMouseleave: () => callbacks.onLeave(),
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
  } else {
    for (const att of visible) {
      frag.appendChild(
        buildCompactRow(att, { ...rowBase, compactPatient: isHistory })
      );
    }
  }

  dom.attentionList.appendChild(frag);
}

export function syncListSelectionClasses(listEl, state) {
  const cards = listEl.querySelectorAll(".att-card[data-id]");
  for (const card of cards) {
    const id = Number(card.dataset.id);
    card.classList.toggle("is-pinned", state.pinnedId === id);
    card.classList.toggle(
      "is-previewed",
      state.pinnedId == null && state.previewedId === id
    );
    card.setAttribute(
      "aria-selected",
      String(state.pinnedId === id || state.previewedId === id)
    );
  }
}
