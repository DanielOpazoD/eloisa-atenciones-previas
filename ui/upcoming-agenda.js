// @ts-check
/**
 * Own future agenda above the list ("Próximos").
 *
 * The list is newest-first, so the future lives above today. Scrolling up while the
 * list is already at its top asks once whether to load the next two weeks; a second
 * upward scroll (or the button) loads them, and from then on every further upward
 * scroll at the top loads two more weeks without asking. Appointments stay in memory
 * only and come from the same `Citas/ListaPacientesCitados` contract as today's agenda.
 *
 * Strictly XSS-safe (`el`, `textContent`); zero direct extension API calls and zero
 * direct store mutations.
 */
import { el } from "./dom.js";

export const UPCOMING_WINDOW_DAYS = 14;
/** Wheel events closer than this belong to the same scroll gesture (trackpad inertia). */
export const WHEEL_GESTURE_GAP_MS = 320;
/** Scrolling this far down the list withdraws an unanswered "load the agenda?" question. */
export const PROMPT_DISMISS_SCROLL_PX = 40;

const WEEKDAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
/** @param {number} n */
const pad2 = (n) => String(n).padStart(2, "0");
/** @param {Date} date */
const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
/** @param {Date} date @param {number} days */
const addDays = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

/** @param {number} ts */
export function formatShortDay(ts) {
  const d = new Date(ts);
  return `${WEEKDAYS[d.getDay()]} ${pad2(d.getDate())}-${pad2(d.getMonth() + 1)}`;
}

/**
 * Divider label for a future day ("Mañana · mar 08-12").
 * @param {number} ts @param {Date} [now]
 */
export function formatUpcomingDayLabel(ts, now = new Date()) {
  const tomorrow = addDays(now, 1).getTime();
  const day = startOfDay(new Date(ts)).getTime();
  return day === tomorrow ? `Mañana · ${formatShortDay(ts)}` : formatShortDay(ts);
}

/**
 * Next window to load: starts tomorrow, or where the loaded agenda ends.
 * `throughTs` is exclusive (00:00 of the day after the last one).
 * @param {number} loadedThroughTs @param {Date} [now] @param {number} [days]
 */
export function computeNextUpcomingWindow(loadedThroughTs, now = new Date(), days = UPCOMING_WINDOW_DAYS) {
  const tomorrow = addDays(now, 1);
  const from = loadedThroughTs > tomorrow.getTime() ? startOfDay(new Date(loadedThroughTs)) : tomorrow;
  const through = addDays(from, days);
  return { fromTs: from.getTime(), throughTs: through.getTime(), from, lastDay: addDays(through, -1) };
}

/**
 * Tells apart separate upward scroll gestures that start with the list already at
 * its top. A gesture that merely arrives at the top (inertia) does not count.
 * @param {{ gapMs?: number }} [opts]
 */
export function createOverscrollDetector({ gapMs = WHEEL_GESTURE_GAP_MS } = {}) {
  let lastWheelAt = -Infinity;
  return {
    /**
     * @param {{ deltaY: number, scrollTop: number, now: number }} event
     * @returns {boolean} true once per qualifying gesture
     */
    handle({ deltaY, scrollTop, now }) {
      const startsGesture = now - lastWheelAt > gapMs;
      lastWheelAt = now;
      return startsGesture && deltaY < 0 && scrollTop <= 0;
    },
  };
}

/**
 * @typedef {ReturnType<typeof import("./store.js").createStore>} SidePanelStore
 * @typedef {typeof import("../lib/clinical/index.js")} ClinicalDomainApi
 * @typedef {{
 *   ok?: boolean,
 *   code?: string,
 *   error?: string,
 *   appointments?: unknown[],
 * } | null | undefined} UpcomingBridgeResponse
 */

/**
 * What the bar above the list says for a given state (no DOM).
 * @param {{ upcomingPrompt: boolean, upcomingLoading: boolean, upcomingThroughTs: number, upcomingAttentions: readonly unknown[] }} state
 * @param {boolean} canShow
 */
export function describeUpcomingBar(state, canShow) {
  if (!canShow) return { kind: "hidden", text: "" };
  if (state.upcomingLoading) return { kind: "loading", text: "Cargando tu agenda…" };
  if (state.upcomingPrompt) {
    return { kind: "ask", text: `¿Cargar tu agenda de las próximas ${UPCOMING_WINDOW_DAYS / 7} semanas?` };
  }
  if (state.upcomingThroughTs > 0) {
    const count = state.upcomingAttentions.length;
    const until = formatShortDay(state.upcomingThroughTs - 1);
    return {
      kind: "loaded",
      text: count
        ? `Agenda hasta ${until} · ${count} cita${count === 1 ? "" : "s"}`
        : `Sin citas agendadas hasta ${until}`,
    };
  }
  return { kind: "hidden", text: "" };
}

/**
 * @param {{
 *   dom: {
 *     attentionList: HTMLElement | null | undefined,
 *     upcomingBar: HTMLElement | null | undefined,
 *   },
 *   store: SidePanelStore,
 *   clinical: ClinicalDomainApi,
 *   callBridge: (payload: { action?: string, [key: string]: unknown }) => Promise<UpcomingBridgeResponse>,
 *   onSessionLost?: (msg?: string) => void,
 *   onLoaded?: (info: { first: boolean, added: number }) => void,
 *   showToast?: (msg: string) => void,
 *   now?: () => Date,
 * }} deps
 */
export function createUpcomingAgenda({
  dom,
  store,
  clinical,
  callBridge,
  onSessionLost = () => {},
  onLoaded = () => {},
  showToast = () => {},
  now = () => new Date(),
}) {
  const { state } = store;
  const { ACTIONS } = clinical;
  const detector = createOverscrollDetector();
  let requestToken = 0;
  let lastBarSignature = "";

  const canOffer = () => Boolean(state.session?.loggedIn) && store.canShowUpcoming() && !state.myLoading;

  /** @param {{ fromTs: number, throughTs: number, from: Date, lastDay: Date }} win */
  async function fetchWindow(win) {
    return await callBridge({
      action: ACTIONS.FETCH_SCHEDULED_APPOINTMENTS,
      fromDate: clinical.formatRayenDateParam(win.from, false),
      toDate: clinical.formatRayenDateParam(win.lastDay, true),
    });
  }

  /** @param {UpcomingBridgeResponse} res */
  function handleFailure(res) {
    store.failLoadUpcoming();
    if (clinical.isSessionLost(res)) {
      onSessionLost(res?.error);
      return;
    }
    showToast((res && res.error) || "No se pudo consultar la agenda en Eloísa.");
  }

  /** Loads the next two weeks (after tomorrow, or after what is already loaded). */
  async function loadNext() {
    if (!canOffer() || state.upcomingLoading) return false;
    const first = state.upcomingThroughTs === 0;
    const win = computeNextUpcomingWindow(state.upcomingThroughTs, now());
    const token = (requestToken += 1);
    store.beginLoadUpcoming();
    /** @type {UpcomingBridgeResponse} */
    let res = null;
    try {
      res = await fetchWindow(win);
    } catch {
      res = null;
    }
    if (token !== requestToken) return false;
    if (!res || !res.ok) {
      handleFailure(res);
      return false;
    }
    const added = store.applyUpcomingAppointments(res.appointments || [], {
      fromTs: win.fromTs,
      throughTs: win.throughTs,
    });
    if (!added && !first) showToast(`Sin más citas agendadas hasta ${formatShortDay(win.throughTs - 1)}`);
    onLoaded({ first, added });
    return true;
  }

  /** Re-reads everything already loaded (list refresh): statuses and cancellations change. */
  async function refresh() {
    if (!state.session?.loggedIn || !store.canShowUpcoming()) return false;
    if (state.upcomingLoading || !(state.upcomingThroughTs > 0)) return false;
    const target = state.upcomingThroughTs;
    const token = (requestToken += 1);
    let loadedThrough = 0;
    let replace = true;
    while (loadedThrough < target) {
      const win = computeNextUpcomingWindow(loadedThrough, now());
      /** @type {UpcomingBridgeResponse} */
      let res = null;
      try {
        res = await fetchWindow(win);
      } catch {
        res = null;
      }
      if (token !== requestToken) return false;
      // A failed refresh keeps what is on screen rather than emptying the agenda,
      // unless the Eloísa session itself was lost.
      if (!res || !res.ok) {
        if (clinical.isSessionLost(res)) onSessionLost(res?.error);
        return false;
      }
      store.applyUpcomingAppointments(res.appointments || [], { fromTs: win.fromTs, throughTs: win.throughTs, replace });
      replace = false;
      loadedThrough = win.throughTs;
    }
    return true;
  }

  function hide() {
    requestToken += 1;
    store.clearUpcoming();
  }

  /** One upward scroll gesture at the top: ask the first time, load from then on. */
  function onOverscrollUp() {
    if (!canOffer() || state.upcomingLoading) return;
    if (state.upcomingThroughTs === 0 && !state.upcomingPrompt) {
      store.setUpcomingPrompt(true);
      return;
    }
    loadNext();
  }

  /** Moving on down the list withdraws an unanswered question. */
  function onScroll() {
    if (state.upcomingPrompt && Number(dom.attentionList?.scrollTop || 0) > PROMPT_DISMISS_SCROLL_PX) {
      store.setUpcomingPrompt(false);
    }
  }

  /** @param {{ deltaY?: number } | null | undefined} event */
  function onWheel(event) {
    const fired = detector.handle({
      deltaY: Number(event?.deltaY || 0),
      scrollTop: Number(dom.attentionList?.scrollTop || 0),
      now: Date.now(),
    });
    if (fired) onOverscrollUp();
  }

  function renderBar() {
    const bar = dom.upcomingBar;
    if (!bar) return;
    const view = describeUpcomingBar(state, Boolean(state.session?.loggedIn) && store.canShowUpcoming());
    const signature = `${view.kind}|${view.text}`;
    if (signature === lastBarSignature) return;
    lastBarSignature = signature;
    bar.classList.toggle("hidden", view.kind === "hidden");
    bar.dataset.upcomingState = view.kind;
    if (view.kind === "hidden") {
      bar.replaceChildren();
      return;
    }
    const text = el("span", { className: "upcoming-bar-text", text: view.text });
    if (view.kind === "ask") {
      bar.replaceChildren(
        text,
        el("button", {
          className: "chip-btn upcoming-bar-btn",
          type: "button",
          text: "Cargar",
          title: "Cargar la agenda (también con otro scroll hacia arriba)",
          dataset: { upcomingAction: "load" },
          onClick: () => loadNext(),
        }),
        el("button", {
          className: "context-close upcoming-bar-close",
          type: "button",
          title: "No cargar",
          "aria-label": "No cargar la agenda",
          dataset: { upcomingAction: "dismiss" },
          onClick: () => store.setUpcomingPrompt(false),
          icon: ["close", 12],
        })
      );
    } else if (view.kind === "loaded") {
      bar.replaceChildren(
        text,
        el("button", {
          className: "chip-btn upcoming-bar-btn",
          type: "button",
          text: "+2 sem.",
          title: "Cargar dos semanas más (también con scroll hacia arriba)",
          dataset: { upcomingAction: "more" },
          onClick: () => loadNext(),
        }),
        el("button", {
          className: "context-close upcoming-bar-close",
          type: "button",
          title: "Ocultar la agenda futura",
          "aria-label": "Ocultar la agenda futura",
          dataset: { upcomingAction: "hide" },
          onClick: hide,
          icon: ["close", 12],
        })
      );
    } else {
      bar.replaceChildren(el("span", { className: "spinner", "aria-hidden": "true" }), text);
    }
  }

  if (dom.attentionList && typeof dom.attentionList.addEventListener === "function") {
    dom.attentionList.addEventListener("wheel", onWheel, { passive: true });
    dom.attentionList.addEventListener("scroll", onScroll, { passive: true });
  }

  return { onWheel, onScroll, onOverscrollUp, loadNext, refresh, hide, renderBar };
}
