// Fake extension APIs for booting the real Side Panel in a headless browser (tests/panel-boot.test.mjs).
// Classic script injected before every other script of sidepanel.html. Synthetic data only (0 PHI).
(() => {
  const query = new URLSearchParams(location.search);
  const report = (kind, detail) => console.error(`PANEL-BOOT-ERROR ${kind}: ${detail}`);
  addEventListener("error", (e) => report("error", `${e.message} @ ${e.filename}:${e.lineno}`));
  addEventListener("unhandledrejection", (e) => {
    const reason = e.reason;
    report("rejection", (reason && (reason.stack || reason.message)) || String(reason));
  });

  const pad = (n) => String(n).padStart(2, "0");
  const rayenDay = (daysAgo, hour) => {
    const d = new Date();
    d.setDate(d.getDate() - daysAgo);
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())} ${pad(hour)}3000`;
  };
  const session = { loggedIn: true, doctorName: "Profesional Prueba", nodeName: "Hospital Prueba", nodeId: 1, fnpId: 1 };
  const activePatient = { name: "Paciente Sintetico Activo", rutRaw: "111111111" };
  const benchCount = Math.max(0, Number(query.get("bench") || 0));

  // Avoid real cold-profile LevelDB/IndexedDB disk I/O racing Chrome's --virtual-time-budget
  // on busy CI VMs: the real Side Panel handles unavailable IndexedDB gracefully in RAM.
  if (benchCount > 0) {
    try {
      Object.defineProperty(window, "indexedDB", { value: undefined, configurable: true });
    } catch {
      // ignore if non-configurable
    }
  }

  function buildBenchAttentions(count) {
    const diagnoses = [
      { DescripcionClasificacion: "I10 Hipertensión esencial", DescripcionDiagnostico: "HTA controlada" },
      { DescripcionClasificacion: "E11 Diabetes mellitus tipo 2", DescripcionDiagnostico: "DM2 en control" },
      { DescripcionClasificacion: "E78 Dislipidemia", DescripcionDiagnostico: "Dislipidemia mixta" },
      { DescripcionClasificacion: "G44 Cefalea tensional", DescripcionDiagnostico: "Cefalea episódica" },
    ];
    const drugs = ["Losartán 50 mg", "Metformina 850 mg", "Atorvastatina 20 mg", "Paracetamol 500 mg"];
    const out = [];
    for (let i = 0; i < count; i += 1) {
      const patientIdx = i % Math.max(1, Math.floor(count / 2));
      const rutNum = 10000000 + patientIdx;
      const isOpen = i % 10 === 0;
      const dx = diagnoses[i % diagnoses.length];
      out.push({
        Id: 1000 + i,
        IdCita: 5000 + i,
        Fecha: rayenDay(i % 28, 8 + (i % 10)),
        RutPaciente: `${rutNum}1`,
        NombreCompleto: `Paciente Sintetico ${String(patientIdx + 1).padStart(3, "0")}`,
        EstadoAtencion: isOpen ? 1 : 2,
        TipoDeAtencion: i % 5 === 0 ? "TLM Cardiología" : "Consulta médica",
        Diagnosticos: [dx],
        Anamnesis: [{ MotivoConsulta: "Control", HistoriaEnfermedad: "Evolución sintética de prueba." }],
        Prescripciones: [{ Id: 9000 + i, Descripcion: drugs[i % drugs.length], Observacion: "1/d" }],
        Recetas: [{ Id: 7000 + i, TipoReceta: "Crónica" }],
      });
    }
    return out;
  }

  const attentions = benchCount > 0
    ? buildBenchAttentions(benchCount)
    : [
        { Id: 101, IdCita: 201, Fecha: rayenDay(0, 9), RutPaciente: "123456785", NombreCompleto: "Paciente Sintetico Prueba", EstadoAtencion: 1 },
        { Id: 102, IdCita: 202, Fecha: rayenDay(1, 10), RutPaciente: "222222222", NombreCompleto: "Paciente Sintetico Dos", EstadoAtencion: 2 },
        { Id: 103, IdCita: 203, Fecha: rayenDay(3, 11), RutPaciente: "333333333", NombreCompleto: "Paciente Sintetico Tres", EstadoAtencion: 2 },
      ];

  async function bridge(payload) {
    switch (payload.action) {
      case "GET_SESSION":
      case "PING":
      case "GET_ACTIVE_PATIENT":
        return { ok: true, session, activePatient };
      case "FETCH_MY_ATTENTIONS":
        return { ok: true, session, activePatient, hitCap: false, attentions, appointments: [] };
      case "FETCH_SCHEDULED_APPOINTMENTS":
        return { ok: true, appointments: [] };
      default:
        return { ok: false, error: `panel-stub: ${payload.action}` };
    }
  }

  const memoryArea = () => {
    const data = {};
    return {
      async get(keys) {
        if (keys == null) return { ...data };
        const list = Array.isArray(keys) ? keys : typeof keys === "string" ? [keys] : Object.keys(keys);
        const out = {};
        for (const key of list) if (key in data) out[key] = data[key];
        return out;
      },
      async set(items) {
        Object.assign(data, items);
      },
      async remove(keys) {
        for (const key of [].concat(keys)) delete data[key];
      },
      async clear() {
        for (const key of Object.keys(data)) delete data[key];
      },
      onChanged: { addListener() {}, removeListener() {} },
    };
  };

  window.chrome = {
    runtime: {
      async sendMessage(msg) {
        return msg && msg.type === "ELOISA_BRIDGE_CALL" ? bridge(msg.payload || {}) : { ok: false };
      },
      onMessage: { addListener() {}, removeListener() {} },
      getManifest: () => ({ version: "0.0.0-panel-boot" }),
      getURL: (p) => `/${String(p).replace(/^\//, "")}`,
    },
    storage: {
      sync: memoryArea(),
      local: memoryArea(),
      session: memoryArea(),
      onChanged: { addListener() {}, removeListener() {} },
    },
    permissions: { contains: async () => false, request: async () => false },
    tabs: { create: async () => ({}) },
  };

  const search = query.get("search");
  if (search) {
    setTimeout(() => {
      const input = document.getElementById("searchInput");
      input.value = search;
      input.dispatchEvent(new Event("input"));
    }, 1500);
  }

  if (benchCount > 0) {
    let ran = false;
    const runBenchIfReady = () => {
      if (ran) return false;
      const countEl = document.getElementById("resultCount");
      const listEl = document.getElementById("attentionList");
      if (!countEl || !listEl || !String(countEl.textContent || "").includes(`${benchCount} atenciones`)) {
        return false;
      }
      ran = true;
      const initialDomRows = listEl.querySelectorAll(".att-card").length;

      // 1. Synchronous group-by-patient switch (400 attentions -> 200 patient groups, progressively sliced)
      const btnPatients = document.getElementById("btnViewPatients");
      const btnChrono = document.getElementById("btnViewChrono");
      const tGroup = performance.now();
      btnPatients.click();
      listEl.getBoundingClientRect();
      const groupByPatientMs = Math.round((performance.now() - tGroup) * 10) / 10;
      const groupDomRows = listEl.querySelectorAll(".patient-group-header").length;
      const groupCountText = String(countEl.textContent || "").trim();
      btnChrono.click();

      // 2. Synchronous status filter ("iniciado" -> 40 open encounters)
      const statusSel = document.getElementById("selectStatusFilter");
      const tStatus = performance.now();
      statusSel.value = "iniciado";
      statusSel.dispatchEvent(new Event("change"));
      listEl.getBoundingClientRect();
      const statusFilterMs = Math.round((performance.now() - tStatus) * 10) / 10;
      const openFilteredText = String(countEl.textContent || "").trim();
      const openDomRows = listEl.querySelectorAll(".att-card").length;
      statusSel.value = "";
      statusSel.dispatchEvent(new Event("change"));

      // 3. Search filter ("diabetes" -> 100 matching attentions) + synchronous clear
      const searchInput = document.getElementById("searchInput");
      const clearBtn = document.getElementById("btnClearSearch");
      searchInput.value = "diabetes";
      searchInput.dispatchEvent(new Event("input"));
      setTimeout(() => {
        const searchFilteredText = String(countEl.textContent || "").trim();

        const tClear = performance.now();
        clearBtn.click();
        listEl.getBoundingClientRect();
        const clearSearchMs = Math.round((performance.now() - tClear) * 10) / 10;
        const restoredText = String(countEl.textContent || "").trim();

        // 4. Dark theme switch + style/layout flush
        const tDark = performance.now();
        document.documentElement.setAttribute("data-theme", "dark");
        const darkBg = getComputedStyle(document.body).backgroundColor;
        const darkThemeMs = Math.round((performance.now() - tDark) * 10) / 10;

        const payloadJson = JSON.stringify({
          benchCount,
          initialDomRows,
          groupDomRows,
          groupCountText,
          groupByPatientMs,
          statusFilterMs,
          openFilteredText,
          openDomRows,
          searchFilteredText,
          clearSearchMs,
          restoredText,
          darkThemeMs,
          darkBg,
        });
        const holder = document.createElement("script");
        holder.id = "panelBenchResult";
        holder.type = "application/json";
        holder.textContent = payloadJson;
        document.body.appendChild(holder);
        console.log(`PANEL-BENCH-RESULT ${payloadJson}`);
      }, 300);
      return true;
    };

    const startObserving = () => {
      if (runBenchIfReady()) return;
      const target = document.getElementById("resultCount") || document.body;
      if (!target) return;
      let done = false;
      let ticks = 0;
      let timerId = null;
      const finish = () => {
        done = true;
        obs.disconnect();
        if (timerId != null) {
          clearTimeout(timerId);
          timerId = null;
        }
      };
      const obs = new MutationObserver(() => {
        if (!done && runBenchIfReady()) finish();
      });
      obs.observe(target, { childList: true, characterData: true, subtree: true });
      timerId = setTimeout(() => {
        if (!done && runBenchIfReady()) finish();
      }, 4000);
    };

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", startObserving, { once: true });
    } else {
      startObserving();
    }
  }
})();
