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
  const attentions = [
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
})();
