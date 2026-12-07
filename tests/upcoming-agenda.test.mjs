import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { installFakeDom, createFakeElement, collectText } from "./helpers/fake-dom.mjs";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { createListView } from "../ui/list-view.js";
import { buildSidePanelCommands } from "../ui/command-palette.js";
import {
  UPCOMING_WINDOW_DAYS,
  WHEEL_GESTURE_GAP_MS,
  PROMPT_DISMISS_SCROLL_PX,
  computeNextUpcomingWindow,
  createOverscrollDetector,
  createUpcomingAgenda,
  describeUpcomingBar,
  formatShortDay,
  formatUpcomingDayLabel,
} from "../ui/upcoming-agenda.js";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const { LruCache, RequestGate } = require("../lib/lru.js");
const { createContentBridge } = require("../content.js");

// Synthetic data only (0 PHI): invented names, fictitious RUNs, fixed clock.
const NOW = new Date(2026, 11, 4, 10, 0, 0); // Friday 04-12-2026
const SESSION = { loggedIn: true, fnpId: 439550, nodeId: 5576, doctorName: "Dr. Clinico Prueba" };

const appointment = (id, when, name, rut) => ({
  Id: id,
  FechaHoraInicio: when,
  NombreUsuarioAps: name,
  UsuarioAps: { Id: 60000 + id, Rut: rut },
  EstadoCita: { Id: 3, EsAgendado: true, Nombre: "Agendada" },
  TipoDeAtencion: { Nombre: "Medicina Interna CAE" },
  Razon: { Nombre: "Control" },
});

const TODAY_ATTENTION = {
  Id: 4001,
  Fecha: "20261204 090000",
  NombreCompleto: "PACIENTE SINTETICO PRUEBA",
  RutPaciente: "123456785",
  EstadoAtencion: 2,
  TipoDeAtencion: "Control",
};

const WEEK_ONE = [
  appointment(9001, "20261207 093000", "PACIENTE SINTETICO UNO", "111111111"),
  appointment(9002, "20261208 100000", "PACIENTE SINTETICO DOS", "222222222"),
  appointment(9003, "20261208 113000", "PACIENTE SINTETICO TRES", "333333333"),
  // Today's appointment sneaking into the answer never belongs to the future agenda.
  appointment(9000, "20261204 150000", "PACIENTE SINTETICO HOY", "444444444"),
];
const WEEK_THREE = [appointment(9010, "20261221 090000", "PACIENTE SINTETICO CUATRO", "555555555")];

function mountAgenda({ respond } = {}) {
  const store = createStore({ LruCache, RequestGate, clinical });
  store.applyMyAttentionsResult({ session: SESSION, rawAttentions: [TODAY_ATTENTION] });
  const dom = { attentionList: createFakeElement("div"), upcomingBar: createFakeElement("div") };
  const calls = [];
  const toasts = [];
  const lost = [];
  const agenda = createUpcomingAgenda({
    dom,
    store,
    clinical,
    callBridge: async (payload) => {
      calls.push(payload);
      return respond
        ? respond(payload, calls.length)
        : { ok: true, appointments: payload.fromDate.startsWith("20261205") ? WEEK_ONE : WEEK_THREE };
    },
    onSessionLost: (msg) => lost.push(msg || ""),
    showToast: (msg) => toasts.push(msg),
    now: () => NOW,
  });
  store.subscribe(() => agenda.renderBar());
  return { store, dom, agenda, calls, toasts, lost };
}

test("upcoming window starts tomorrow, then continues where the loaded agenda ends", () => {
  assert.equal(UPCOMING_WINDOW_DAYS, 14);
  const first = computeNextUpcomingWindow(0, NOW);
  assert.equal(clinical.formatRayenDateParam(first.from, false), "20261205 000000");
  assert.equal(clinical.formatRayenDateParam(first.lastDay, true), "20261218 235959");
  assert.equal(first.throughTs, new Date(2026, 11, 19).getTime());

  const second = computeNextUpcomingWindow(first.throughTs, NOW);
  assert.equal(clinical.formatRayenDateParam(second.from, false), "20261219 000000");
  assert.equal(clinical.formatRayenDateParam(second.lastDay, true), "20270101 235959");

  // A stale "loaded through" in the past (panel left open for days) restarts from tomorrow.
  const stale = computeNextUpcomingWindow(new Date(2026, 10, 1).getTime(), NOW);
  assert.equal(stale.fromTs, first.fromTs);

  assert.equal(formatShortDay(new Date(2026, 11, 7).getTime()), "lun 07-12");
  assert.equal(formatUpcomingDayLabel(new Date(2026, 11, 5, 9).getTime(), NOW), "Mañana · sáb 05-12");
  assert.equal(formatUpcomingDayLabel(new Date(2026, 11, 7, 9).getTime(), NOW), "lun 07-12");
});

test("overscroll detector fires once per upward gesture that starts at the top of the list", () => {
  const detector = createOverscrollDetector();
  // Arriving at the top with inertia is one gesture that started lower down: no trigger.
  assert.equal(detector.handle({ deltaY: -40, scrollTop: 120, now: 1000 }), false);
  assert.equal(detector.handle({ deltaY: -40, scrollTop: 0, now: 1050 }), false);
  // After a pause, a new upward gesture at the top counts — once.
  const t = 1050 + WHEEL_GESTURE_GAP_MS + 10;
  assert.equal(detector.handle({ deltaY: -12, scrollTop: 0, now: t }), true);
  assert.equal(detector.handle({ deltaY: -30, scrollTop: 0, now: t + 40 }), false);
  // Downward gestures and gestures away from the top never count.
  const t2 = t + 40 + WHEEL_GESTURE_GAP_MS + 10;
  assert.equal(detector.handle({ deltaY: 25, scrollTop: 0, now: t2 }), false);
  assert.equal(detector.handle({ deltaY: -25, scrollTop: 8, now: t2 + WHEEL_GESTURE_GAP_MS + 10 }), false);
});

test("first scroll up asks, the second loads two weeks, later ones load more without asking", async () => {
  const env = installFakeDom();
  try {
    const { store, dom, agenda, calls } = mountAgenda();
    const { state } = store;

    agenda.onOverscrollUp();
    assert.equal(state.upcomingPrompt, true, "the first gesture only asks");
    assert.equal(calls.length, 0);
    assert.equal(dom.upcomingBar.dataset.upcomingState, "ask");
    assert.match(collectText(dom.upcomingBar), /¿Cargar tu agenda de las próximas 2 semanas\?/);
    assert.equal(dom.upcomingBar.classList.contains("hidden"), false);

    agenda.onOverscrollUp();
    assert.equal(state.upcomingLoading, true);
    assert.equal(dom.upcomingBar.dataset.upcomingState, "loading");
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], {
      action: Contracts.ACTIONS.FETCH_SCHEDULED_APPOINTMENTS,
      fromDate: "20261205 000000",
      toDate: "20261218 235959",
    });
    assert.equal(state.upcomingPrompt, false);
    assert.equal(state.upcomingLoading, false);
    assert.deepEqual(
      state.upcomingAttentions.map((att) => att.patientName),
      ["PACIENTE SINTETICO TRES", "PACIENTE SINTETICO DOS", "PACIENTE SINTETICO UNO"],
      "newest first, and today's appointment is left to the normal list"
    );
    assert.ok(state.upcomingAttentions.every((att) => att.isUpcoming && att.isScheduledOnly));
    assert.equal(state.upcomingThroughTs, new Date(2026, 11, 19).getTime());
    assert.equal(dom.upcomingBar.dataset.upcomingState, "loaded");
    assert.match(collectText(dom.upcomingBar), /Agenda hasta vie 18-12 · 3 citas/);

    // The future agenda sits above the own list without touching the stored attentions.
    const visible = store.getVisibleAttentions();
    assert.equal(visible.length, 4);
    assert.equal(visible[3].id, 4001);
    assert.equal(state.myAttentions.length, 1);

    // Third gesture: no question, straight to the following two weeks.
    agenda.onOverscrollUp();
    assert.equal(state.upcomingPrompt, false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(calls.length, 2);
    assert.equal(calls[1].fromDate, "20261219 000000");
    assert.equal(calls[1].toDate, "20270101 235959");
    assert.equal(state.upcomingAttentions.length, 4);
    assert.equal(state.upcomingAttentions[0].patientName, "PACIENTE SINTETICO CUATRO");
    assert.match(collectText(dom.upcomingBar), /Agenda hasta vie 01-01 · 4 citas/);

    // Hiding forgets the agenda; the next gesture asks again.
    dom.upcomingBar.querySelector('[data-upcoming-action="hide"]').click();
    assert.equal(state.upcomingAttentions.length, 0);
    assert.equal(state.upcomingThroughTs, 0);
    assert.equal(dom.upcomingBar.classList.contains("hidden"), true);
    agenda.onOverscrollUp();
    assert.equal(state.upcomingPrompt, true);
    assert.equal(calls.length, 2);
  } finally {
    env.restore();
  }
});

test("the question can be answered with the button, dismissed, or withdrawn by scrolling down", async () => {
  const env = installFakeDom();
  try {
    const { store, dom, agenda, calls } = mountAgenda();
    const { state } = store;

    agenda.onOverscrollUp();
    dom.upcomingBar.querySelector('[data-upcoming-action="dismiss"]').click();
    assert.equal(state.upcomingPrompt, false);
    assert.equal(dom.upcomingBar.classList.contains("hidden"), true);

    agenda.onOverscrollUp();
    dom.attentionList.scrollTop = PROMPT_DISMISS_SCROLL_PX + 20;
    agenda.onScroll();
    assert.equal(state.upcomingPrompt, false, "moving on down the list withdraws the question");
    dom.attentionList.scrollTop = 0;

    agenda.onOverscrollUp();
    dom.upcomingBar.querySelector('[data-upcoming-action="load"]').click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(calls.length, 1);
    assert.equal(state.upcomingAttentions.length, 3);
  } finally {
    env.restore();
  }
});

test("upcoming agenda is not offered on a custom range or inside a patient history, and is wiped on logout", async () => {
  const env = installFakeDom();
  try {
    const { store, agenda, calls } = mountAgenda();
    const { state } = store;

    await agenda.loadNext();
    assert.equal(state.upcomingAttentions.length, 3);

    store.setCustomDateRange("2026-11-01", "2026-11-30");
    assert.equal(store.canShowUpcoming(), false);
    assert.equal(store.getVisibleAttentions().length, 1, "a custom range shows exactly that range");
    agenda.onOverscrollUp();
    assert.equal(state.upcomingPrompt, false);
    assert.equal(calls.length, 1);
    assert.equal(describeUpcomingBar(state, store.canShowUpcoming()).kind, "hidden");

    store.setDatePreset(30);
    assert.equal(store.getVisibleAttentions().length, 4);

    store.resetForLoggedOut();
    assert.equal(state.upcomingAttentions.length, 0);
    assert.equal(state.upcomingThroughTs, 0);
    agenda.onOverscrollUp();
    assert.equal(state.upcomingPrompt, false, "nothing is offered without a session");
  } finally {
    env.restore();
  }
});

test("a failed agenda request keeps the list intact and routes session loss", async () => {
  const env = installFakeDom();
  try {
    const expired = mountAgenda({
      respond: () => ({ ok: false, code: Contracts.ERROR_CODES.SESSION_EXPIRED, error: "Sesión expirada" }),
    });
    assert.equal(await expired.agenda.loadNext(), false);
    assert.deepEqual(expired.lost, ["Sesión expirada"]);
    assert.equal(expired.store.state.upcomingLoading, false);
    assert.equal(expired.store.state.upcomingThroughTs, 0);

    const failing = mountAgenda({
      respond: () => ({ ok: false, code: Contracts.ERROR_CODES.API_ERROR, error: "No se pudo consultar la agenda en Eloísa." }),
    });
    assert.equal(await failing.agenda.loadNext(), false);
    assert.deepEqual(failing.toasts, ["No se pudo consultar la agenda en Eloísa."]);
    assert.equal(failing.lost.length, 0);
    assert.equal(failing.store.getVisibleAttentions().length, 1);
  } finally {
    env.restore();
  }
});

test("refresh re-reads the loaded agenda in two-week windows and drops cancelled appointments", async () => {
  const env = installFakeDom();
  try {
    let cancelled = false;
    const { store, agenda, calls, toasts } = mountAgenda({
      respond: (payload) => ({
        ok: true,
        appointments: payload.fromDate.startsWith("20261205")
          ? WEEK_ONE.filter((item) => !(cancelled && item.Id === 9002))
          : WEEK_THREE,
      }),
    });
    const { state } = store;

    assert.equal(await agenda.refresh(), false, "nothing to refresh before the agenda is loaded");
    await agenda.loadNext();
    await agenda.loadNext();
    assert.equal(state.upcomingAttentions.length, 4);

    cancelled = true;
    assert.equal(await agenda.refresh(), true);
    assert.equal(calls.length, 4);
    assert.deepEqual(
      calls.slice(2).map((call) => call.fromDate),
      ["20261205 000000", "20261219 000000"]
    );
    assert.equal(state.upcomingAttentions.length, 3);
    assert.ok(!state.upcomingAttentions.some((att) => att.patientName === "PACIENTE SINTETICO DOS"));
    assert.equal(state.upcomingThroughTs, new Date(2027, 0, 2).getTime());

    // A further window with nothing in it says so instead of looking broken.
    const before = state.upcomingAttentions.length;
    const empty = mountAgenda({ respond: (_payload, n) => ({ ok: true, appointments: n === 1 ? WEEK_ONE : [] }) });
    await empty.agenda.loadNext();
    await empty.agenda.loadNext();
    assert.deepEqual(empty.toasts, ["Sin más citas agendadas hasta vie 01-01"]);
    assert.equal(before, 3);
    assert.equal(toasts.length, 0);
  } finally {
    env.restore();
  }
});

test("list shows one divider per future day and marks where today begins (name and RUN only)", async () => {
  const env = installFakeDom();
  try {
    const { store, agenda } = mountAgenda();
    const dom = {
      attentionList: createFakeElement("div"),
      listLoading: createFakeElement("div"),
      listLoadingText: createFakeElement("span"),
      listError: createFakeElement("div"),
      listCapWarning: createFakeElement("div"),
      resultCount: createFakeElement("span"),
    };
    const listView = createListView({
      dom,
      store,
      clinical,
      callbacks: { onPin: () => {}, onExpand: () => {}, onOpenDocGroup: () => {}, onTogglePatientGroup: () => {} },
    });
    store.subscribe((slices) => {
      if (slices.has("list")) listView.render();
    });

    listView.render();
    assert.equal(dom.attentionList.querySelectorAll(".list-day-divider").length, 0, "no dividers without a future agenda");

    await agenda.loadNext();
    const kinds = dom.attentionList.children.map((node) =>
      node.classList.contains("list-day-divider")
        ? `divider:${node.classList.contains("is-today") ? "today" : node.textContent}`
        : `row:${node.dataset.id}`
    );
    assert.equal(kinds.length, 7);
    assert.match(kinds[0], /^divider:.*mar 08-12$/);
    assert.match(kinds[1], /^row:/);
    assert.match(kinds[2], /^row:/);
    assert.match(kinds[3], /^divider:.*lun 07-12$/);
    assert.match(kinds[4], /^row:/);
    assert.equal(kinds[5], "divider:today");
    assert.equal(kinds[6], "row:4001");
    assert.equal(collectText(dom.attentionList.querySelector(".list-day-divider.is-today")), "Hoy y anteriores");

    const futureRow = dom.attentionList.children[1];
    assert.ok(futureRow.classList.contains("is-scheduled-only"));
    assert.match(collectText(futureRow), /Sintetico Tres|SINTETICO TRES/i);
    assert.match(collectText(futureRow), /33\.333\.333-3/);

    // Searching keeps the dividers consistent with what is left on screen.
    store.setSearchQuery("sintetico uno");
    assert.equal(dom.attentionList.querySelectorAll(".list-day-divider").length, 1);
    assert.equal(dom.attentionList.querySelectorAll(".list-day-divider.is-today").length, 0);
  } finally {
    env.restore();
  }
});

test("command palette offers the future agenda as a keyboard path", () => {
  const actions = /** @type {any} */ ({ loadUpcoming: () => {}, refresh: () => {}, toggleFilters: () => {} });
  const base = { mode: "mine", datePresetDays: 30, upcomingThroughTs: 0, upcomingLoading: false };
  const find = (state) =>
    buildSidePanelCommands({ state, activeAttention: null, clinical, actions }).find((c) => c.id === "load-upcoming");

  assert.equal(find(base).title, "Cargar mi agenda de las próximas 2 semanas");
  assert.equal(find({ ...base, upcomingThroughTs: 1 }).title, "Cargar dos semanas más de mi agenda");
  assert.equal(find({ ...base, datePresetDays: -1 }), undefined);
  assert.equal(find({ ...base, mode: "patientHistory" }), undefined);
});

test("content bridge serves the own future agenda and fails closed when Eloísa refuses it", async () => {
  const env = installFakeDom();
  try {
    const sessionJson = JSON.stringify({
      accessToken: "tok-valid",
      nodo: JSON.stringify({ id: 5576, razonSocial: "Hospital Prueba" }),
      funcionarioPrestador: JSON.stringify({ id: 439550, instrumentos: [{ Nombre: "Médico" }] }),
      nombre: "Dr.",
      apellidoPaterno: "Prueba",
    });
    const makeBridge = (respond) => {
      const urls = [];
      const bridge = createContentBridge({
        contracts: Contracts,
        origin: "https://clinicohangaroa.eloisa.cl",
        getHref: () => "https://clinicohangaroa.eloisa.cl/main",
        storage: { getItem: (k) => (k === "userSession" ? sessionJson : null) },
        doc: env.fakeDoc,
        fetchImpl: async (url) => {
          urls.push(String(url));
          return respond(String(url));
        },
      });
      return { bridge, urls };
    };
    const request = {
      action: Contracts.ACTIONS.FETCH_SCHEDULED_APPOINTMENTS,
      fromDate: "20261205 000000",
      toDate: "20261218 235959",
    };

    const ok = makeBridge(() => ({ ok: true, status: 200, text: async () => JSON.stringify(WEEK_ONE) }));
    const res = await ok.bridge.handleAction(request);
    assert.equal(res.ok, true);
    assert.equal(res.appointments.length, WEEK_ONE.length);
    assert.equal(ok.urls.length, 1, "one agenda request, no history fetch");
    assert.match(ok.urls[0], /Citas\/ListaPacientesCitados\/5576\//);
    assert.match(decodeURIComponent(ok.urls[0]), /FechaHoraInicio=20261205/);
    assert.match(decodeURIComponent(ok.urls[0]), /IdsDeRecursos=439550/);
    assert.equal(JSON.stringify(res).includes("tok-valid"), false, "the token never leaves the tab");

    const empty = makeBridge(() => ({ ok: true, status: 200, text: async () => "[]" }));
    const emptyRes = await empty.bridge.handleAction(request);
    assert.equal(emptyRes.ok, true);
    assert.deepEqual(emptyRes.appointments, []);

    const refused = makeBridge(() => ({ ok: false, status: 403, text: async () => '{"Message":"Forbidden"}' }));
    const refusedRes = await refused.bridge.handleAction(request);
    assert.equal(refusedRes.ok, false, "an agenda that cannot be read is an error, not an empty agenda");
    assert.equal(refusedRes.code, Contracts.ERROR_CODES.API_ERROR);
  } finally {
    env.restore();
  }
});
