import test from "node:test";
import assert from "node:assert/strict";
import * as C from "../lib/clinical/index.js";
import {
  createHeaderBar,
  describeSessionLabels,
  activePatientBannerText,
  hasActiveListFilter,
} from "../ui/header-bar.js";
import { createSearchBar } from "../ui/search-bar.js";
import { createFakeElement, installFakeDom, collectText } from "./helpers/fake-dom.mjs";

const PATIENT = { name: "Paciente Sintetico Prueba", rutRaw: "123456785" };

/** @param {string[]} ids */
function fakeDom(ids) {
  /** @type {Record<string, any>} */
  const dom = {};
  for (const id of ids) {
    dom[id] = createFakeElement(id.startsWith("select") ? "select" : "div");
    dom[id].focus = () => {
      dom[id].focused = true;
    };
  }
  return dom;
}

test("isSamePatient prefers the RUN and falls back to the name without accents or case", () => {
  assert.equal(C.isSamePatient({ rutRaw: "12345678-5" }, PATIENT), true);
  assert.equal(C.isSamePatient({ rutFormatted: "12.345.678-5" }, PATIENT), true);
  assert.equal(
    C.isSamePatient({ rutRaw: "11111111-1", patientName: PATIENT.name }, PATIENT),
    false,
    "two RUNs that differ are two patients, whatever the names say"
  );
  assert.equal(C.isSamePatient({ patientName: "PACIENTE SINTÉTICO PRUEBA" }, { name: PATIENT.name }), true);
  assert.equal(C.isSamePatient({ patientName: "Otro Paciente" }, { name: PATIENT.name }), false);
  assert.equal(C.isSamePatient(null, PATIENT), false);
  assert.equal(C.isSamePatient({ rutRaw: "123456785" }, null), false);
});

test("header decisions: session labels, the active-patient banner and the filters dot", () => {
  assert.deepEqual(describeSessionLabels(null), {
    doctor: "Sin sesión activa en Eloísa",
    node: "",
    title: "Sin sesión activa en Eloísa",
  });
  assert.deepEqual(describeSessionLabels({ loggedIn: true, doctorName: "Profesional Prueba", nodeName: "Hospital Prueba" }), {
    doctor: "Profesional Prueba",
    node: "· Hospital Prueba",
    title: "Profesional Prueba · Hospital Prueba",
  });

  const base = {
    session: { loggedIn: true },
    mode: "mine",
    followActivePatient: false,
    activePatientDismissed: false,
    activePatientOnScreen: PATIENT,
  };
  assert.equal(activePatientBannerText(base, null, C), "En Eloísa: Paciente Sintetico Prueba · 12.345.678-5");
  assert.equal(activePatientBannerText(base, { rutRaw: "123456785" }, C), "", "already on screen");
  assert.equal(activePatientBannerText({ ...base, followActivePatient: true }, null, C), "");
  assert.equal(activePatientBannerText({ ...base, activePatientDismissed: true }, null, C), "");
  assert.equal(activePatientBannerText({ ...base, mode: "patientHistory" }, null, C), "");
  assert.equal(activePatientBannerText({ ...base, session: { loggedIn: false } }, null, C), "");

  assert.equal(hasActiveListFilter({ mode: "mine", viewMode: "chrono", datePresetDays: 7 }), false);
  assert.equal(hasActiveListFilter({ mode: "mine", viewMode: "patients" }), true);
  assert.equal(hasActiveListFilter({ mode: "mine", openOnlyFilter: true }), true);
  assert.equal(hasActiveListFilter({ mode: "mine", datePresetDays: -1 }), true);
  assert.equal(
    hasActiveListFilter({ mode: "patientHistory", viewMode: "patients", openOnlyFilter: true, datePresetDays: -1 }),
    false,
    "list-only options do not count inside a patient history"
  );
  assert.equal(hasActiveListFilter({ mode: "patientHistory", statusFilter: "closed" }), true);
});

test("header render paints the session, toggles, banner, history bar and document preferences", () => {
  const env = installFakeDom();
  try {
    const dom = fakeDom([
      "app", "sessionSubtitle", "sessionDoctor", "sessionNode", "btnFollowPatient", "btnPrivacyMode",
      "btnViewChrono", "btnViewPatients", "btnHistoryOnlyMine", "btnHistoryTimeline", "workspace",
      "activePatientBar", "activePatientText", "patientHistoryBar", "selectDatePreset", "customDateRow",
      "viewModeGroup", "filterActiveDot", "drilldownPatientName", "drilldownPatientSub", "btnHistorySummary",
    ]);
    const root = createFakeElement("html");
    const state = {
      session: { loggedIn: true, doctorName: "Profesional Prueba", nodeName: "Hospital Prueba" },
      mode: "mine",
      viewMode: "patients",
      privacyMode: true,
      followActivePatient: false,
      theme: "dark",
      density: "comfortable",
      datePresetDays: 30,
      activePatientOnScreen: PATIENT,
      pinnedId: null,
      patientAttentions: [],
    };
    const store = { state, findAttentionById: () => null };
    let extras = { attachments: [{}, {}] };
    const header = createHeaderBar({ dom, store, clinical: C, getPatientExtras: () => extras, root });

    header.render();
    assert.equal(dom.sessionDoctor.textContent, "Profesional Prueba");
    assert.equal(dom.app.classList.contains("is-privacy-mode"), true);
    assert.equal(dom.btnPrivacyMode.getAttribute("aria-pressed"), "true");
    assert.equal(dom.btnFollowPatient.getAttribute("aria-pressed"), "false");
    assert.equal(root.dataset.theme, "dark");
    assert.equal(root.dataset.resolvedTheme, "dark");
    assert.equal(root.dataset.density, "comfortable");
    assert.equal(dom.btnViewPatients.classList.contains("active"), true);
    assert.equal(dom.btnViewChrono.classList.contains("active"), false);
    assert.equal(dom.activePatientBar.classList.contains("hidden"), false);
    assert.match(dom.activePatientText.textContent, /^En Eloísa: Paciente Sintetico Prueba/);
    assert.equal(dom.filterActiveDot.classList.contains("hidden"), false, "grouped by patient");
    assert.equal(dom.patientHistoryBar.classList.contains("hidden"), true);
    assert.equal(dom.selectDatePreset.value, "30");

    Object.assign(state, {
      mode: "patientHistory",
      patientHistoryView: "timeline",
      patientContext: { patientName: "PRUEBA SINTETICO, PACIENTE", rutFormatted: "12.345.678-5", ageText: "40 años" },
    });
    header.render();
    assert.equal(dom.activePatientBar.classList.contains("hidden"), true);
    assert.equal(dom.patientHistoryBar.classList.contains("hidden"), false);
    assert.equal(dom.viewModeGroup.classList.contains("hidden"), true);
    assert.equal(dom.workspace.classList.contains("reader-expanded"), true, "the timeline widens the reader");
    assert.equal(dom.drilldownPatientSub.textContent, "RUN 12.345.678-5 · 40 años");
    assert.equal(collectText(dom.btnHistorySummary).replace(/\s+/g, ""), "Resumen·2");

    extras = { attachments: [] };
    header.syncHistorySummaryBadge();
    assert.equal(dom.btnHistorySummary.textContent, "Resumen");

    // Auto theme tracks prefers-color-scheme live via dataset.resolvedTheme
    let systemDark = false;
    /** @type {Array<() => void>} */
    const listeners = [];
    const autoHeader = createHeaderBar({
      dom,
      store: { state: { ...state, theme: "auto" }, findAttentionById: () => null },
      clinical: C,
      getPatientExtras: () => extras,
      root,
      matchMediaImpl: () => ({
        get matches() { return systemDark; },
        addEventListener: (_t, fn) => listeners.push(fn),
      }),
    });
    autoHeader.render();
    assert.equal(root.dataset.theme, "auto");
    assert.equal(root.dataset.resolvedTheme, "light");
    systemDark = true;
    for (const fn of listeners) fn();
    assert.equal(root.dataset.resolvedTheme, "dark");
  } finally {
    env.restore();
  }
});

test("search bar: a likely RUN offers the Eloísa-wide lookup, clears itself on success and shows errors", async () => {
  const env = installFakeDom();
  try {
    const dom = fakeDom(["searchInput", "btnClearSearch", "rutLookupBar", "btnLookupByRut", "rutLookupLabel", "rutLookupHint"]);
    const state = { session: { loggedIn: true }, mode: "mine" };
    /** @type {string[]} */
    const lookups = [];
    let found = 0;
    let answer = { ok: true };
    const bar = createSearchBar({
      dom,
      store: { state },
      clinical: C,
      lookupPatient: async (q) => {
        lookups.push(q);
        return answer;
      },
      onPatientFound: () => found++,
    });
    let inputs = 0;
    let cleared = 0;
    bar.bind({ onInput: () => inputs++, onCleared: () => cleared++ });

    dom.searchInput.value = "12.345.678-5";
    dom.searchInput.dispatch("input");
    assert.equal(inputs, 1);
    assert.equal(dom.btnClearSearch.classList.contains("hidden"), false);
    assert.equal(dom.rutLookupBar.classList.contains("hidden"), false);
    assert.equal(dom.rutLookupLabel.textContent, "Buscar RUN 12.345.678-5 en todo Eloísa");
    assert.equal(dom.rutLookupHint.classList.contains("hidden"), true, "valid check digit, no hint");

    bar.setQuery("12.345.678-0");
    assert.match(dom.rutLookupHint.textContent, /dígito verificador/);

    bar.setQuery("Paciente");
    assert.equal(dom.rutLookupBar.classList.contains("hidden"), true, "free text filters only");

    bar.setQuery("12.345.678-5");
    bar.setLookupStatus({ loading: true });
    assert.equal(dom.btnLookupByRut.disabled, true);
    assert.match(dom.rutLookupLabel.textContent, /^Buscando RUN/);
    await bar.lookupByRut();
    assert.deepEqual(lookups, [], "no second lookup while one is running");

    bar.setLookupStatus({ loading: false, error: "Sin coincidencias en Eloísa" });
    assert.equal(dom.rutLookupHint.textContent, "Sin coincidencias en Eloísa");
    assert.equal(dom.rutLookupHint.classList.contains("is-error"), true);

    await bar.lookupByRut();
    assert.deepEqual(lookups, ["12.345.678-5"]);
    assert.equal(found, 1);
    assert.equal(dom.searchInput.value, "", "a found patient empties the box");
    assert.equal(dom.rutLookupBar.classList.contains("hidden"), true);

    answer = { ok: false };
    bar.setQuery("12.345.678-5");
    await bar.lookupByRut();
    assert.equal(found, 1);
    assert.equal(dom.searchInput.value, "12.345.678-5", "a failed lookup keeps the query to fix it");

    dom.btnClearSearch.click();
    assert.equal(cleared, 1);
    assert.equal(dom.searchInput.value, "");
    assert.equal(dom.btnClearSearch.classList.contains("hidden"), true);
    assert.equal(dom.searchInput.focused, true);

    state.session.loggedIn = false;
    bar.setQuery("12.345.678-5");
    assert.equal(dom.rutLookupBar.classList.contains("hidden"), true, "no Eloísa-wide lookup without a session");
  } finally {
    env.restore();
  }
});
