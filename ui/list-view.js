/**
 * Renders the master list of previous attentions (chronological or grouped by patient).
 */
import { el, buildHighlightedNodes } from "./dom.js";
import { ELOISA_SERVER_CAP } from "./store.js";

function buildAttentionCard(att, { state, clinical, compactPatient, onPin, onExpand, onHover, onLeave }) {
  const isPinned = state.pinnedId === att.id;
  const isPreviewed = state.pinnedId == null && state.previewedId === att.id;
  const query = state.searchQuery;

  const primaryDiag = att.diagnosticos[0]
    ? [att.diagnosticos[0].clasificacion, att.diagnosticos[0].descripcion]
        .filter(Boolean)
        .join(" — ")
    : "";

  const snippet = att.anamnesis[0]
    ? att.anamnesis[0].historia || att.anamnesis[0].motivo
    : att.observacionPostCierre || att.actividades[0]?.descripcion || "";

  const badges = [];
  if (att.flags.esUrgencia) {
    badges.push(el("span", { className: "badge badge-red", text: "Urgencia" }));
  }
  if (att.flags.esAuge) {
    badges.push(el("span", { className: "badge badge-blue", text: "GES" }));
  }
  if (att.flags.esENO) {
    badges.push(el("span", { className: "badge badge-amber", text: "ENO" }));
  }
  if (att.flags.enmendada) {
    badges.push(el("span", { className: "badge badge-amber", text: "Enmendada" }));
  }
  if (att.flags.incompleta) {
    badges.push(el("span", { className: "badge badge-amber", text: "En curso" }));
  }
  for (const sig of clinical.getFollowUpSignals(att)) {
    badges.push(
      el("span", { className: `badge badge-${sig.tone}`, text: sig.label })
    );
  }

  const metaParts = [];
  if (!compactPatient) {
    if (att.rutFormatted) {
      metaParts.push(
        el("span", { className: "phi" }, buildHighlightedNodes(att.rutFormatted, query))
      );
    }
    if (att.ageText) metaParts.push(el("span", { text: `· ${att.ageText}` }));
  }
  if (att.tipoDeAtencion) {
    metaParts.push(
      el("span", {
        text: compactPatient ? att.tipoDeAtencion : `· ${att.tipoDeAtencion}`,
      })
    );
  }
  if (state.mode === "patientHistory" && att.funcionarios[0]?.nombre) {
    metaParts.push(el("span", { text: `· ${att.funcionarios[0].nombre}` }));
  }

  const titleText = compactPatient
    ? att.tipoDeAtencion || "Atención clínica"
    : att.patientName;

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
        el(
          "span",
          { className: compactPatient ? "att-patient" : "att-patient phi" },
          buildHighlightedNodes(titleText, query)
        ),
        el("span", {
          className: "att-date",
          text: clinical.formatRelativeDay(att.fechaRaw),
        }),
      ]),
      (metaParts.length > 0 || badges.length > 0) &&
        el("div", { className: "att-meta" }, [...metaParts, ...badges]),
      primaryDiag &&
        el(
          "div",
          { className: "att-diag phi" },
          buildHighlightedNodes(primaryDiag, query)
        ),
      snippet &&
        el(
          "div",
          { className: "att-snippet phi" },
          buildHighlightedNodes(snippet, query)
        ),
    ]
  );
}

export function renderAttentionList({
  dom,
  store,
  clinical,
  callbacks,
}) {
  const { state } = store;
  const isHistory = state.mode === "patientHistory";
  const loading = isHistory ? state.patientLoading : state.myLoading;
  const error = isHistory ? state.patientError : state.myError;
  const rawCount = isHistory ? state.patientRawCount : state.myRawCount;

  dom.listLoading.classList.toggle("hidden", !loading);
  dom.listLoadingText.textContent = isHistory
    ? "Cargando historial completo del paciente…"
    : "Cargando tus atenciones previas…";

  const hitCap = !loading && !error && rawCount >= ELOISA_SERVER_CAP;
  dom.listCapWarning.classList.toggle("hidden", !hitCap);
  if (hitCap) {
    dom.listCapWarning.textContent =
      "Eloísa devolvió el tope de 600 atenciones. Acota el rango de fechas para no perder registros anteriores.";
  }

  dom.listError.classList.toggle("hidden", !error);
  dom.listError.textContent = error || "";

  const visible = store.getVisibleAttentions();
  const groups = clinical.groupByPatient(visible);

  if (dom.resultCount) {
    dom.resultCount.textContent = isHistory
      ? `${visible.length} atenci${visible.length === 1 ? "ón" : "ones"}`
      : `${visible.length} at. · ${groups.length} pac.`;
  }

  dom.attentionList.replaceChildren();

  if (!visible.length && !loading) {
    const emptyMsg = state.searchQuery
      ? `No se encontraron atenciones para "${state.searchQuery}".`
      : "No hay atenciones registradas en este rango de fechas. Prueba ampliando el período (90d o 1 año).";
    dom.attentionList.appendChild(
      el("div", { className: "list-empty", text: emptyMsg })
    );
    return;
  }

  const frag = document.createDocumentFragment();
  const cardBase = {
    state,
    clinical,
    onPin: callbacks.onPin,
    onExpand: callbacks.onExpand,
    onHover: callbacks.onHover,
    onLeave: callbacks.onLeave,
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
            el(
              "div",
              { className: "att-patient phi" },
              buildHighlightedNodes(group.patientName, state.searchQuery)
            ),
            el("div", { className: "att-meta" }, [
              group.rutFormatted &&
                el(
                  "span",
                  { className: "phi" },
                  buildHighlightedNodes(group.rutFormatted, state.searchQuery)
                ),
              group.ageText && el("span", { text: `· ${group.ageText}` }),
              el("span", {
                text: `· Última: ${clinical.formatDisplayDate(
                  group.latestAttention.fechaRaw
                )}`,
              }),
            ]),
          ]),
          el("span", {
            className: "patient-group-count",
            text: `${group.attentions.length} at.`,
          }),
        ]
      );

      const groupNode = el("div", { className: "patient-group" }, [header]);
      if (isExpanded) {
        groupNode.appendChild(
          el(
            "div",
            { className: "patient-group-items" },
            group.attentions.map((att) =>
              buildAttentionCard(att, { ...cardBase, compactPatient: true })
            )
          )
        );
      }
      frag.appendChild(groupNode);
    }
  } else {
    for (const att of visible) {
      frag.appendChild(
        buildAttentionCard(att, { ...cardBase, compactPatient: isHistory })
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
