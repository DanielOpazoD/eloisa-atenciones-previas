import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import {
  classifyAttentionIdentity,
  extractMonthYearDivider,
} from "../lib/clinical/attention-identity.js";
import { createStore } from "../ui/store.js";
import { createListView } from "../ui/list-view.js";
import { buildTimelineNodes } from "../ui/timeline-view.js";
import { createFakeElement, collectText, installFakeDom } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const { RequestGate, LruCache } = require("../lib/lru.js");

test("classifyAttentionIdentity distinguishes all 5 editorial categories and formats month/year dividers", () => {
  assert.equal(classifyAttentionIdentity({ flags: { esUrgencia: true } }).kind, "emergency");
  assert.equal(classifyAttentionIdentity({ tipoDeAtencion: "Hospitalización sala medicina" }).kind, "inpatient");
  assert.equal(classifyAttentionIdentity({ tipoDeAtencion: "Telemedicina crónica" }).kind, "telemedicine");
  assert.equal(classifyAttentionIdentity({ tipoDeAtencion: "Control Enfermería" }, { isMedical: false }).kind, "nursing");
  assert.equal(classifyAttentionIdentity({ tipoDeAtencion: "Consulta médica" }, { isMedical: true }).kind, "medical");

  const div = extractMonthYearDivider({ fechaRaw: "20261204 135900" });
  assert.deepEqual(div, {
    key: "2026-12",
    year: "2026",
    monthLabel: "Diciembre",
    fullLabel: "Diciembre 2026",
  });
});

test("list-view and timeline-view render editorial 3px kind classes, icons, and month/year separators", () => {
  const env = installFakeDom();
  try {
    const store = createStore({ clinical, RequestGate, LruCache });
    store.setSession({ loggedIn: true, fnpId: 42, nodeId: 5576, doctorName: "Dr. Prueba" });
    const atts = [
      clinical.normalizeAttention({
        Id: 101,
        RutPaciente: "10000013-K",
        NombreCompleto: "Paciente Prueba",
        Fecha: "20261205 100000",
        TipoDeAtencion: "Telemedicina",
        FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Prueba", Instrumento: "Médico" }],
      }),
      clinical.normalizeAttention({
        Id: 102,
        RutPaciente: "10000013-K",
        NombreCompleto: "Paciente Prueba",
        Fecha: "20261112 090000",
        TipoDeAtencion: "Urgencia",
        EsUrgencia: true,
        FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Prueba", Instrumento: "Médico" }],
      }),
      clinical.normalizeAttention({
        Id: 103,
        RutPaciente: "10000013-K",
        NombreCompleto: "Paciente Prueba",
        Fecha: "20251003 140000",
        TipoDeAtencion: "Alta hospitalización",
        FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Prueba", Instrumento: "Médico" }],
      }),
    ];
    store.applyCachedMyAttentions({ cachedAttentions: atts, rawCount: atts.length });

    const dom = {
      attentionList: createFakeElement("div"),
      listLoading: createFakeElement("div"),
      listLoadingText: createFakeElement("span"),
      listCapWarning: createFakeElement("div"),
      listError: createFakeElement("div"),
      resultCount: createFakeElement("span"),
    };
    const listView = createListView({
      dom,
      store,
      clinical,
      callbacks: {
        onPin: () => {},
        onExpand: () => {},
        onOpenDocGroup: () => {},
        onTogglePatientGroup: () => {},
      },
    });
    listView.render();

    const cards = dom.attentionList.querySelectorAll(".att-card");
    assert.deepEqual(
      cards.map((c) => c.dataset.attKind),
      ["telemedicine", "emergency", "inpatient"]
    );
    assert.ok(cards[0].querySelector(".att-kind-icon.kind-telemedicine"));

    const monthDivs = dom.attentionList.querySelectorAll(".list-month-divider");
    assert.deepEqual(
      monthDivs.map((m) => collectText(m)),
      ["Diciembre 2026", "Noviembre 2026", "Octubre 2025"]
    );

    const timelineNodes = buildTimelineNodes({
      visible: atts,
      state: store.state,
      clinical,
      actionsMenuNode: null,
      callbacks: {
        onToggleTimelineOnlyMedical: () => {},
        onSelectFromTimeline: () => {},
        onOpenDoc: () => {},
      },
      registerOpenMenu: () => {},
    });
    const wrap = createFakeElement("div");
    wrap.append(...timelineNodes);
    const tlMonths = wrap.querySelectorAll(".timeline-month-sep").map((n) => collectText(n));
    assert.deepEqual(tlMonths, ["Diciembre", "Noviembre", "Octubre"]);
    const tlEntries = wrap.querySelectorAll(".timeline-entry");
    assert.deepEqual(
      tlEntries.map((e) => e.dataset.attKind),
      ["telemedicine", "emergency", "inpatient"]
    );

    listView.destroy();
  } finally {
    env.restore();
  }
});
