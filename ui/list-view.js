/**
 * Ultra-dense, scannable master list of previous attentions.
 * Main view shows strictly: Nombre Apellidos, RUT, Edad, Fecha, Hora.
 */
import { el, buildHighlightedNodes } from "./dom.js";
import { ELOISA_SERVER_CAP } from "./store.js";

function buildDocIconButtons(att, { clinical, onOpenDocGroup }) {
  const docs = clinical.getEmittedDocuments(att);
  if (!docs.length) return null;

  const byKind = new Map();
  for (const d of docs) {
    if (!byKind.has(d.kind)) byKind.set(d.kind, []);
    byKind.get(d.kind).push(d);
  }

  const meta = {
    receta: { code: "Rx", cls: "doc-icon-rx", title: "Imprimir / ver Receta PDF" },
    orden: { code: "OA", cls: "doc-icon-oa", title: "Imprimir / ver Orden de atención PDF" },
    interconsulta: { code: "IC", cls: "doc-icon-ic", title: "Imprimir / ver Interconsulta PDF" },
    examen: { code: "Ex", cls: "doc-icon-ex", title: "Imprimir / ver Orden de examen PDF" },
  };

  const buttons = [];
  for (const kind of ["receta", "orden", "interconsulta", "examen"]) {
    const group = byKind.get(kind);
    if (!group || !group.length) continue;
    const cfg = meta[kind];
    const label = group.length > 1 ? `${cfg.code}${group.length}` : cfg.code;
    const tooltip = `${cfg.title}: ${group.map((g) => g.label).join(" | ")}`;

    buttons.push(
      el("button", {
        className: `doc-icon-btn ${cfg.cls}`,
        type: "button",
        text: label,
        title: tooltip,
        onClick: (e) => {
          e.stopPropagation();
          onOpenDocGroup(att, group);
        },
      })
    );
  }

  if (!buttons.length) return null;
  return el("span", { className: "att-doc-icons" }, buttons);
}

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
    // Inside a single patient's history or grouped patient sub-list
    topLeftNode = el(
      "span",
      { className: "att-patient" },
      buildHighlightedNodes(att.tipoDeAtencion || "Atención clínica", query)
    );
    const provider = att.funcionarios[0]?.nombre || "";
    if (provider) {
      leftMetaNodes.push(el("span", { className: "att-sub-item", text: provider }));
    }
    if (att.diagnosticos[0]) {
      const dxLabel = clinical.getPrimaryDiagnosisLabel(att.diagnosticos[0]);
      if (dxLabel) {
        leftMetaNodes.push(
          el("span", { className: "att-sub-item phi" }, buildHighlightedNodes(dxLabel, query))
        );
      }
    }
  } else {
    // Strictly: Nombre Apellidos + Fecha Hora on line 1; RUT · Edad + mini doc icons on line 2
    topLeftNode = el(
      "span",
      { className: "att-patient phi" },
      buildHighlightedNodes(att.patientName, query)
    );
    if (att.rutFormatted) {
      leftMetaNodes.push(
        el("span", { className: "att-rut phi" }, buildHighlightedNodes(att.rutFormatted, query))
      );
    }
    if (att.ageText) {
      leftMetaNodes.push(el("span", { className: "att-age", text: `· ${att.ageText}` }));
    }
  }

  const docIcons = buildDocIconButtons(att, { clinical, onOpenDocGroup });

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
        topLeftNode,
        el("span", { className: "att-date", text: dateLabel }),
      ]),
      (leftMetaNodes.length > 0 || docIcons) &&
        el("div", { className: "att-meta" }, [
          el("span", { className: "att-meta-left" }, leftMetaNodes),
          docIcons,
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

  dom.listLoading.classList.toggle("hidden", !loading);
  dom.listLoadingText.textContent = isHistory
    ? "Cargando historial del paciente…"
    : "Cargando tus atenciones…";

  const hitCap = !loading && !error && rawCount >= ELOISA_SERVER_CAP;
  dom.listCapWarning.classList.toggle("hidden", !hitCap);
  if (hitCap) {
    dom.listCapWarning.textContent =
      "Tope de 600 atenciones de Eloísa alcanzado. Acota el rango de fechas para ver anteriores.";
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
              el(
                "span",
                { className: "att-patient phi" },
                buildHighlightedNodes(group.patientName, state.searchQuery)
              ),
              el("span", {
                className: "patient-group-count",
                text: `${group.attentions.length}`,
              }),
            ]),
            el("div", { className: "att-meta" }, [
              group.rutFormatted &&
                el(
                  "span",
                  { className: "att-rut phi" },
                  buildHighlightedNodes(group.rutFormatted, state.searchQuery)
                ),
              group.ageText && el("span", { className: "att-age", text: group.ageText }),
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
