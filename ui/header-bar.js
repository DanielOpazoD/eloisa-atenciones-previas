// @ts-check
/**
 * Everything the store's "header" slice paints: the session line, the follow and privacy
 * toggles, theme/density on the document, the view-mode buttons, the "En Eloísa" banner,
 * the patient-history bar and the "filters on" dot.
 *
 * The decisions (what to show) are pure functions exported for tests; `render()` only
 * copies them onto the DOM. Zero direct extension API calls.
 */
import { el, svgIcon } from "./dom.js";

/**
 * Two parts so a narrow panel truncates the hospital before the clinician name.
 * @param {{ loggedIn?: boolean, doctorName?: string, nodeName?: string } | null | undefined} session
 */
export function describeSessionLabels(session) {
  const loggedIn = Boolean(session && session.loggedIn);
  const doctor = loggedIn ? session?.doctorName || "" : "Sin sesión activa en Eloísa";
  const node = loggedIn ? session?.nodeName || "" : "";
  return { doctor, node: node ? `· ${node}` : "", title: [doctor, node].filter(Boolean).join(" · ") };
}

/**
 * Text of the "En Eloísa: …" banner, or "" when it must stay hidden: only in the own list,
 * with following paused, not dismissed, and not already showing that same patient.
 * @param {any} state
 * @param {any} pinnedAtt the pinned attention, if any
 * @param {any} C clinical facade
 */
export function activePatientBannerText(state, pinnedAtt, C) {
  const ap = state.activePatientOnScreen;
  if (!state.session?.loggedIn || state.mode !== "mine" || state.followActivePatient) return "";
  if (!ap || !(ap.rutRaw || ap.name) || state.activePatientDismissed) return "";
  if (C.isSamePatient(pinnedAtt, ap)) return "";
  const label = [ap.name, ap.rutRaw ? C.formatRut(ap.rutRaw) : ""].filter(Boolean).join(" · ");
  return `En Eloísa: ${label}`;
}

/**
 * Whether the list is narrowed or regrouped by something other than the search box
 * (the dot on the filters button).
 * @param {any} state
 */
export function hasActiveListFilter(state) {
  const isHistory = state.mode === "patientHistory";
  return (
    (!isHistory && state.viewMode === "patients") ||
    Boolean(state.statusFilter) ||
    Boolean(state.attentionTypeFilter) ||
    Boolean(state.icFilter) ||
    (!isHistory && Boolean(state.openOnlyFilter)) ||
    (!isHistory && state.datePresetDays === -1)
  );
}

/**
 * @param {{
 *   dom: Record<string, any>,
 *   store: { state: any, findAttentionById: (id: any) => any },
 *   clinical: any,
 *   getPatientExtras: (ctx: any) => any,
 *   root?: HTMLElement | null,
 * }} deps
 */
export function createHeaderBar({ dom, store, clinical: C, getPatientExtras, root }) {
  const { state } = store;
  const docRoot = root !== undefined ? root : typeof document !== "undefined" ? document.documentElement : null;

  /** @param {any} node @param {boolean} pressed */
  const setPressed = (node, pressed) => node && node.setAttribute("aria-pressed", String(pressed));

  function syncFollowButton() {
    if (!dom.btnFollowPatient) return;
    const active = Boolean(state.followActivePatient);
    setPressed(dom.btnFollowPatient, active);
    dom.btnFollowPatient.title = active
      ? "Siguiendo automáticamente al paciente activo en Eloísa (clic para pausar)"
      : "Seguir automáticamente al paciente activo en Eloísa";
    dom.btnFollowPatient.replaceChildren(svgIcon("link", 11.5), el("span", { text: "Seguir" }));
  }

  function syncPrivacyMode() {
    const enabled = Boolean(state.privacyMode);
    if (dom.app) dom.app.classList.toggle("is-privacy-mode", enabled);
    if (!dom.btnPrivacyMode) return;
    setPressed(dom.btnPrivacyMode, enabled);
    dom.btnPrivacyMode.title = enabled
      ? "Desactivar modo privacidad (Alt+P)"
      : "Modo privacidad: difuminar nombre y RUT (Alt+P)";
    dom.btnPrivacyMode.replaceChildren(svgIcon(enabled ? "eyeOff" : "eye", 12));
  }

  function syncVisualPrefs() {
    if (!docRoot) return;
    docRoot.dataset.theme = state.theme || "light";
    docRoot.dataset.density = state.density || "compact";
  }

  /** "Resumen" button of the patient history, with the count of external attachments. */
  function syncHistorySummaryBadge() {
    const btn = dom.btnHistorySummary;
    if (!btn) return;
    const ctx = state.mode === "patientHistory" ? state.patientContext || state.patientAttentions[0] || null : null;
    const count = ctx ? getPatientExtras(ctx)?.attachments?.length || 0 : 0;
    if (count > 0) {
      btn.replaceChildren(
        el("span", { className: "icon-label-text", text: "Resumen ·" }),
        svgIcon("paperclip", 10),
        el("span", { text: String(count) })
      );
      btn.title = `Resumen longitudinal del paciente · ${count} adjunto${count === 1 ? "" : "s"} externo${count === 1 ? "" : "s"}`;
    } else {
      btn.textContent = "Resumen";
      btn.title = "Resumen longitudinal instantáneo del paciente (sin IA)";
    }
  }

  function syncActivePatientBanner() {
    const pinnedAtt = state.pinnedId ? store.findAttentionById(state.pinnedId) : null;
    const text = activePatientBannerText(state, pinnedAtt, C);
    if (text) {
      dom.activePatientText.textContent = text;
      dom.activePatientText.classList.add("phi");
    }
    dom.activePatientBar.classList.toggle("hidden", !text);
  }

  function syncPatientHistoryBar() {
    const ctx = state.patientContext;
    if (state.mode !== "patientHistory" || !ctx) return;
    // Same name format as the list rows and the detail banner right below.
    const subMeta = [ctx.rutFormatted ? `RUN ${ctx.rutFormatted}` : "", ctx.ageText].filter(Boolean).join(" · ");
    dom.drilldownPatientName.textContent = C.formatOrderPatientName(ctx.patientName) || ctx.patientName;
    dom.drilldownPatientName.title = [ctx.patientName, subMeta].filter(Boolean).join(" · ");
    dom.drilldownPatientSub.textContent = subMeta;
    syncHistorySummaryBadge();
  }

  function render() {
    const labels = describeSessionLabels(state.session);
    dom.sessionDoctor.textContent = labels.doctor;
    dom.sessionNode.textContent = labels.node;
    dom.sessionSubtitle.title = labels.title;

    syncFollowButton();
    syncPrivacyMode();
    syncVisualPrefs();

    const isHistory = state.mode === "patientHistory";
    const isTimeline = isHistory && state.patientHistoryView === "timeline";
    for (const [btn, mode] of [
      [dom.btnViewChrono, "chrono"],
      [dom.btnViewPatients, "patients"],
    ]) {
      btn.classList.toggle("active", state.viewMode === mode);
      setPressed(btn, state.viewMode === mode);
    }
    setPressed(dom.btnHistoryOnlyMine, Boolean(state.patientHistoryOnlyMine));
    setPressed(dom.btnHistoryTimeline, isTimeline);
    dom.workspace.classList.toggle("reader-expanded", Boolean(state.readerExpanded || isTimeline));

    syncActivePatientBanner();

    dom.patientHistoryBar.classList.toggle("hidden", !isHistory);
    dom.selectDatePreset.classList.toggle("hidden", isHistory);
    if (isHistory) dom.customDateRow.classList.add("hidden");
    dom.viewModeGroup.classList.toggle("hidden", isHistory);
    dom.filterActiveDot.classList.toggle("hidden", !hasActiveListFilter(state));
    syncPatientHistoryBar();
    dom.selectDatePreset.value = String(state.datePresetDays);
  }

  return { render, syncHistorySummaryBadge };
}
