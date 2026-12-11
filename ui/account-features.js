// @ts-check
/**
 * Account-backed encrypted features bundle:
 *  - Personal Firebase E2EE account (`account`, `accountModal`)
 *  - Pre-consultation drafts (`preconsultDrafts`, `preconsultGenerator`, `preconsultModal`)
 *  - Personal encrypted Clinical Follow-up Tasks (`clinicalTasksStore`, `clinicalTasksModal`, `clinicalTasksIndicator`)
 *
 * Extracted from `ui/modal-registry.js` so all E2EE account lifecycle coordination lives
 * in one small, focused module.
 */
import {
  loadStoredValue,
  saveStoredValue,
  removeStoredValue,
  loadSyncedValue,
  saveSyncedValue,
  removeSyncedValue,
  loadSessionValue,
  saveSessionValue,
  removeSessionValue,
  hasAiHostPermission,
  requestAiHostPermission,
  callAiCompletion,
  callFirebase,
  requestHostPermissions,
} from "./bridge.js";
import { createAccountSession } from "./account-session.js";
import { createAccountKeyStore } from "./account-crypto.js";
import { createAccountSyncItems } from "./account-sync-items.js";
import { createAccount } from "./account.js";
import { createAccountModal } from "./account-modal.js";
import { createLazyModal } from "./lazy-modal.js";
import { createAiConfigStore } from "./ai-config-store.js";
import { createPreconsultDrafts } from "./preconsult-drafts.js";
import { createPreconsultGenerator } from "./preconsult-generator.js";
import { createSettingsCenterModal } from "./settings-center-modal.js";
import { themeToast, densityToast } from "./topbar-menu.js";
import { createPreconsultModal } from "./preconsult-modal.js";
import { createClinicalTasksStore } from "./clinical-tasks-store.js";
import { createClinicalTasksIndicator, createClinicalTasksModal } from "./clinical-tasks-modal.js";

/**
 * @import { Attention, SanitizedSession } from "../lib/clinical/types.js"
 * @typedef {ReturnType<typeof import("./store.js").createStore>} SidePanelStore
 * @typedef {typeof import("../lib/clinical/index.js")} ClinicalDomainApi
 * @typedef {ReturnType<typeof import("./patient-extras.js").createPatientExtrasManager>} SidePanelPatientExtras
 * @typedef {ReturnType<typeof import("./clinical-sources.js").createClinicalSources>} SidePanelClinicalSources
 * @typedef {ReturnType<typeof import("./document-signing-assets.js").createDocumentSigningStore>} SigningStore
 * @typedef {ReturnType<typeof import("./snippet-picker.js").createClinicalSnippetsStore>} SnippetsStore
 */

/**
 * @param {{
 *   dom: Record<string, HTMLElement | null>,
 *   store: SidePanelStore,
 *   clinical: ClinicalDomainApi,
 *   patientExtras: SidePanelPatientExtras,
 *   clinicalSources: SidePanelClinicalSources,
 *   signingStore: SigningStore,
 *   snippetsStore: SnippetsStore,
 *   computeClinicianScope: (session: SanitizedSession | null | undefined) => string,
 *   callEloisaBridge: typeof import("./bridge.js").callEloisaBridge,
 *   showToast: (msg: string) => void,
 *   onSessionLost: (msg?: string) => void,
 *   onAccountApplied: (itemIds: string[]) => void,
 *   onOpenFullHistory: (att: Attention) => void,
 *   onPreconsultNavigate: (att: Attention) => void,
 *   onOpenAccount: () => void,
 *   onOpenClinicalTasks: (att: Attention | null) => void,
 *   onOpenAiAssistant: (att: Attention) => void,
 * }} deps
 */
export function createAccountFeatures({
  dom,
  store,
  clinical,
  patientExtras,
  clinicalSources,
  signingStore,
  snippetsStore,
  computeClinicianScope,
  callEloisaBridge,
  showToast,
  onSessionLost,
  onAccountApplied,
  onOpenFullHistory,
  onPreconsultNavigate,
  onOpenAccount,
  onOpenClinicalTasks,
  onOpenAiAssistant,
}) {
  const { state } = store;

  /** @type {ReturnType<typeof createAccount> | null} */
  let accountRef = null;
  const accountItems = createAccountSyncItems({
    loadStoredValue,
    saveStoredValue,
    loadSyncedValue,
    saveSyncedValue,
    signingStore,
    getScope: () => {
      const scope = computeClinicianScope(state.session);
      return scope && (!accountRef || accountRef.matchesClinicianScope(scope)) ? scope : "";
    },
  });

  const account = createAccount({
    session: createAccountSession({
      callFirebase,
      loadStoredValue,
      saveStoredValue,
      removeStoredValue,
      loadSessionValue,
      saveSessionValue,
      removeSessionValue,
    }),
    keyStore: createAccountKeyStore(),
    getItems: accountItems,
    loadStoredValue,
    saveStoredValue,
    removeStoredValue,
    getClinicianScope: () => computeClinicianScope(state.session),
    onApplied: (itemIds) => {
      if (Array.isArray(itemIds) && itemIds.includes("clinical-snippets")) {
        void snippetsStore.load({ force: true });
      }
      onAccountApplied(itemIds);
    },
    onConflict: () => showToast("Sincronización: se conservó la versión más reciente"),
  });
  accountRef = account;

  const accountModal = createLazyModal(() =>
    createAccountModal({
      modalEl: dom.accountModal,
      account,
      itemLabels: () => accountItems().map((item) => item.label),
      requestHostPermissions,
      showToast,
    })
  );

  const preconsultDrafts = createPreconsultDrafts({
    getVault: () => account.getDraftVault(),
    loadStoredValue,
    saveStoredValue,
    clinical,
  });

  const preconsultGenerator = createPreconsultGenerator({
    clinical,
    callBridge: callEloisaBridge,
    callAiCompletion,
    aiConfig: createAiConfigStore({
      clinical,
      hasAiHostPermission,
      loadStoredValue,
      saveStoredValue,
      removeStoredValue,
      loadSyncedValue,
      saveSyncedValue,
      removeSyncedValue,
      loadSessionValue,
      saveSessionValue,
      removeSessionValue,
    }),
    hasAiHostPermission,
    requestAiHostPermission,
    loadPatientExtras: (att) => patientExtras.load(att),
    clinicalSources,
    getSession: () => state.session,
    onSessionLost,
  });

  const preconsultModal = createLazyModal(() =>
    createPreconsultModal({
      modalEl: dom.preconsultModal,
      clinical,
      drafts: preconsultDrafts,
      generator: preconsultGenerator,
      getNextAppointment: (att) =>
        clinical.pickNextToPrepare(
          [...state.upcomingAttentions, ...state.myAttentions].filter((row) =>
            clinical.isPreconsultCandidate(row)
          ),
          att,
          (row) => Boolean(preconsultDrafts.find(row))
        ),
      onNavigate: (att) => onPreconsultNavigate(att),
      onOpenAccount,
      onOpenAiAssistant: (att) => {
        if (att) onOpenAiAssistant(att);
      },
      showToast,
    })
  );

  const clinicalTasksStore = createClinicalTasksStore({
    getVault: () => account.getTasksVault(),
    loadStoredValue,
    saveStoredValue,
  });

  const clinicalTasksModal = createLazyModal(() =>
    createClinicalTasksModal({
      modalEl: dom.clinicalTasksModal,
      tasksStore: clinicalTasksStore,
      getAccountStatus: () => account.getStatus(),
      getActiveAttention: () => {
        const id = store.getDisplayedAttentionId();
        return id != null ? store.findAttentionById(id) : null;
      },
      onOpenAccount,
      onOpenPatient: (task) => {
        const pool = [...state.myAttentions, ...state.upcomingAttentions, ...state.patientAttentions];
        const matched = pool.find((row) => clinical.matchesClinicalTaskPatient(task, row));
        if (matched) {
          onOpenFullHistory(matched);
          return;
        }
        if (task.idUsuario > 0) {
          onOpenFullHistory(
            /** @type {Attention} */ (
              /** @type {unknown} */ ({
                id: 0,
                idUsuario: task.idUsuario,
                rutRaw: task.rutRaw,
                rutFormatted: task.rutFormatted,
                patientName: task.patientName || task.rutFormatted || `Paciente #${task.idUsuario}`,
                flags: {},
              })
            )
          );
        } else {
          showToast("No hay identificador de ficha en este pendiente");
        }
      },
      showToast,
    })
  );

  const clinicalTasksIndicator = createClinicalTasksIndicator({
    mount: dom.clinicalTasksSlot,
    tasksStore: clinicalTasksStore,
    getAccountPhase: () => account.getStatus().phase,
    onOpen: () => onOpenClinicalTasks(null),
  });

  let syncTicks = 0;
  let draftsOwner = "";
  let draftsCloud = false;

  /** Drafts & clinical tasks follow the account: readable only while unlocked; E2EE in Firebase. */
  function followAccount() {
    const vault = account.getDraftVault();
    const owner = vault ? vault.uid : "";
    const cloud = Boolean(vault && vault.cloudSync !== false);
    clinicalTasksIndicator.render();
    if (owner === draftsOwner) {
      if (owner && cloud && !draftsCloud) {
        draftsCloud = true;
        preconsultDrafts.sync().catch(() => {});
      } else {
        draftsCloud = cloud;
      }
      return;
    }
    draftsOwner = owner;
    draftsCloud = cloud;
    if (!owner) {
      preconsultDrafts.forget();
      clinicalTasksStore.forget();
    } else {
      preconsultDrafts.load().then(() => (cloud ? preconsultDrafts.sync() : null)).catch(() => {});
      clinicalTasksStore.load().then(() => clinicalTasksStore.sync()).catch(() => {});
    }
    preconsultModal.refreshIfOpen();
    clinicalTasksModal.refreshIfOpen();
  }
  account.subscribe(followAccount);

  /** Periodic pass: pushes waiting drafts & clinical tasks and pulls remote updates. */
  async function tick() {
    followAccount();
    syncTicks += 1;
    const periodic = syncTicks % 5 === 0;
    if (
      preconsultDrafts.isLoaded() &&
      (periodic || (await preconsultDrafts.hasPending().catch(() => false)))
    ) {
      await preconsultDrafts.sync().catch(() => {});
    }
    if (
      clinicalTasksStore.isLoaded() &&
      (periodic || (await clinicalTasksStore.hasPending().catch(() => false)))
    ) {
      await clinicalTasksStore.sync().catch(() => {});
    }
  }

  return {
    account,
    accountModal,
    preconsultDrafts,
    preconsultGenerator,
    preconsultModal,
    clinicalTasksStore,
    clinicalTasksModal,
    clinicalTasksIndicator,
    followAccount,
    tick,
  };
}

/**
 * Wires the lazy Unified Settings Center modal to live store, account, bridges, and signing state.
 * @param {{
 *   modalEl: HTMLElement | null,
 *   store: ReturnType<typeof import("./store.js").createStore>,
 *   account: ReturnType<typeof createAccount>,
 *   clinicalTasksStore: ReturnType<typeof import("./clinical-tasks-store.js").createClinicalTasksStore>,
 *   signingStore: ReturnType<typeof import("./document-signing-assets.js").createDocumentSigningStore>,
 *   computeClinicianScope: (session: import("../lib/clinical/types.js").SanitizedSession | null | undefined) => string,
 *   getBridgeHealth: () => ReturnType<typeof import("./external-bridges-registry.js").createExternalBridgesRegistry>["getConnectionHealthSummary"] extends (...args: never[]) => infer R ? R : Promise<unknown>,
 *   onProbeBridges: () => Promise<unknown>,
 *   onOpenAccount: () => void,
 *   onOpenClinicalTasks: () => void,
 *   onOpenAiAssistant: () => void,
 *   onOpenSyslabConfig: () => void,
 *   onOpenExalabConfig: () => void,
 *   onOpenFichaMedicoConfig: () => void,
 *   onOpenUrgenciaConfig: () => void,
 *   onCopyDiagnostics?: () => void,
 *   onExportDrugArsenal: () => Promise<unknown>,
 *   onOpenDocumentSigning: () => void,
 *   showToast: (msg: string) => void,
 * }} deps
 */
export function createSettingsCenterLazyModal({
  modalEl,
  store,
  account,
  clinicalTasksStore,
  signingStore,
  computeClinicianScope,
  getBridgeHealth,
  onProbeBridges,
  onOpenAccount,
  onOpenClinicalTasks,
  onOpenAiAssistant,
  onOpenSyslabConfig,
  onOpenExalabConfig,
  onOpenFichaMedicoConfig,
  onOpenUrgenciaConfig,
  onCopyDiagnostics = () => {},
  onExportDrugArsenal,
  onOpenDocumentSigning,
  showToast,
}) {
  const { state } = store;
  return createLazyModal(() =>
    createSettingsCenterModal({
      modalEl,
      getAppearance: () => ({
        theme: state.theme || "light",
        density: state.density || "compact",
        readerExpanded: Boolean(state.readerExpanded),
        canExpand: !(state.mode === "patientHistory" && state.patientHistoryView === "timeline"),
        privacyMode: Boolean(state.privacyMode),
      }),
      onSetTheme: (theme) => {
        store.setTheme(theme);
        showToast(themeToast(state.theme));
      },
      onSetDensity: (density) => {
        store.setDensity(density);
        showToast(densityToast(state.density));
      },
      onToggleExpand: () => store.toggleReaderExpanded(),
      onTogglePrivacy: () => {
        store.togglePrivacyMode();
        showToast(
          state.privacyMode
            ? "Modo privacidad activado (pasa el cursor para revelar)"
            : "Modo privacidad desactivado"
        );
      },
      getAccountStatus: () => account.getStatus(),
      getTasksSummary: () => clinicalTasksStore.getSummary(),
      onOpenAccount,
      onSyncAccount: async () => {
        await account.syncNow();
        if (clinicalTasksStore.isLoaded()) await clinicalTasksStore.sync().catch(() => {});
      },
      onSetSyncDrafts: (enabled) => account.setSyncDrafts(enabled),
      onOpenClinicalTasks,
      onOpenAiAssistant,
      getBridgeHealth: /** @type {Parameters<typeof createSettingsCenterModal>[0]["getBridgeHealth"]} */ (
        getBridgeHealth
      ),
      onProbeBridges,
      onOpenSyslabConfig,
      onOpenExalabConfig,
      onOpenFichaMedicoConfig,
      onOpenUrgenciaConfig,
      onCopyDiagnostics,
      onExportDrugArsenal,
      getSigningSummary: async () => {
        const scope = computeClinicianScope(state.session);
        const profile = scope ? await signingStore.load(scope).catch(() => null) : null;
        if (!profile) return null;
        const assets = Array.isArray(profile.assets) ? profile.assets : [];
        return {
          signatureCount: assets.filter((a) => a.kind === "signature").length,
          stampCount: assets.filter((a) => a.kind === "stamp").length,
          subtitle: String(profile.professionalSubtitle || ""),
          variant: String(profile.preferredVariant || "hhr"),
          pageSize: String(profile.preferredPageSize || "a4"),
        };
      },
      onOpenDocumentSigning,
      showToast,
    })
  );
}
