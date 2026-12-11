/**
 * Urgencias SaludEnRed (DAU) Modal controller for the Side Panel:
 *  - Device-bound AES-256-GCM encrypted credentials (Domain + User + Password, register once)
 *  - Profile selector & 6-digit MFA OTP when required by Rayen Urgencias
 *  - Lists patient DAU episodes with 1-click official DAU_C.pdf viewer/print, copy text,
 *    and "A Anamnesis" (strictly gated to the clinician's own open encounter)
 */
import { el, createModalShell } from "./dom.js";
import {
  URGENCIA_HOME_URL,
  DEFAULT_URGENCIA_DOMAIN,
  buildDauClipboardText,
} from "../lib/clinical/urgencia.js";
import {
  buildUrgenciaHeader,
  buildUrgenciaAuthCard,
  buildUrgenciaEpisodesBody,
} from "./urgencia-view.js";

/**
 * @import { Attention, SanitizedSession } from "../lib/clinical/types.js"
 * @import { UrgenciaDauEpisode } from "../lib/clinical/urgencia.js"
 * @import { UrgenciaCredMetadata, UrgenciaCredStorageMode, UrgenciaSessionRecord } from "./urgencia-vault.js"
 * @import { UrgenciaProfileChoice } from "./urgencia-view.js"
 * @typedef {ReturnType<typeof import("./urgencia-client.js").createUrgenciaClient>} UrgenciaClientApi
 */

/**
 * @param {{
 *   modalEl: HTMLElement | null,
 *   client: UrgenciaClientApi,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   openPdfBytes: (opts: { bytes: Uint8Array, title: string, fileName: string }) => void,
 *   openExternalUrl: (url: string) => void,
 *   onSendToAnamnesisEditor?: ((att: Attention | null, draftText: string, sourceLabel?: string) => void) | null,
 *   onCopy: (text: string, msg: string) => Promise<void> | void,
 *   onConnected?: (() => void) | null,
 *   showToast: (msg: string) => void,
 * }} deps
 */
export function createUrgenciaModal({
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
  const shell = createModalShell(modalEl);

  let loadSeq = 0;
  /** @type {Attention | null} */
  let currentAtt = null;
  /** @type {SanitizedSession | null} */
  let currentSession = null;

  let hasPermission = false;
  /** @type {UrgenciaSessionRecord | null} */
  let activeSession = null;
  /** @type {UrgenciaCredMetadata} */
  let credMeta = {
    hasSavedCredentials: false,
    storageMode: "local",
    domain: DEFAULT_URGENCIA_DOMAIN,
    userHint: "",
    facilityId: 0,
    facilityName: "",
    professionTypeId: 0,
    roleName: "",
    savedAt: 0,
  };

  let configExpanded = false;
  let authBusy = false;
  let authNotice = "";
  /** @type {"info" | "ok" | "error"} */
  let authNoticeTone = "info";
  let draftDomain = DEFAULT_URGENCIA_DOMAIN;
  let draftUser = "";
  let draftPassword = "";
  /** @type {UrgenciaCredStorageMode} */
  let draftStorageMode = "local";

  /** @type {UrgenciaProfileChoice[]} */
  let pendingChoices = [];
  let selectedChoiceId = "";
  let pendingContextId = "";
  let pendingUsername = "";
  let pendingDomain = DEFAULT_URGENCIA_DOMAIN;
  let mfaRequired = false;
  let mfaCode = "";

  /** @type {UrgenciaDauEpisode[]} */
  let episodes = [];
  let loading = false;
  let errorMsg = "";
  /** @type {Set<string>} */
  const busyKeys = new Set();

  function resetInteractiveAuth() {
    pendingChoices = [];
    selectedChoiceId = "";
    pendingContextId = "";
    pendingUsername = "";
    pendingDomain = DEFAULT_URGENCIA_DOMAIN;
    mfaRequired = false;
    mfaCode = "";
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
    if (activeSession) return credMeta.hasSavedCredentials ? "AES-256" : "Activa";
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
    if (meta.domain) draftDomain = meta.domain;
    draftStorageMode = meta.hasSavedCredentials ? meta.storageMode : draftStorageMode;
  }

  /** @param {Record<string, unknown>} reply */
  function adoptInteractiveReply(reply) {
    if (reply.stage === "select-profile" && Array.isArray(reply.choices)) {
      pendingChoices = /** @type {UrgenciaProfileChoice[]} */ (reply.choices);
      selectedChoiceId = pendingChoices[0] ? pendingChoices[0].id : "";
      pendingContextId = String(reply.contextId || "");
      pendingUsername = String(reply.username || draftUser || "");
      pendingDomain = String(reply.domain || draftDomain || DEFAULT_URGENCIA_DOMAIN);
      mfaRequired = false;
      configExpanded = true;
      authNoticeTone = "info";
      authNotice = "Selecciona establecimiento y perfil clínico para completar el acceso.";
      return true;
    }
    if (reply.stage === "mfa-otp" && typeof reply.contextId === "string" && reply.contextId) {
      mfaRequired = true;
      pendingContextId = reply.contextId;
      pendingUsername = String(reply.username || draftUser || "");
      pendingDomain = String(reply.domain || draftDomain || DEFAULT_URGENCIA_DOMAIN);
      mfaCode = "";
      configExpanded = true;
      authNoticeTone = "info";
      authNotice = "Ingresa el código de verificación de 6 dígitos.";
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
    const seq = ++loadSeq;
    loading = true;
    errorMsg = "";
    render();

    const res = await client.listPatientEpisodes(currentAtt, { forceRefresh }).catch(() => null);
    if (seq !== loadSeq) return;
    loading = false;
    await refreshStatusSnapshot();

    if (res?.ok && Array.isArray(res.episodes)) {
      episodes = res.episodes;
      errorMsg = "";
      configExpanded = false;
      onConnected?.();
      render();
      return;
    }

    episodes = [];
    if (res && "pending" in res && res.pending && adoptInteractiveReply(/** @type {Record<string, unknown>} */ (res.pending))) {
      errorMsg = "";
      render();
      return;
    }

    const code = res && !res.ok ? res.code || "" : "";
    const errText = res && !res.ok ? res.error || "" : "";
    if (code === "URGENCIA_PERMISSION_DENIED" || code === "URGENCIA_AUTH_REQUIRED") {
      configExpanded = true;
      errorMsg = "";
      authNoticeTone = "info";
      authNotice = errText || "Conecta Urgencias para consultar atenciones DAU.";
    } else {
      errorMsg = errText || "No se pudieron consultar atenciones DAU en Urgencias.";
    }
    render();
  }

  async function handleRequestPermission() {
    if (authBusy) return;
    authBusy = true;
    authNotice = "";
    render();
    try {
      const granted = await client.requestPermission();
      await refreshStatusSnapshot();
      if (!granted) {
        authNoticeTone = "error";
        authNotice = "Permiso no otorgado para api.saludenred.cl.";
        return;
      }
      authNoticeTone = "ok";
      authNotice = "Permiso autorizado. Ingresa tu dominio, usuario y contraseña de Urgencias.";
      if (credMeta.hasSavedCredentials) {
        await loadEpisodes({ forceRefresh: true });
      }
    } finally {
      authBusy = false;
      render();
    }
  }

  async function handleSubmitCredentials() {
    if (authBusy) return;
    const cleanDomain = draftDomain.trim() || DEFAULT_URGENCIA_DOMAIN;
    const cleanUser = draftUser.trim();
    const cleanPass = draftPassword;

    if (!cleanUser || !cleanPass) {
      if (credMeta.hasSavedCredentials && !cleanUser && !cleanPass) {
        authBusy = true;
        authNoticeTone = "info";
        authNotice = "Reconectando con credenciales cifradas…";
        render();
        try {
          const auth = await client.ensureSession({ forceRefresh: true, allowCredentialAutoLogin: true });
          await refreshStatusSnapshot();
          if (auth.ok) {
            configExpanded = false;
            authNotice = "";
            showToast("Sesión de Urgencias renovada automáticamente");
            await loadEpisodes({ forceRefresh: true });
          } else if ("pending" in auth && auth.pending && adoptInteractiveReply(/** @type {Record<string, unknown>} */ (auth.pending))) {
            // Interactive step ready
          } else {
            authNoticeTone = "error";
            authNotice = auth.error || "No se pudo iniciar sesión con las credenciales guardadas.";
          }
        } finally {
          authBusy = false;
          render();
        }
        return;
      }
      authNoticeTone = "error";
      authNotice = "Ingresa tu usuario y contraseña de Urgencias SaludEnRed.";
      render();
      return;
    }

    authBusy = true;
    authNoticeTone = "info";
    authNotice = "Autenticando en Urgencias SaludEnRed…";
    render();
    try {
      const res = await client.connectWithCredentials({
        domain: cleanDomain,
        username: cleanUser,
        password: cleanPass,
        storageMode: draftStorageMode,
      });
      if (!res.ok) {
        authNoticeTone = "error";
        const errMsg = "error" in res ? res.error : "";
        authNotice = String(errMsg || "No se pudo iniciar sesión en Urgencias.");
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
            ? "Urgencias conectado y cifrado (AES-256)"
            : "Urgencias conectado solo en esta sesión"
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

  async function handleSubmitProfile() {
    if (authBusy) return;
    const choice = pendingChoices.find((c) => c.id === selectedChoiceId) || pendingChoices[0];
    if (!choice || !pendingContextId) return;
    authBusy = true;
    authNoticeTone = "info";
    authNotice = "Obteniendo acceso de Urgencias…";
    render();
    try {
      const res = await client.completeProfileSelection({
        domain: pendingDomain,
        username: pendingUsername || draftUser.trim(),
        password: draftPassword,
        storageMode: draftStorageMode,
        contextId: pendingContextId,
        choice,
      });
      if (!res.ok) {
        authNoticeTone = "error";
        authNotice = res.error || "No se pudo acceder al perfil seleccionado.";
        return;
      }
      if (res.stage === "authenticated" && res.session) {
        activeSession = res.session;
        draftPassword = "";
        resetInteractiveAuth();
        await refreshStatusSnapshot();
        configExpanded = false;
        authNotice = "";
        showToast("Urgencias conectado");
        await loadEpisodes({ forceRefresh: true });
      }
    } finally {
      authBusy = false;
      render();
    }
  }

  async function handleSubmitMfa() {
    if (authBusy || !pendingContextId) return;
    const cleanCode = mfaCode.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(cleanCode)) {
      authNoticeTone = "error";
      authNotice = "Ingresa los 6 dígitos de tu aplicación autenticadora.";
      render();
      return;
    }
    authBusy = true;
    authNoticeTone = "info";
    authNotice = "Validando código de verificación…";
    render();
    try {
      const res = await client.completeOtpValidation({
        domain: pendingDomain,
        username: pendingUsername || draftUser.trim(),
        password: draftPassword,
        storageMode: draftStorageMode,
        otp: cleanCode,
        contextId: pendingContextId,
      });
      if (!res.ok) {
        authNoticeTone = "error";
        authNotice = res.error || "Código de verificación incorrecto o vencido.";
        return;
      }
      if (res.stage === "authenticated" && res.session) {
        activeSession = res.session;
        draftPassword = "";
        resetInteractiveAuth();
        await refreshStatusSnapshot();
        configExpanded = false;
        authNotice = "";
        showToast("Urgencias verificado y conectado");
        await loadEpisodes({ forceRefresh: true });
        return;
      }
      adoptInteractiveReply(/** @type {Record<string, unknown>} */ (res));
    } finally {
      authBusy = false;
      render();
    }
  }

  async function handleClearCredentials() {
    if (authBusy) return;
    authBusy = true;
    render();
    try {
      await client.vault.clearAllCredentials();
      client.clearCache(false);
      draftUser = "";
      draftPassword = "";
      draftDomain = DEFAULT_URGENCIA_DOMAIN;
      resetInteractiveAuth();
      episodes = [];
      await refreshStatusSnapshot();
      configExpanded = true;
      authNoticeTone = "ok";
      authNotice = "Credenciales y clave local AES-256 eliminadas de este navegador.";
      showToast("Credenciales de Urgencias borradas");
    } finally {
      authBusy = false;
      render();
    }
  }

  /** @param {UrgenciaDauEpisode} ep */
  async function handleOpenPdf(ep) {
    const key = `${ep.attentionId}:pdf`;
    if (busyKeys.has(key)) return;
    busyKeys.add(key);
    render();
    try {
      const res = await client.downloadDauPdf(ep, {
        patientName: currentAtt?.patientName || ep.patientName || "",
      });
      if (!res.ok) {
        showToast(res.error);
        if (res.code === "URGENCIA_AUTH_REQUIRED" || res.code === "URGENCIA_PERMISSION_DENIED") {
          configExpanded = true;
          authNoticeTone = "error";
          authNotice = res.error;
        }
        return;
      }
      openPdfBytes({ bytes: res.bytes, title: res.title, fileName: res.fileName });
    } finally {
      busyKeys.delete(key);
      render();
    }
  }

  /** @param {UrgenciaDauEpisode} ep @param {"copy" | "anamnesis"} mode */
  async function handleTextExtract(ep, mode) {
    const key = `${ep.attentionId}:${mode}`;
    if (busyKeys.has(key)) return;
    busyKeys.add(key);
    render();
    try {
      const res = await client.extractDauText(ep, {
        patientName: currentAtt?.patientName || ep.patientName || "",
      });
      if (!res.ok) {
        showToast(res.error);
        return;
      }
      const formatted = buildDauClipboardText(ep, res.text);
      if (mode === "anamnesis" && onSendToAnamnesisEditor && currentAtt) {
        onSendToAnamnesisEditor(currentAtt, formatted, "DAU Urgencias");
      } else {
        await onCopy(formatted, "Texto del DAU copiado");
      }
    } finally {
      busyKeys.delete(key);
      render();
    }
  }

  function render() {
    if (!modalEl || !shell.isOpen()) return;
    const prevBody = modalEl.querySelector(".fm-modal-body");
    const prevScroll = prevBody && typeof prevBody.scrollTop === "number" ? prevBody.scrollTop : 0;

    const header = buildUrgenciaHeader({
      patientName: currentAtt?.patientName || "",
      rutDisplay:
        currentAtt?.rutFormatted || (currentAtt?.rutRaw ? clinical.formatRut(currentAtt.rutRaw) : ""),
      loading,
      configExpanded,
      statusBadge: computeStatusBadge(),
      onClose: close,
      onRefresh: () => void loadEpisodes({ forceRefresh: true }),
      onToggleConfig: () => {
        configExpanded = !configExpanded;
        authNotice = "";
        render();
      },
      onOpenPortal: () => openExternalUrl(URGENCIA_HOME_URL),
    });

    const showAuthCard =
      configExpanded || !hasPermission || mfaRequired || pendingChoices.length > 0;

    const body = el("div", { className: "fm-modal-body" }, [
      showAuthCard &&
        buildUrgenciaAuthCard({
          hasPermission,
          activeSession,
          credMeta,
          draftDomain,
          draftUser,
          draftPassword,
          draftStorageMode,
          authBusy,
          authNotice,
          authNoticeTone,
          pendingChoices,
          selectedChoiceId,
          mfaRequired,
          mfaCode,
          onRequestPermission: () => void handleRequestPermission(),
          onDomainInput: (v) => {
            draftDomain = v;
          },
          onUserInput: (v) => {
            draftUser = v;
          },
          onPasswordInput: (v) => {
            draftPassword = v;
          },
          onStorageModeChange: (mode) => {
            draftStorageMode = mode;
            render();
          },
          onSubmitCredentials: () => void handleSubmitCredentials(),
          onClearCredentials: () => void handleClearCredentials(),
          onChoiceChange: (id) => {
            selectedChoiceId = id;
            render();
          },
          onSubmitProfile: () => void handleSubmitProfile(),
          onMfaCodeInput: (code) => {
            mfaCode = code;
          },
          onSubmitMfa: () => void handleSubmitMfa(),
          onCancelInteractive: () => {
            resetInteractiveAuth();
            authNotice = "";
            render();
          },
        }),
      hasPermission &&
        !mfaRequired &&
        pendingChoices.length === 0 &&
        buildUrgenciaEpisodesBody({
          episodes,
          loading,
          errorMsg,
          busyKeys,
          canSendToAnamnesis: canSendToAnamnesis(),
          hasContext: Boolean(currentAtt && (currentAtt.rutRaw || currentAtt.rutFormatted)),
          onOpenPdf: (ep) => void handleOpenPdf(ep),
          onCopyText: (ep) => void handleTextExtract(ep, "copy"),
          onSendToAnamnesis: (ep) => void handleTextExtract(ep, "anamnesis"),
          onOpenPortal: (url) => openExternalUrl(url),
        }),
    ]);

    modalEl.replaceChildren(header, body);
    if (prevScroll > 0 && typeof body.scrollTop === "number") body.scrollTop = prevScroll;
  }

  /**
   * @param {Attention | null | undefined} att
   * @param {SanitizedSession | null} [session]
   * @param {{ openConfig?: boolean }} [opts]
   */
  async function open(att, session = null, { openConfig = false } = {}) {
    if (!modalEl) return;
    currentAtt = att || null;
    currentSession = session || currentSession;
    configExpanded = Boolean(openConfig);
    authNotice = "";
    errorMsg = "";
    resetInteractiveAuth();
    shell.show();
    await refreshStatusSnapshot();
    if (!hasPermission || (!activeSession && !credMeta.hasSavedCredentials)) {
      configExpanded = true;
    }
    render();
    if (currentAtt && hasPermission && (activeSession || credMeta.hasSavedCredentials)) {
      await loadEpisodes({ forceRefresh: false });
    }
  }

  function close() {
    if (!shell.isOpen()) return;
    loadSeq += 1;
    draftPassword = "";
    resetInteractiveAuth();
    shell.hide();
  }

  return {
    open,
    close,
    isOpen: () => shell.isOpen(),
    clearCache: () => {
      loadSeq += 1;
      episodes = [];
      busyKeys.clear();
      client.clearCache(false);
    },
  };
}
