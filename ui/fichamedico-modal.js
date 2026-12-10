/**
 * Ficha Médico Hospitalization Reports Modal Controller (`fichamedico.rayensalud.cl`).
 * Mirrors `ui/mmrad-modal.js` & `ui/exalab-modal.js`: lazy-instantiated, zero `innerHTML`,
 * encrypted AES-256-GCM credentials with automatic login, live Chrome session fallback,
 * MFA OTP support, and 1-click printable PDFs straight into the Side Panel PDF viewer.
 */
import { el, createFocusRestorer } from "./dom.js";
import {
  FICHAMEDICO_HOME_URL,
  buildHospitalizationClipboardText,
} from "../lib/clinical/fichamedico.js";
import {
  buildFichaMedicoHeader,
  buildFichaMedicoAuthCard,
  buildFichaMedicoEpisodesBody,
} from "./fichamedico-view.js";

/**
 * @import { Attention, SanitizedSession } from "../lib/clinical/types.js"
 * @import { HospitalizationEpisode, HospitalizationReportType } from "../lib/clinical/fichamedico.js"
 * @import { FichaMedicoCredMetadata, FichaMedicoCredStorageMode, FichaMedicoSessionRecord } from "./fichamedico-vault.js"
 * @import { FacilityChoice } from "./fichamedico-view.js"
 */

/**
 * @param {{
 *   modalEl: HTMLElement | null,
 *   client: ReturnType<typeof import("./fichamedico-client.js").createFichaMedicoClient>,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   openPdfBytes: (opts: { bytes: Uint8Array, title: string, fileName: string }) => void,
 *   openExternalUrl: (url: string) => void,
 *   onSendToAnamnesisEditor?: ((att: Attention, draftText: string, sourceLabel?: string) => void) | null,
 *   onCopy: (text: string, msg: string) => Promise<void> | void,
 *   onConnected?: (() => void) | null,
 *   showToast: (msg: string) => void,
 * }} deps
 */
export function createFichaMedicoModal({
  modalEl,
  client,
  clinical,
  openPdfBytes,
  openExternalUrl,
  onSendToAnamnesisEditor = null,
  onCopy,
  onConnected = null,
  showToast,
}) {
  const focusRestorer = createFocusRestorer();
  let openFlag = false;
  let seq = 0;

  /** @type {Attention | null} */
  let currentAtt = null;
  /** @type {SanitizedSession | null} */
  let currentSession = null;

  let hasPermission = false;
  /** @type {FichaMedicoSessionRecord | null} */
  let activeSession = null;
  /** @type {FichaMedicoCredMetadata} */
  let credMeta = {
    hasSavedCredentials: false,
    storageMode: "local",
    userHint: "",
    facilityId: 0,
    facilityName: "",
    roleId: 0,
    roleName: "",
    savedAt: 0,
  };

  let configExpanded = false;
  let draftUser = "";
  let draftPassword = "";
  /** @type {FichaMedicoCredStorageMode} */
  let draftStorageMode = "local";
  let authBusy = false;
  let authNotice = "";
  /** @type {"info" | "ok" | "error"} */
  let authNoticeTone = "info";

  // Interactive facility/role selection & MFA state
  /** @type {FacilityChoice[]} */
  let pendingFacilities = [];
  let selectedFacilityId = 0;
  let selectedRoleId = 0;
  let pendingUserId = 0;
  let pendingFirstToken = "";
  let pendingFullName = "";
  let mfaRequired = false;
  let mfaToken = "";
  /** @type {Record<string, unknown> | null} */
  let pendingMfaFacility = null;
  let mfaCode = "";

  // Episodes state
  let loading = false;
  let errorMsg = "";
  /** @type {HospitalizationEpisode[]} */
  let episodes = [];
  /** @type {Set<string>} */
  const busyKeys = new Set();

  function isOpen() {
    return openFlag;
  }

  function resetInteractiveAuth() {
    pendingFacilities = [];
    selectedFacilityId = 0;
    selectedRoleId = 0;
    pendingUserId = 0;
    pendingFirstToken = "";
    pendingFullName = "";
    mfaRequired = false;
    mfaToken = "";
    pendingMfaFacility = null;
    mfaCode = "";
  }

  function clearCache() {
    seq += 1;
    episodes = [];
    busyKeys.clear();
    errorMsg = "";
    activeSession = null;
    resetInteractiveAuth();
    client.clearCache(true);
  }

  function close() {
    if (!openFlag) return;
    seq += 1;
    openFlag = false;
    loading = false;
    authBusy = false;
    draftPassword = "";
    mfaCode = "";
    if (modalEl) {
      modalEl.classList.add("hidden");
      modalEl.replaceChildren();
    }
    focusRestorer.restore();
  }

  function canSendToAnamnesis() {
    return Boolean(
      typeof onSendToAnamnesisEditor === "function" &&
        currentAtt &&
        typeof clinical?.canEditAttentionAnamnesis === "function" &&
        clinical.canEditAttentionAnamnesis(currentAtt, currentSession)
    );
  }

  function computeStatusBadge() {
    if (!hasPermission) return "Sin permiso";
    if (activeSession) return activeSession.source === "browser" ? "Chrome" : "Activa";
    if (credMeta.hasSavedCredentials) return "AES-256";
    return "Sin conectar";
  }

  async function refreshStatusSnapshot() {
    const [perm, sess, meta] = await Promise.all([
      client.hasPermission().catch(() => false),
      client.vault.loadActiveSession().catch(() => null),
      client.vault.getMetadata().catch(() => credMeta),
    ]);
    hasPermission = Boolean(perm);
    activeSession = sess;
    credMeta = meta;
    draftStorageMode = meta.hasSavedCredentials ? meta.storageMode : draftStorageMode;
  }

  /** @param {Record<string, unknown>} reply */
  function adoptInteractiveReply(reply) {
    if (reply.stage === "select-facility" && Array.isArray(reply.facilities)) {
      pendingFacilities = /** @type {FacilityChoice[]} */ (reply.facilities);
      const first = pendingFacilities[0];
      selectedFacilityId = first ? first.facilityId : 0;
      selectedRoleId = first && first.roles[0] ? first.roles[0].roleId : 0;
      pendingUserId = Number(reply.userId || 0);
      pendingFirstToken = String(reply.firstToken || "");
      pendingFullName = String(reply.fullName || "");
      configExpanded = true;
      authNoticeTone = "info";
      authNotice = "Selecciona establecimiento y rol para completar el acceso.";
      return true;
    }
    if (reply.stage === "mfa-otp" && typeof reply.mfaToken === "string" && reply.pendingFacility) {
      mfaRequired = true;
      mfaToken = reply.mfaToken;
      pendingMfaFacility = /** @type {Record<string, unknown>} */ (reply.pendingFacility);
      mfaCode = "";
      configExpanded = true;
      authNoticeTone = "info";
      authNotice = "Ingresa tu código de verificación de 6 dígitos.";
      return true;
    }
    return false;
  }

  async function loadEpisodes({ forceRefresh = false } = {}) {
    if (!currentAtt) {
      episodes = [];
      errorMsg = "";
      loading = false;
      render();
      return;
    }
    const reqId = ++seq;
    loading = true;
    errorMsg = "";
    render();

    const res = await client.listPatientEpisodes(currentAtt, { forceRefresh });
    if (reqId !== seq || !openFlag) return;
    loading = false;

    if (res.ok) {
      activeSession = res.session;
      episodes = res.episodes;
      errorMsg = "";
      if (!authBusy && !mfaRequired && !pendingFacilities.length) {
        await refreshStatusSnapshot();
      }
      onConnected?.();
      render();
      return;
    }

    await refreshStatusSnapshot();
    if (res.code === "FICHAMEDICO_INTERACTIVE_REQUIRED" && res.pending) {
      adoptInteractiveReply(res.pending);
    } else if (
      res.code === "FICHAMEDICO_PERMISSION_DENIED" ||
      res.code === "FICHAMEDICO_AUTH_REQUIRED"
    ) {
      configExpanded = true;
      authNoticeTone = "info";
      authNotice = res.error;
    } else {
      errorMsg = res.error;
    }
    render();
  }

  async function handleRequestPermission() {
    authBusy = true;
    authNotice = "";
    render();
    try {
      const granted = await client.requestPermission();
      hasPermission = Boolean(granted);
      if (!granted) {
        authNoticeTone = "error";
        authNotice = "Permiso no otorgado. Sin acceso a fichamedico.rayensalud.cl no es posible descargar informes.";
      } else {
        authNoticeTone = "ok";
        authNotice = "Permiso otorgado. Verificando sesión…";
        await loadEpisodes({ forceRefresh: true });
      }
    } finally {
      authBusy = false;
      render();
    }
  }

  async function handleProbeBrowser() {
    authBusy = true;
    authNoticeTone = "info";
    authNotice = "Comprobando sesión abierta en fichamedico.rayensalud.cl…";
    render();
    try {
      const res = await client.ensureSession({ forceRefresh: true, allowCredentialAutoLogin: false });
      if (res.ok) {
        activeSession = res.session;
        configExpanded = false;
        authNotice = "";
        showToast("Sesión de Ficha Médico detectada en Chrome");
        await loadEpisodes({ forceRefresh: true });
        return;
      }
      authNoticeTone = "error";
      authNotice =
        "No se detectó sesión abierta en Chrome. Inicia sesión abajo o abre fichamedico.rayensalud.cl.";
    } finally {
      authBusy = false;
      render();
    }
  }

  async function handleSubmitCredentials() {
    const cleanUser = draftUser.trim();
    const cleanPass = draftPassword;
    if (!cleanUser || !cleanPass) {
      if (credMeta.hasSavedCredentials && !cleanUser && !cleanPass) {
        authBusy = true;
        authNoticeTone = "info";
        authNotice = "Probando inicio automático con credenciales cifradas…";
        render();
        try {
          const auto = await client.ensureSession({ forceRefresh: true, allowCredentialAutoLogin: true });
          if (auto.ok) {
            activeSession = auto.session;
            configExpanded = false;
            authNotice = "";
            showToast("Sesión de Ficha Médico conectada automáticamente");
            await loadEpisodes({ forceRefresh: true });
            return;
          }
          if (auto.code === "FICHAMEDICO_INTERACTIVE_REQUIRED" && auto.pending) {
            adoptInteractiveReply(auto.pending);
          } else {
            authNoticeTone = "error";
            authNotice = auto.error;
          }
        } finally {
          authBusy = false;
          render();
        }
        return;
      }
      authNoticeTone = "error";
      authNotice = "Ingresa tu usuario y contraseña de Ficha Médico.";
      render();
      return;
    }

    authBusy = true;
    authNoticeTone = "info";
    authNotice = "Autenticando en Ficha Médico…";
    render();
    try {
      const res = await client.connectWithCredentials({
        user: cleanUser,
        password: cleanPass,
        storageMode: draftStorageMode,
      });
      if (!res.ok) {
        authNoticeTone = "error";
        const errMsg = "error" in res ? res.error : "";
        authNotice = String(errMsg || "No se pudo iniciar sesión en Ficha Médico.");
        return;
      }
      if (res.stage === "authenticated" && res.session) {
        activeSession = res.session;
        draftPassword = "";
        resetInteractiveAuth();
        await refreshStatusSnapshot();
        configExpanded = false;
        authNotice = "";
        showToast(
          draftStorageMode === "local"
            ? "Ficha Médico conectado y cifrado (AES-256)"
            : "Ficha Médico conectado solo en esta sesión"
        );
        await loadEpisodes({ forceRefresh: true });
        return;
      }
      adoptInteractiveReply(/** @type {Record<string, unknown>} */ (res));
    } finally {
      authBusy = false;
      render();
    }
  }

  async function handleSubmitFacility() {
    const fac = pendingFacilities.find((f) => f.facilityId === selectedFacilityId) || pendingFacilities[0];
    const role = fac?.roles.find((r) => r.roleId === selectedRoleId) || fac?.roles[0];
    if (!fac || !role) return;
    authBusy = true;
    authNoticeTone = "info";
    authNotice = "Completando acceso al establecimiento…";
    render();
    try {
      const res = await client.completeFacilitySelection({
        user: draftUser.trim(),
        password: draftPassword,
        storageMode: draftStorageMode,
        domain: fac.domain,
        facilityId: fac.facilityId,
        facilityName: fac.facilityName,
        roleId: role.roleId,
        roleName: role.roleName,
        userId: pendingUserId,
        firstToken: pendingFirstToken,
        fullName: pendingFullName,
      });
      if (!res.ok) {
        authNoticeTone = "error";
        authNotice = String(res.error || "No se pudo seleccionar el establecimiento.");
        return;
      }
      if (res.stage === "authenticated" && res.session) {
        activeSession = res.session;
        draftPassword = "";
        resetInteractiveAuth();
        await refreshStatusSnapshot();
        configExpanded = false;
        authNotice = "";
        showToast("Ficha Médico conectado y guardado cifrado");
        await loadEpisodes({ forceRefresh: true });
        return;
      }
      adoptInteractiveReply(/** @type {Record<string, unknown>} */ (res));
    } finally {
      authBusy = false;
      render();
    }
  }

  async function handleSubmitMfa() {
    if (!pendingMfaFacility || !mfaToken) return;
    authBusy = true;
    authNoticeTone = "info";
    authNotice = "Validando código de verificación…";
    render();
    try {
      const res = await client.submitMfaOtp({
        code: mfaCode.trim(),
        mfaToken,
        pendingFacility: pendingMfaFacility,
        user: draftUser.trim(),
        password: draftPassword,
        storageMode: draftStorageMode,
      });
      if (!res.ok) {
        authNoticeTone = "error";
        authNotice = String(res.error || "Código de verificación incorrecto.");
        return;
      }
      if (res.stage === "authenticated" && res.session) {
        activeSession = res.session;
        draftPassword = "";
        resetInteractiveAuth();
        await refreshStatusSnapshot();
        configExpanded = false;
        authNotice = "";
        showToast("Ficha Médico verificado y conectado");
        await loadEpisodes({ forceRefresh: true });
      }
    } finally {
      authBusy = false;
      render();
    }
  }

  async function handleClearCredentials() {
    authBusy = true;
    render();
    try {
      await client.vault.clearAllCredentials();
      client.clearCache(true);
      draftUser = "";
      draftPassword = "";
      episodes = [];
      activeSession = null;
      resetInteractiveAuth();
      await refreshStatusSnapshot();
      authNoticeTone = "info";
      authNotice = "Credenciales y clave de cifrado eliminadas de este navegador.";
      showToast("Credenciales de Ficha Médico eliminadas");
    } finally {
      authBusy = false;
      render();
    }
  }

  /** @param {HospitalizationEpisode} ep @param {HospitalizationReportType} reportType */
  async function handleOpenPdf(ep, reportType) {
    const key = `${ep.encId}:${reportType}`;
    if (busyKeys.has(key)) return;
    busyKeys.add(key);
    render();
    try {
      const res = await client.downloadReportPdf(ep, reportType, {
        patientName: currentAtt?.patientName || ep.patientName || "",
      });
      if (!res.ok) {
        showToast(res.error);
        if (res.code === "FICHAMEDICO_AUTH_REQUIRED") {
          configExpanded = true;
          authNoticeTone = "error";
          authNotice = res.error;
        }
        return;
      }
      openPdfBytes({ bytes: res.bytes, title: res.title, fileName: res.fileName });
    } finally {
      busyKeys.delete(key);
      if (openFlag) render();
    }
  }

  /** @param {HospitalizationEpisode} ep @param {"copy" | "anamnesis"} mode */
  async function handleEpicrisisTextAction(ep, mode) {
    const key = `${ep.encId}:${mode}`;
    if (busyKeys.has(key)) return;
    busyKeys.add(key);
    render();
    try {
      const res = await client.extractReportText(ep, "epicrisis", {
        patientName: currentAtt?.patientName || ep.patientName || "",
      });
      if (!res.ok) {
        showToast(res.error);
        return;
      }
      const text = buildHospitalizationClipboardText(ep, res.text, "epicrisis");
      if (mode === "anamnesis" && currentAtt && typeof onSendToAnamnesisEditor === "function") {
        onSendToAnamnesisEditor(currentAtt, text, "Epicrisis Ficha Médico");
      } else {
        await onCopy(text, "Texto de epicrisis copiado");
      }
    } finally {
      busyKeys.delete(key);
      if (openFlag) render();
    }
  }

  function render() {
    if (!modalEl || !openFlag) return;
    const rutDisplay =
      currentAtt?.rutFormatted ||
      (currentAtt?.rutRaw ? clinical.formatRut(currentAtt.rutRaw) : "");
    const patientName =
      (currentAtt?.patientName && clinical.formatOrderPatientName?.(currentAtt.patientName)) ||
      currentAtt?.patientName ||
      "";

    const showAuthPanel = configExpanded || !hasPermission || mfaRequired || pendingFacilities.length > 0;

    modalEl.replaceChildren(
      buildFichaMedicoHeader({
        patientName,
        rutDisplay,
        loading,
        configExpanded: showAuthPanel,
        statusBadge: computeStatusBadge(),
        onClose: close,
        onRefresh: () => void loadEpisodes({ forceRefresh: true }),
        onToggleConfig: () => {
          configExpanded = !configExpanded;
          render();
        },
        onOpenPortal: () => openExternalUrl(FICHAMEDICO_HOME_URL),
      }),
      el("div", { className: "fm-modal-body" }, [
        showAuthPanel &&
          buildFichaMedicoAuthCard({
            hasPermission,
            activeSession,
            credMeta,
            draftUser,
            draftPassword,
            draftStorageMode,
            authBusy,
            authNotice,
            authNoticeTone,
            pendingFacilities,
            selectedFacilityId,
            selectedRoleId,
            mfaRequired,
            mfaCode,
            onRequestPermission: () => void handleRequestPermission(),
            onProbeBrowser: () => void handleProbeBrowser(),
            onUserInput: (v) => { draftUser = v; },
            onPasswordInput: (v) => { draftPassword = v; },
            onStorageModeChange: (m) => { draftStorageMode = m; render(); },
            onSubmitCredentials: () => void handleSubmitCredentials(),
            onClearCredentials: () => void handleClearCredentials(),
            onFacilityChange: (facId) => {
              selectedFacilityId = facId;
              const fac = pendingFacilities.find((f) => f.facilityId === facId);
              selectedRoleId = fac?.roles[0]?.roleId || 0;
              render();
            },
            onRoleChange: (roleId) => { selectedRoleId = roleId; },
            onSubmitFacility: () => void handleSubmitFacility(),
            onMfaCodeInput: (c) => {
              mfaCode = c.replace(/\D+/g, "").slice(0, 6);
              render();
            },
            onSubmitMfa: () => void handleSubmitMfa(),
            onCancelInteractive: () => {
              resetInteractiveAuth();
              authNotice = "";
              render();
            },
          }),
        buildFichaMedicoEpisodesBody({
          episodes,
          loading,
          errorMsg,
          busyKeys,
          canSendToAnamnesis: canSendToAnamnesis(),
          hasContext: Boolean(currentAtt),
          onOpenPdf: (ep, type) => void handleOpenPdf(ep, type),
          onCopyText: (ep) => void handleEpicrisisTextAction(ep, "copy"),
          onSendToAnamnesis: (ep) => void handleEpicrisisTextAction(ep, "anamnesis"),
          onOpenExternal: (url) => openExternalUrl(url),
        }),
      ])
    );
  }

  /**
   * Opens the Hospitalization Reports modal for a patient (or config-only when `openConfig: true`).
   * @param {Attention | null | undefined} [att]
   * @param {SanitizedSession | null} [session]
   * @param {{ openConfig?: boolean }} [opts]
   */
  async function open(att = null, session = null, { openConfig = false } = {}) {
    if (!modalEl) return;
    if (!openFlag) focusRestorer.capture();
    currentAtt = att || null;
    currentSession = session || currentSession;
    configExpanded = Boolean(openConfig);
    authNotice = "";
    errorMsg = "";
    openFlag = true;
    modalEl.classList.remove("hidden");
    await refreshStatusSnapshot();
    if (!hasPermission || (!activeSession && !credMeta.hasSavedCredentials)) {
      configExpanded = true;
    }
    render();
    if (currentAtt && hasPermission && !openConfig) {
      await loadEpisodes({ forceRefresh: false });
    }
  }

  return { open, close, isOpen, clearCache };
}
