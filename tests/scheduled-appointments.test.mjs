import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { installFakeDom, createFakeElement, collectText } from "./helpers/fake-dom.mjs";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { createFilterBar } from "../ui/filter-bar.js";
import { createListView } from "../ui/list-view.js";
import { createDetailView } from "../ui/detail-view.js";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const { LruCache, RequestGate } = require("../lib/lru.js");
const { createContentBridge } = require("../content.js");

test("classifyAppointmentStatus maps Rayen EstadoCita flags, IDs, and Eloísa UI strings accurately", () => {
  assert.equal(Contracts.classifyAppointmentStatus({ estadoCita: { Id: 3, EsAgendado: true, Nombre: "Agendada" } }).key, "agendado");
  assert.equal(Contracts.classifyAppointmentStatus({ estadoCita: { Id: 4, EsComenzado: true, Nombre: "Iniciado" } }).key, "iniciado");
  assert.equal(Contracts.classifyAppointmentStatus({ estadoCita: { Id: 5, EsCompletado: true, Nombre: "Completado" } }).key, "completado");
  assert.equal(Contracts.classifyAppointmentStatus({ estadoCita: { Id: 11, EsNoShow: true, Nombre: "No se Presentó" } }).key, "inasistente");
  assert.equal(Contracts.classifyAppointmentStatus({ estadoCita: "Inasistente" }).key, "inasistente");
  assert.equal(Contracts.classifyAppointmentStatus({ estadoCita: "En espera" }).key, "espera");
  assert.equal(Contracts.classifyAppointmentStatus({ estadoCita: "Cancelado" }).key, "cancelado");
  assert.equal(Contracts.classifyAppointmentStatus({ hasAttention: true, estadoAtencion: 2 }).key, "completado");
  assert.equal(Contracts.classifyAppointmentStatus({ hasAttention: true, estadoAtencion: 1, isOpen: true }).key, "iniciado");
});

test("mergeAttentionsWithScheduled deduplicates existing encounters, keeps Agendado/Inasistente rows, and inherits patient demographics", () => {
  const existing = [
    // Today's already-initiated encounter (with clinical note)
    clinical.normalizeAttention({
      Id: 9001,
      IdCita: 7001,
      IdUsuario: 50001,
      Fecha: "20261204 103000",
      NombreCompleto: "ALBERTO SEGUNDO PERALTA CONTRERAS",
      RutPaciente: "112223334",
      FechaNacimiento: "19600110",
      IdSexo: 1,
      EstadoAtencion: 1,
      TipoDeAtencion: "Medicina Interna CAE - Control",
      Diagnosticos: [{ Id: 1, DescripcionDiagnostico: "Hipertensión esencial" }],
    }),
    // Prior visit 1 month ago for a patient who is Agendado today
    clinical.normalizeAttention({
      Id: 8500,
      IdCita: 6500,
      IdUsuario: 50002,
      Fecha: "20261101 090000",
      NombreCompleto: "ELENA MARGARITA RIQUELME ZUÑIGA",
      RutPaciente: "123334445",
      FechaNacimiento: "19720615",
      IdSexo: 2,
      EstadoAtencion: 2,
      TipoDeAtencion: "Medicina Interna CAE - Control",
    }),
  ];

  const scheduled = [
    // Same encounter as IdCita 7001 (truncated DOM name) -> must merge, NOT duplicate!
    {
      _fromDom: true,
      FechaHoraInicio: "20261204 103000",
      NombreUsuarioAps: "ALBERTO SEGUNDO PERALTA CON...",
      EstadoCita: { Nombre: "Iniciado" },
      RazonCita: "Control",
      TipoCupo: "Normal",
    },
    // Today 11:00 Agendado (DOM-only without RUT) -> must inherit idUsuario & RUT from prior encounter!
    {
      _fromDom: true,
      FechaHoraInicio: "20261204 110000",
      NombreUsuarioAps: "ELENA MARGARITA RIQUELME ZUÑIGA",
      EstadoCita: { Nombre: "Agendado" },
      RazonCita: "Control",
      TipoCupo: "Normal",
      TipoDeAtencion: "ME, Medicina interna cae - consulta repetida",
    },
    // Today 11:30 Inasistente from ListaPacientesCitados API
    {
      Id: 7003,
      FechaHoraInicio: "20261204 113000",
      NombreUsuarioAps: "SOFIA CARMEN PIZARRO TAPIA",
      UsuarioAps: { Id: 50003, Rut: "134445556", FechaDeNacimiento: "19850320", IdSexo: 2 },
      EstadoCita: { Id: 11, EsNoShow: true, Nombre: "No se Presentó" },
      TipoDeAtencion: { Nombre: "Medicina Interna CAE - Consulta Nueva" },
      Razon: { Nombre: "Control" },
    },
  ];

  const merged = clinical.mergeAttentionsWithScheduled(existing, scheduled, {
    nodeId: 5576,
    fnpId: 99,
    doctorName: "Dr. Prueba",
  });

  // 2 historical + 2 new scheduled-only (10:30 merged cleanly into Id 9001)
  assert.equal(merged.length, 4);

  const initiated = merged.find((a) => a.id === 9001);
  assert.ok(initiated);
  assert.equal(initiated.isScheduledOnly, false);
  assert.equal(initiated.appointmentStatus, "iniciado");
  assert.equal(initiated.razonCita, "Control");
  assert.equal(initiated.diagnosticos.length, 1);

  const agendado = merged.find((a) => a.appointmentStatus === "agendado");
  assert.ok(agendado);
  assert.equal(agendado.isScheduledOnly, true);
  assert.equal(agendado.idUsuario, 50002, "Must inherit idUsuario from prior encounter");
  assert.equal(agendado.rutRaw, "123334445", "Must inherit RUT from prior encounter");

  const inasistente = merged.find((a) => a.appointmentStatus === "inasistente");
  assert.ok(inasistente);
  assert.equal(inasistente.id, -7003);
  assert.equal(inasistente.idCita, 7003);
  assert.equal(inasistente.idUsuario, 50003);
  assert.equal(inasistente.appointmentStatusLabel, "Inasistente");
});

test("content bridge fetches ListaPacientesCitados in parallel, fails soft on 403, and reads Pacientes citados DOM", async () => {
  const env = installFakeDom();
  try {
    // Build a realistic Eloísa "Pacientes citados" DOM table + date input + blue banner
    const dateInput = createFakeElement("input");
    dateInput.value = "04-12-2026";
    const banner = createFakeElement("div");
    banner.className = "alert alert-info";
    banner.textContent = "Paciente de 64 años 2 meses 0 día, pertenece al sector Norte y su run es 10555666k";

    const table = createFakeElement("table");
    const thead = createFakeElement("thead");
    const headRow = createFakeElement("tr");
    for (const col of ["Hora cita", "Estado", "Nombre", "Tipo cupo", "Llegada", "Llamada", "Razón de la cita", "Tipo de atención"]) {
      const th = createFakeElement("th");
      th.textContent = col;
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = createFakeElement("tbody");
    const mkRow = (vals, selected = false) => {
      const tr = createFakeElement("tr");
      if (selected) tr.classList.add("selected");
      for (const v of vals) {
        const td = createFakeElement("td");
        td.textContent = v;
        tr.appendChild(td);
      }
      return tr;
    };
    tbody.appendChild(mkRow(["10:30", "Iniciado", "CARLOS ALFONSO BRAVO SILVA", "Normal", "", "", "Control", "ME, Medicina interna"], true));
    tbody.appendChild(mkRow(["11:00", "Agendado", "MARIA JOSE FUENTES ROJAS", "Normal", "", "", "Control", "ME, Medicina interna"], false));
    table.appendChild(tbody);

    env.fakeDoc.body.appendChild(dateInput);
    env.fakeDoc.body.appendChild(banner);
    env.fakeDoc.body.appendChild(table);
    env.fakeDoc.querySelectorAll = (sel) => env.fakeDoc.body.querySelectorAll(sel);
    env.fakeDoc.querySelector = (sel) => env.fakeDoc.body.querySelector(sel);

    const sessionJson = JSON.stringify({
      accessToken: "tok-valid",
      nodo: JSON.stringify({ id: 5576, razonSocial: "Hospital Prueba" }),
      funcionarioPrestador: JSON.stringify({ id: 439550, instrumentos: [{ Nombre: "Médico" }] }),
      nombre: "Dr.",
      apellidoPaterno: "Prueba",
    });

    const requestedUrls = [];
    const bridge = createContentBridge({
      contracts: Contracts,
      origin: "https://clinicohangaroa.eloisa.cl",
      getHref: () => "https://clinicohangaroa.eloisa.cl/main",
      storage: { getItem: (k) => (k === "userSession" ? sessionJson : null) },
      doc: env.fakeDoc,
      fetchImpl: async (url) => {
        requestedUrls.push(String(url));
        if (String(url).includes("ListaPacientesCitados")) {
          // Simulate 403 on endpoint -> must fail-soft and NOT break FETCH_MY_ATTENTIONS!
          return { ok: false, status: 403, text: async () => '{"Message":"Forbidden"}' };
        }
        if (String(url).includes("HistorialAtencion")) {
          return { ok: true, status: 200, text: async () => "[]" };
        }
        return { ok: true, status: 200, text: async () => "[]" };
      },
    });

    const res = await bridge.handleAction({
      action: Contracts.ACTIONS.FETCH_MY_ATTENTIONS,
      fromDate: "20261204 000000",
      toDate: "20261204 235959",
    });

    assert.equal(res.ok, true);
    assert.ok(requestedUrls.some((u) => u.includes("Citas/ListaPacientesCitados/5576/")));
    assert.equal(res.appointments.length, 2, "Must capture both DOM Pacientes citados rows even if API returned 403");
    assert.equal(res.appointments[0].EstadoCita.Nombre, "Iniciado");
    assert.equal(res.appointments[0].RutUsuarioAps, "10555666K");
    assert.equal(res.appointments[1].EstadoCita.Nombre, "Agendado");
  } finally {
    env.restore();
  }
});

test("filter-bar, list-view, and detail-view support Estado filter and scheduled-only appointment cards", () => {
  const env = installFakeDom();
  try {
    const store = createStore({ LruCache, RequestGate, clinical });
    store.applyMyAttentionsResult({
      session: { loggedIn: true, fnpId: 99, nodeId: 5576, doctorName: "Dr. Prueba" },
      rawAttentions: [
        {
          Id: 1001,
          Fecha: "20261204 090000",
          NombreCompleto: "PACIENTE COMPLETADO UNO",
          RutPaciente: "111111111",
          EstadoAtencion: 2,
          TipoDeAtencion: "Control Crónico",
        },
      ],
      rawAppointments: [
        {
          Id: 8001,
          FechaHoraInicio: "20261204 110000",
          NombreUsuarioAps: "PACIENTE AGENDADO DOS",
          UsuarioAps: { Id: 60002, Rut: "222222222" },
          EstadoCita: { Id: 3, EsAgendado: true, Nombre: "Agendada" },
          TipoDeAtencion: { Nombre: "Medicina Interna CAE" },
          Razon: { Nombre: "Control" },
        },
        {
          Id: 8002,
          FechaHoraInicio: "20261204 113000",
          NombreUsuarioAps: "PACIENTE INASISTENTE TRES",
          UsuarioAps: { Id: 60003, Rut: "333333333" },
          EstadoCita: { Id: 11, EsNoShow: true, Nombre: "No se Presentó" },
          TipoDeAtencion: { Nombre: "Medicina Interna CAE" },
        },
      ],
    });

    const dom = {
      selectStatusFilter: createFakeElement("select"),
      selectAttentionType: createFakeElement("select"),
      selectIcFilter: createFakeElement("select"),
      activeFiltersStrip: createFakeElement("div"),
      btnClearFilters: createFakeElement("button"),
      optionsDrawer: createFakeElement("div"),
      icHydrationHint: createFakeElement("div"),
      attentionList: createFakeElement("div"),
      listLoading: createFakeElement("div"),
      listLoadingText: createFakeElement("span"),
      listError: createFakeElement("div"),
      listCapWarning: createFakeElement("div"),
      resultCount: createFakeElement("span"),
      detailEmpty: createFakeElement("div"),
      detailContentWrap: createFakeElement("div"),
      detailBody: createFakeElement("div"),
    };

    const filterBar = createFilterBar({ dom, store });
    filterBar.sync();

    // Status select must contain Todos + Agendado (1) + Completado (1) + Inasistente (1)
    const statusOpts = dom.selectStatusFilter.children.map((o) => `${o.value}:${o.textContent}`);
    assert.ok(statusOpts.includes("agendado:Agendado (1)"));
    assert.ok(statusOpts.includes("completado:Completado (1)"));
    assert.ok(statusOpts.includes("inasistente:Inasistente (1)"));

    // Filter to Agendado -> only 1 visible row + removable status pill
    store.setStatusFilter("agendado");
    filterBar.sync();
    assert.equal(store.getVisibleAttentions().length, 1);
    assert.equal(store.getVisibleAttentions()[0].appointmentStatus, "agendado");
    assert.ok(collectText(dom.activeFiltersStrip).includes("Estado: Agendado"));

    // Render list-view and verify status pill renders on Agendado row
    const listView = createListView({
      dom,
      store,
      clinical,
      callbacks: { onPin: () => {}, onExpand: () => {}, onOpenDocGroup: () => {}, onTogglePatientGroup: () => {} },
    });
    listView.render();
    const firstScheduledBadge = dom.attentionList.querySelector('.att-status-badge.is-icon[data-status="agendado"]');
    assert.ok(firstScheduledBadge && firstScheduledBadge.querySelector("svg"));
    assert.equal(firstScheduledBadge.attributes["aria-label"], "Agendado");

    // Pin the scheduled-only Agendado appointment -> detail-view renders Cita programada card with CTAs
    const openedHistory = [];
    const triggeredAi = [];
    const scheduledAtt = store.getVisibleAttentions()[0];
    store.pinAttention(scheduledAtt.id);
    const detailView = createDetailView({
      dom,
      store,
      clinical,
      callbacks: {
        onCopy: () => {},
        onOpenHistory: (a) => openedHistory.push(a.id),
        onPrintOption: () => {},
        onClinicalAction: (a, act) => triggeredAi.push({ id: a.id, act }),
        onOpenDoc: () => {},
        onOpenDocGroup: () => {},
        onSelectFromTimeline: () => {},
      },
    });
    detailView.render();

    const detailTxt = collectText(dom.detailBody);
    assert.ok(detailTxt.includes("Cita programada"));
    assert.ok(detailTxt.includes("Ver historial completo"));
    assert.ok(detailTxt.includes("Asistente IA (sin ID)"));

    // Clicking the removable pill clears status filter back to all 3 patients
    dom.activeFiltersStrip.querySelector(".status-pill").click();
    assert.equal(store.state.statusFilter, "");
    assert.equal(store.getVisibleAttentions().length, 3);

    // Re-render all 3 patients -> ALL rows show status indicators (subtle SVG icons for Completado/Inasistente/Iniciado, text badge for Agendado)
    listView.render();
    const statusBadges = dom.attentionList.querySelectorAll(".att-status-badge");
    assert.equal(statusBadges.length, 3);
    assert.deepEqual(
      statusBadges.map((b) => b.dataset.status).sort(),
      ["agendado", "completado", "inasistente"]
    );
    const completedBadge = statusBadges.find((b) => b.dataset.status === "completado");
    const noshowBadge = statusBadges.find((b) => b.dataset.status === "inasistente");
    const scheduledBadge = statusBadges.find((b) => b.dataset.status === "agendado");
    assert.ok(completedBadge.classList.contains("is-icon"));
    assert.equal(completedBadge.attributes["aria-label"], "Completado");
    assert.ok(completedBadge.querySelector("svg"));
    assert.ok(noshowBadge.classList.contains("is-icon"));
    assert.equal(noshowBadge.attributes["aria-label"], "Inasistente");
    assert.ok(noshowBadge.querySelector("svg"));
    assert.ok(scheduledBadge.classList.contains("is-icon"));
    assert.equal(scheduledBadge.attributes["aria-label"], "Agendado");
    assert.ok(scheduledBadge.querySelector("svg"));

    // Pin the regular HistorialAtencion Completado row -> detail banner MUST show subtle Completado icon!
    store.pinAttention(1001);
    detailView.render();
    const detailStatusIcon = dom.detailBody.querySelector('.badge-icon[data-status="completado"]');
    assert.ok(detailStatusIcon && detailStatusIcon.querySelector("svg"));
    assert.equal(detailStatusIcon.attributes["aria-label"], "Completado");

    // Updating row status dynamically via updateRow (e.g. hydration) updates status slot to subtle Iniciado icon without duplicating row-1 lock
    store.patchAttentionMeta(1001, { estadoAtencion: 1 });
    listView.updateRow(store.findAttentionById(1001));
    const slot1001 = dom.attentionList.querySelector('[data-status-slot="1001"]');
    const iniciadoBadge = slot1001?.querySelector('.att-status-badge.is-icon[data-status="iniciado"]');
    assert.ok(iniciadoBadge && iniciadoBadge.querySelector("svg"));
    assert.equal(iniciadoBadge.attributes["aria-label"], "Iniciado");
    const lockSlot1001 = dom.attentionList.querySelector('[data-lock-slot="1001"]');
    assert.equal(lockSlot1001?.children?.length || 0, 0);

    detailView.destroy();
  } finally {
    env.restore();
  }
});

test("mergeAttentionsWithScheduled deduplicates when HistorialAtencion was closed on a later day using FechaCita", () => {
  const existing = [
    clinical.normalizeAttention({
      Id: 9901,
      IdCita: 0,
      IdUsuario: 70001,
      Fecha: "20261203 154300",
      FechaCita: "20261201 160000",
      NombreCompleto: "PACIENTE TELECONSULTA DIFERIDA",
      RutPaciente: "141112223",
      EstadoAtencion: 2,
    }),
  ];

  const scheduled = [
    {
      Id: 8810,
      FechaHoraInicio: "20261201 160000",
      NombreUsuarioAps: "PACIENTE TELECONSULTA DIFERIDA",
      UsuarioAps: { Id: 70001, Rut: "141112223" },
      EstadoCita: { Id: 5, EsCompletado: true, Nombre: "Completado" },
    },
  ];

  const merged = clinical.mergeAttentionsWithScheduled(existing, scheduled);
  assert.equal(merged.length, 1, "Must NOT duplicate when FechaCita matches appointment date");
  assert.equal(merged[0].id, 9901);
  assert.equal(merged[0].idCita, 8810);
  assert.equal(merged[0].appointmentStatus, "completado");
});
