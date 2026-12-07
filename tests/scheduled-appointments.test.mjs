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

    // Re-render all 3 patients -> only the exceptions carry a status icon (Agendado, Inasistente);
    // Completado is the default state of the list and stays silent, with its slot kept for updates.
    listView.render();
    const statusBadges = dom.attentionList.querySelectorAll(".att-status-badge");
    assert.equal(statusBadges.length, 2);
    assert.deepEqual(
      statusBadges.map((b) => b.dataset.status).sort(),
      ["agendado", "inasistente"]
    );
    const completedSlot = dom.attentionList.querySelector('[data-status-slot="1001"]');
    assert.ok(completedSlot, "the completed row keeps its status slot");
    assert.equal(completedSlot.children.length, 0);
    const noshowBadge = statusBadges.find((b) => b.dataset.status === "inasistente");
    const scheduledBadge = statusBadges.find((b) => b.dataset.status === "agendado");
    assert.ok(noshowBadge.classList.contains("is-icon"));
    assert.equal(noshowBadge.attributes["aria-label"], "Inasistente");
    assert.ok(noshowBadge.querySelector("svg"));
    assert.ok(scheduledBadge.classList.contains("is-icon"));
    assert.equal(scheduledBadge.attributes["aria-label"], "Agendado");
    assert.ok(scheduledBadge.querySelector("svg"));

    // Pin the regular HistorialAtencion Completado row -> the detail banner stays silent too
    // (only the exceptions are flagged, same rule as the list row).
    store.pinAttention(1001);
    detailView.render();
    assert.equal(dom.detailBody.querySelector('.badge-icon[data-status="completado"]'), null);
    assert.equal(dom.detailBody.querySelector(".patient-banner .banner-status-badge"), null);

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

test("an appointment whose attention was saved days later is not listed twice, even without FechaCita", () => {
  const attention = (id, fecha, extra = {}) =>
    clinical.normalizeAttention({
      Id: id,
      IdCita: 0,
      IdUsuario: 70010,
      Fecha: fecha,
      NombreCompleto: "PACIENTE SINTETICO DIFERIDO",
      RutPaciente: "123456785",
      EstadoAtencion: 2,
      ...extra,
    });
  const appointment = (id, inicio, estado = { Id: 3, EsAgendado: true, Nombre: "Agendada" }, extra = {}) => ({
    Id: id,
    FechaHoraInicio: inicio,
    NombreUsuarioAps: "PACIENTE SINTETICO DIFERIDO",
    UsuarioAps: { Id: 70010, Rut: "123456785" },
    EstadoCita: estado,
    ...extra,
  });

  // Seen on 01-12, written and closed on 03-12: one row, the attention, untouched.
  const late = clinical.mergeAttentionsWithScheduled(
    [attention(9911, "20261203 154300")],
    [appointment(8821, "20261201 160000")]
  );
  assert.equal(late.length, 1, "the appointment does not stay as a separate row");
  assert.equal(late[0].id, 9911);
  assert.equal(late[0].isScheduledOnly, false);
  assert.equal(late[0].fechaShort, "03-12-2026", "the attention keeps its own date");
  assert.equal(late[0].flags.abierta, false, "the stale appointment state does not reopen a closed attention");
  assert.notEqual(late[0].appointmentStatus, "agendado");
  assert.equal(late[0].idCita, 8821, "the attention learns which appointment it belongs to");

  // Two appointments, two later attentions: each appointment takes the next free attention.
  const pair = clinical.mergeAttentionsWithScheduled(
    [attention(9912, "20261203 100000"), attention(9913, "20261210 100000")],
    [appointment(8822, "20261201 090000"), appointment(8823, "20261208 090000")]
  );
  assert.deepEqual(pair.map((att) => [att.id, att.idCita]), [[9913, 8823], [9912, 8822]]);

  // Only one later attention for two appointments: the second appointment stays visible.
  const spare = clinical.mergeAttentionsWithScheduled(
    [attention(9914, "20261203 100000")],
    [appointment(8824, "20261201 090000"), appointment(8825, "20261202 090000")]
  );
  assert.deepEqual(spare.map((att) => att.isScheduledOnly), [false, true]);
  assert.equal(spare[1].idCita, 8825);

  // Kept apart: a no-show, an attention of another patient, one already tied to another
  // appointment, one saved before the appointment, and one saved beyond the window.
  const keeps = (attentions, appointments) =>
    clinical.mergeAttentionsWithScheduled(attentions, appointments).filter((att) => att.isScheduledOnly).length;
  assert.equal(
    keeps([attention(9915, "20261203 100000")], [appointment(8826, "20261201 090000", { Id: 11, EsNoShow: true, Nombre: "No se presentó" })]),
    1
  );
  assert.equal(
    keeps(
      [attention(9916, "20261203 100000", { IdUsuario: 70099, RutPaciente: "111111111", NombreCompleto: "PACIENTE SINTETICO OTRO" })],
      [appointment(8827, "20261201 090000")]
    ),
    1
  );
  assert.equal(keeps([attention(9917, "20261203 100000", { IdCita: 7777 })], [appointment(8828, "20261201 090000")]), 1);
  assert.equal(keeps([attention(9918, "20261130 100000")], [appointment(8829, "20261201 090000")]), 1);
  const beyond = new Date(2026, 11, 2 + clinical.LATE_SAVED_ATTENTION_DAYS, 10, 0, 0);
  const stamp = `${beyond.getFullYear()}${String(beyond.getMonth() + 1).padStart(2, "0")}${String(beyond.getDate()).padStart(2, "0")} 100000`;
  assert.equal(keeps([attention(9919, stamp)], [appointment(8830, "20261201 090000")]), 1);

  // A future appointment of a patient seen today is still a future appointment.
  assert.equal(keeps([attention(9920, "20261203 100000")], [appointment(8831, "20261209 090000")]), 1);
});

test("appointment-only rows carry no colour of their own: the state icon is what tells them apart", async () => {
  const { readFile } = await import("node:fs/promises");
  const css = await readFile(new URL("../styles/list.css", import.meta.url), "utf8");
  assert.equal(/\.att-card\.is-scheduled-only/.test(css), false);
});

test("an attention with a known state of its own is never reopened or relabelled by its appointment", () => {
  const NAME = "PACIENTE SINTETICO PRUEBA";
  const attention = (id, fecha, extra = {}) =>
    clinical.normalizeAttention({
      Id: id,
      Fecha: fecha,
      NombreCompleto: NAME,
      RutPaciente: "123456785",
      EstadoAtencion: 2,
      ...extra,
    });
  const appointment = (id, inicio, estado) => ({
    Id: id,
    FechaHoraInicio: inicio,
    NombreUsuarioAps: NAME,
    UsuarioAps: { Id: 70010, Rut: "123456785" },
    EstadoCita: estado,
  });
  const pageRow = (inicio, estado) => ({
    _fromDom: true,
    FechaHoraInicio: inicio,
    NombreUsuarioAps: NAME,
    EstadoCita: { Nombre: estado },
    TipoCupo: "Normal",
  });
  const AGENDADA = { Id: 3, EsAgendado: true, Nombre: "Agendada" };
  const INICIADO = { Id: 4, EsComenzado: true, Nombre: "Iniciado" };
  const COMPLETADO = { Id: 5, EsCompletado: true, Nombre: "Completado" };

  // A row remembered from the page while the patient was being seen ("Iniciado")
  // comes after the API row: it must not reopen the attention closed since then.
  const stale = clinical.mergeAttentionsWithScheduled(
    [attention(9921, "20261203 100000", { IdCita: 8831, IdEstadoPacienteCita: 5 })],
    [appointment(8831, "20261203 093000", COMPLETADO), pageRow("20261203 093000", "Iniciado")]
  );
  assert.equal(stale.length, 1);
  assert.equal(stale[0].flags.abierta, false);
  assert.equal(stale[0].appointmentStatus, "completado");
  assert.equal(stale[0].tipoCupo, "Normal", "the page row still lends its agenda data");
  assert.equal(clinical.getFilterFacets(stale).openCount, 0);

  // Closed attention whose appointment never left "Agendada" or "En espera".
  for (const rows of [
    [appointment(8832, "20261203 093000", AGENDADA)],
    [pageRow("20261203 093000", "En espera")],
  ]) {
    const [row] = clinical.mergeAttentionsWithScheduled([attention(9922, "20261203 100000")], rows);
    assert.equal(row.appointmentStatus, "completado");
    assert.equal(row.appointmentStatusLabel, "Completado");
    assert.equal(clinical.isAttentionCompleted(row), true, "its pre-consultation draft can be cleaned up");
  }

  // Open attention: a stale "En espera" neither closes it nor hides that it is started.
  const [open] = clinical.mergeAttentionsWithScheduled(
    [attention(9923, "20261203 100000", { EstadoAtencion: 1 })],
    [pageRow("20261203 093000", "En espera")]
  );
  assert.equal(open.flags.abierta, true);
  assert.equal(open.appointmentStatus, "iniciado");

  // Own state unknown (lightweight list row): the API appointment may lend its state,
  // a row remembered from the page may not.
  const unknown = () => attention(9924, "20261203 100000", { EstadoAtencion: 0 });
  const [fromApi] = clinical.mergeAttentionsWithScheduled([unknown()], [appointment(8834, "20261203 093000", INICIADO)]);
  assert.equal(fromApi.flags.abierta, true);
  assert.equal(fromApi.appointmentStatus, "iniciado");
  const [fromPage] = clinical.mergeAttentionsWithScheduled([unknown()], [pageRow("20261203 093000", "Iniciado")]);
  assert.equal(fromPage.flags.abierta, false);
  assert.equal(fromPage.appointmentStatus, "completado");
});

test("attention and API appointment contradicting each other: unchanged until checked against real cases", () => {
  // Not settled: which label prevails must be decided by comparing real rows with Eloísa.
  // This only pins that v6.10.2 did not change it in either direction.
  const attention = (estado) =>
    clinical.normalizeAttention({
      Id: 9951,
      IdCita: 8851,
      Fecha: "20261203 100000",
      NombreCompleto: "PACIENTE SINTETICO PRUEBA",
      RutPaciente: "123456785",
      EstadoAtencion: estado,
    });
  const appointment = (estado) => ({
    Id: 8851,
    FechaHoraInicio: "20261203 093000",
    NombreUsuarioAps: "PACIENTE SINTETICO PRUEBA",
    UsuarioAps: { Id: 70010, Rut: "123456785" },
    EstadoCita: estado,
  });
  const [openButCompleted] = clinical.mergeAttentionsWithScheduled(
    [attention(1)],
    [appointment({ Id: 5, EsCompletado: true, Nombre: "Completado" })]
  );
  assert.equal(openButCompleted.flags.abierta, false);
  assert.equal(openButCompleted.appointmentStatus, "completado");
  const [closedButStarted] = clinical.mergeAttentionsWithScheduled(
    [attention(2)],
    [appointment({ Id: 4, EsComenzado: true, Nombre: "Iniciado" })]
  );
  assert.equal(closedButStarted.flags.abierta, true);
  assert.equal(closedButStarted.appointmentStatus, "iniciado");
});

test("a second appointment of the same patient on the same day keeps its own row", () => {
  const merged = clinical.mergeAttentionsWithScheduled(
    [
      clinical.normalizeAttention({
        Id: 9931,
        IdCita: 8841,
        Fecha: "20261203 100000",
        NombreCompleto: "PACIENTE SINTETICO PRUEBA",
        RutPaciente: "123456785",
        EstadoAtencion: 2,
        IdEstadoPacienteCita: 5,
      }),
    ],
    [8841, 8842].map((id) => ({
      Id: id,
      FechaHoraInicio: id === 8841 ? "20261203 093000" : "20261203 150000",
      NombreUsuarioAps: "PACIENTE SINTETICO PRUEBA",
      UsuarioAps: { Id: 70010, Rut: "123456785" },
      EstadoCita:
        id === 8841
          ? { Id: 5, EsCompletado: true, Nombre: "Completado" }
          : { Id: 3, EsAgendado: true, Nombre: "Agendada" },
    }))
  );
  assert.equal(merged.length, 2);
  const attended = merged.find((row) => row.id === 9931);
  assert.equal(attended.idCita, 8841);
  assert.equal(attended.appointmentStatus, "completado");
  const pending = merged.find((row) => row.isScheduledOnly);
  assert.equal(pending.idCita, 8842);
  assert.equal(pending.appointmentStatus, "agendado");
  assert.equal(pending.horaShort, "15:00");
});

test("classifyAppointmentStatus keeps pre-attention states for appointments and unknown attentions only", () => {
  const classify = (params) => Contracts.classifyAppointmentStatus(params).key;
  for (const id of [1, 2, 3]) {
    assert.equal(classify({ idEstadoPacienteCita: id, estadoAtencion: 2, hasAttention: true }), "completado");
    assert.equal(classify({ idEstadoPacienteCita: id, estadoAtencion: 1, hasAttention: true }), "iniciado");
  }
  assert.equal(classify({ idEstadoPacienteCita: 3, estadoAtencion: 0, hasAttention: true }), "agendado");
  assert.equal(classify({ idEstadoPacienteCita: 2, hasAttention: false }), "espera");
  assert.equal(classify({ idEstadoPacienteCita: 11, estadoAtencion: 2, hasAttention: true }), "inasistente");
});

test("opening an attention that was closed meanwhile updates its label together with the padlock", () => {
  const base = clinical.normalizeAttention({
    Id: 9941,
    Fecha: "20261203 100000",
    NombreCompleto: "PACIENTE SINTETICO PRUEBA",
    RutPaciente: "123456785",
    EstadoAtencion: 1,
    IdEstadoPacienteCita: 4,
  });
  assert.equal(base.appointmentStatus, "iniciado");
  const closed = clinical.mergeFullAttention(base, { Id: 9941, Fecha: "20261203 100000", EstadoAtencion: 2 });
  assert.equal(closed.flags.abierta, false);
  assert.equal(closed.appointmentStatus, "completado");
  assert.equal(closed.appointmentStatusLabel, "Completado");

  const noShow = clinical.normalizeAttention({
    Id: 9942,
    Fecha: "20261203 100000",
    NombreCompleto: "PACIENTE SINTETICO PRUEBA",
    RutPaciente: "123456785",
    EstadoAtencion: 2,
    IdEstadoPacienteCita: 11,
  });
  const stillNoShow = clinical.mergeFullAttention(noShow, { Id: 9942, Fecha: "20261203 100000", EstadoAtencion: 2 });
  assert.equal(stillNoShow.appointmentStatus, "inasistente", "a no-show keeps its label");
});
