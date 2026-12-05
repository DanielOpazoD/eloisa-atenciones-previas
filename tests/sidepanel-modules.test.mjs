import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { createPatientExtrasManager } from "../ui/patient-extras.js";
import { buildSidePanelCommands } from "../ui/command-palette.js";

const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");

test("createPatientExtrasManager coalesces in-flight fetches, guards against post-logout races, and opens SAS attachments", async () => {
  let loggedIn = true;
  let sessionExpiredCalls = 0;
  let bridgeCalls = 0;
  let resolveFetch = null;
  const openedUrls = [];
  const toasts = [];
  let updates = 0;

  const extras = createPatientExtrasManager({
    LruCache,
    clinical,
    callBridge: (payload) => {
      if (payload.action === clinical.ACTIONS.FETCH_PATIENT_PROFILE_AND_ATTACHMENTS) {
        bridgeCalls += 1;
        return new Promise((resolve) => {
          resolveFetch = resolve;
        });
      }
      if (payload.action === clinical.ACTIONS.RESOLVE_ATTACHMENT_URL) {
        return Promise.resolve({
          ok: true,
          url: "https://storage.example.blob.core.windows.net/docs/78001/informe.pdf?sig=ok",
        });
      }
      return Promise.resolve({ ok: false });
    },
    openUrl: (u) => openedUrls.push(u),
    getSession: () => (loggedIn ? { loggedIn: true, nodeId: 5576 } : null),
    onSessionExpired: () => {
      sessionExpiredCalls += 1;
    },
    onUpdated: () => {
      updates += 1;
    },
    showToast: (m) => toasts.push(m),
  });

  const att = { id: 901, idUsuario: 78001, rutRaw: "111111111" };

  // 1. Concurrent calls coalesce into a single bridge request
  const p1 = extras.load(att);
  const p2 = extras.load(att);
  assert.equal(bridgeCalls, 1);
  assert.equal(extras.isLoading(att), true);

  resolveFetch({
    ok: true,
    idUsuario: 78001,
    userAps: { InstitucionPrevisional: { Nombre: "Fonasa" }, ConvenioPrevisional: { Nombre: "Fonasa B" } },
    attachments: [],
    farmacosEnUso: [
      {
        Id: 10,
        IdReceta: 55,
        FechaReceta: "20261101 090000",
        Descripcion: "Metformina 850 mg comprimido: 1 comprimido cada 12 horas",
      },
    ],
  });

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1, r2);
  assert.equal(r1.profile.fonasaLevel, "B");
  assert.equal(r1.farmacosEnUso.length, 1);
  assert.equal(extras.isLoading(att), false);
  assert.equal(extras.getCached(att).profile.fonasaLevel, "B");
  assert.ok(updates >= 2);

  // 2. Subsequent load hits RAM cache with 0 bridge calls
  const r3 = await extras.load(att);
  assert.equal(bridgeCalls, 1);
  assert.equal(r3, r1);

  // 3. Epoch guard ignores stale response resolving after clear() (logout race)
  const att2 = { id: 902, idUsuario: 78002, rutRaw: "222222222" };
  const stalePromise = extras.load(att2);
  assert.equal(bridgeCalls, 2);
  extras.clear();
  resolveFetch({
    ok: true,
    idUsuario: 78002,
    userAps: { InstitucionPrevisional: { Nombre: "Fonasa" }, ConvenioPrevisional: { Nombre: "Fonasa D" } },
    attachments: [],
    farmacosEnUso: [],
  });
  const staleResult = await stalePromise;
  assert.equal(staleResult, null);
  assert.equal(extras.getCached(att2), null);

  // 4. openAttachment opens active doc and skips restricted doc
  const opened = await extras.openAttachment(
    { idUsuario: 78001, idNodo: 5576, pathAzure: "docs/informe.pdf", fileName: "informe.pdf", restricted: false },
    0
  );
  assert.equal(opened, true);
  assert.equal(openedUrls.length, 1);
  assert.equal(
    await extras.openAttachment({ pathAzure: "docs/priv.pdf", restricted: true }),
    false
  );
  assert.equal(sessionExpiredCalls, 0);
  loggedIn = false;
  assert.equal(await extras.load(att), null);
});

test("buildSidePanelCommands and store.togglePrivacyMode expose consistent commands across modes", () => {
  const store = createStore({ LruCache, RequestGate, clinical });
  store.setSession({ loggedIn: true, fnpId: 100001, doctorName: "Dr. Test", nodeName: "HHR" });

  assert.equal(store.state.privacyMode, false);
  store.togglePrivacyMode();
  assert.equal(store.state.privacyMode, true);
  // Privacy mode stays ephemeral (never serialized into synced preferences)
  assert.equal("privacyMode" in store.serializePreferences(), false);

  const triggered = [];
  const actions = {
    openSummary: () => triggered.push("summary"),
    clinicalAction: (_att, a) => triggered.push(`action:${a}`),
    openRxText: () => triggered.push("rx"),
    openFullHistory: () => triggered.push("history"),
    printOption: (_att, m) => triggered.push(`print:${m}`),
    copyRut: (r) => triggered.push(`rut:${r}`),
    toggleTimeline: () => triggered.push("timeline"),
    backToMine: () => triggered.push("back"),
    toggleOpenOnly: () => triggered.push("openOnly"),
    toggleFollowPatient: () => triggered.push("follow"),
    focusSearch: () => triggered.push("search"),
    togglePrivacyMode: () => triggered.push("privacy"),
    toggleExpand: () => triggered.push("expand"),
    toggleFilters: () => triggered.push("filters"),
    refresh: () => triggered.push("refresh"),
  };

  const att = clinical.normalizeAttention({
    Id: 930001,
    IdCita: 830001,
    IdUsuarioAps: 78001,
    EstadoAtencion: 1,
    Fecha: "20261204 090000",
    RutPaciente: "111111111",
    NombreCompleto: "Paciente Prueba",
    FuncionariosPrestadores: [{ Id: 100001, NombreCompleto: "Dr. Test", Instrumento: "Médico" }],
    Prescripciones: [{ Id: 1, Descripcion: "Losartán 50 mg: 1 comp/d" }],
  });

  const cmds = buildSidePanelCommands({
    state: store.state,
    activeAttention: att,
    openCount: 2,
    clinical,
    actions,
  });

  const ids = cmds.map((c) => c.id);
  assert.ok(ids.includes("patient-summary"));
  assert.ok(ids.includes("rx-text"));
  assert.ok(ids.includes("edit-anamnesis"));
  assert.ok(ids.includes("toggle-open-only"));
  assert.ok(ids.includes("toggle-follow-patient"));
  assert.ok(ids.includes("toggle-privacy"));

  const privacyCmd = cmds.find((c) => c.id === "toggle-privacy");
  assert.equal(privacyCmd.title, "Desactivar modo privacidad");
  privacyCmd.run();
  cmds.find((c) => c.id === "toggle-open-only").run();
  assert.deepEqual(triggered, ["privacy", "openOnly"]);
});
