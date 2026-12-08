// @ts-check
/**
 * "Cuenta y sincronización" dialog: paste the Firebase web config, sign in with
 * email + password or Google, unlock with the encryption passphrase and see the sync status.
 *
 * Strictly XSS-safe (`el`, `textContent`); zero direct extension API calls. The
 * password and the passphrase are read from the inputs once and never kept here.
 */
import { el, createFocusRestorer } from "./dom.js";
import { FIREBASE_ORIGIN_PATTERNS } from "../lib/clinical/firebase.js";
import { ACCOUNT_MIN_PASSPHRASE_LENGTH } from "./account-crypto.js";

const SETUP_GUIDE = "docs/FIREBASE_SETUP.md";

/** @param {number} ts */
function formatClock(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  /** @param {number} n */
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}-${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * One-line sync state for the dialog and for tests.
 * @param {import("./account.js").AccountStatus} status
 * @returns {{ tone: "ok" | "warn" | "idle", text: string }}
 */
export function describeAccountSync(status) {
  if (status.syncing) return { tone: "idle", text: "Sincronizando…" };
  const last = status.lastSync;
  if (!last) return { tone: "idle", text: "Aún no se ha sincronizado en esta sesión." };
  if (!last.ok) {
    return {
      tone: "warn",
      text: `Sin sincronizar (${formatClock(last.at)}): ${String(last.error || "error").replace(/\.+$/, "")}. Sigues trabajando con la copia local.`,
    };
  }
  const moved = (last.pulled?.length || 0) + (last.pushed?.length || 0);
  return {
    tone: "ok",
    text: `Al día · ${formatClock(last.at)}${moved ? ` · ${moved} elemento${moved === 1 ? "" : "s"} actualizado${moved === 1 ? "" : "s"}` : ""}`,
  };
}

/**
 * @param {{
 *   modalEl: HTMLElement | null,
 *   account: ReturnType<typeof import("./account.js").createAccount>,
 *   itemLabels: () => string[],
 *   requestHostPermissions: (origins: string[]) => Promise<boolean>,
 *   showToast?: (msg: string) => void,
 * }} deps
 */
export function createAccountModal({ modalEl, account, itemLabels, requestHostPermissions, showToast = () => {} }) {
  const focusRestorer = createFocusRestorer();
  let openFlag = false;
  let busy = false;
  /** Shown while an action waits on the clinician elsewhere (the Google tab). */
  let busyNote = "";
  let message = "";
  let editingConfig = false;
  /** @type {(() => void) | null} */
  let unsubscribe = null;

  const isOpen = () => openFlag && Boolean(modalEl && !modalEl.classList.contains("hidden"));

  function close() {
    const wasOpen = openFlag;
    openFlag = false;
    busy = false;
    busyNote = "";
    message = "";
    editingConfig = false;
    if (unsubscribe) unsubscribe();
    unsubscribe = null;
    if (modalEl) {
      modalEl.classList.add("hidden");
      // Removing the nodes also discards anything typed in the secret inputs.
      modalEl.replaceChildren();
    }
    if (wasOpen) focusRestorer.restore();
  }

  /** @param {string} name @returns {string} */
  const fieldValue = (name) => {
    const input = /** @type {HTMLInputElement | HTMLTextAreaElement | null} */ (
      modalEl?.querySelector(`[data-account-field="${name}"]`)
    );
    return input ? String(input.value || "") : "";
  };
  /** @param {string} name @returns {boolean} */
  const fieldChecked = (name) => {
    const input = /** @type {HTMLInputElement | null} */ (
      modalEl?.querySelector(`[data-account-field="${name}"]`)
    );
    return Boolean(input && input.checked);
  };

  /**
   * Runs one account action with the buttons disabled and its error shown inline.
   * @param {() => Promise<{ ok?: boolean, error?: string } | null | undefined>} action
   * @param {string} [note]
   */
  async function run(action, note = "") {
    if (busy) return;
    busy = true;
    busyNote = note;
    message = "";
    render();
    /** @type {{ ok?: boolean, error?: string } | null | undefined} */
    let res = null;
    try {
      res = await action();
    } catch {
      res = { ok: false, error: "Ocurrió un error inesperado." };
    }
    if (!openFlag) return;
    busy = false;
    busyNote = "";
    message = res && !res.ok ? res.error || "No se pudo completar." : "";
    render();
  }

  const grantAccess = async () =>
    (await requestHostPermissions([...FIREBASE_ORIGIN_PATTERNS]))
      ? { ok: true, error: "" }
      : { ok: false, error: "Sin el permiso de acceso a Firebase no se puede sincronizar." };

  function saveConfig() {
    const raw = fieldValue("config");
    return run(async () => {
      const granted = await grantAccess();
      if (!granted.ok) return granted;
      const res = await account.saveConfig(raw);
      if (res.ok) editingConfig = false;
      return res;
    });
  }

  function signIn() {
    const email = fieldValue("email");
    const password = fieldValue("password");
    const remember = fieldChecked("remember");
    return run(async () => {
      const granted = await grantAccess();
      if (!granted.ok) return granted;
      return await account.signIn(email, password, { remember });
    });
  }

  function signInWithGoogle() {
    const remember = fieldChecked("remember");
    return run(async () => {
      const granted = await grantAccess();
      if (!granted.ok) return granted;
      return await account.signInWithGoogle({ remember });
    }, "Completa el acceso en la pestaña de Google que se abrió. Si la cierras, se cancela.");
  }

  /** @param {boolean} isNewVault */
  function unlock(isNewVault) {
    const passphrase = fieldValue("passphrase");
    const confirm = fieldValue("passphraseConfirm");
    return run(async () => {
      if (isNewVault && passphrase !== confirm) return { ok: false, error: "Las dos frases no coinciden." };
      const res = await account.unlock(passphrase);
      if (res.ok) showToast("Cuenta desbloqueada: sincronizando");
      return res;
    });
  }

  /** @param {string} label @param {Record<string, unknown>} attrs */
  const field = (label, attrs) =>
    el("label", { className: "account-field" }, [
      el("span", { className: "account-field-label", text: label }),
      el("input", { className: "account-input", spellcheck: "false", disabled: busy, ...attrs }),
    ]);

  /** @param {string} text @param {() => unknown} onClick @param {string} name */
  const primary = (text, onClick, name) =>
    el("button", {
      className: "primary-btn account-primary",
      type: "button",
      text: busy ? "Un momento…" : text,
      disabled: busy,
      dataset: { accountAction: name },
      onClick,
    });

  /** @param {string} text @param {() => unknown} onClick @param {string} name */
  const linkBtn = (text, onClick, name) =>
    el("button", { className: "account-link-btn", type: "button", text, disabled: busy, dataset: { accountAction: name }, onClick });

  /** @param {() => unknown} handler */
  const onEnter = (handler) => (/** @type {KeyboardEvent} */ event) => {
    if (event.key === "Enter") handler();
  };

  /** @param {import("./account.js").AccountStatus} status */
  function renderBody(status) {
    if (status.phase === "no-config" || editingConfig) {
      return [
        el("p", {
          className: "account-lead",
          text: "Tu cuenta lleva tu configuración (vista, firmas y timbres, datos de documentos y claves IA cifradas) a cualquier equipo. Usa un proyecto Firebase propio; todo se cifra en este equipo antes de subir.",
        }),
        el("label", { className: "account-field" }, [
          el("span", { className: "account-field-label", text: "Configuración web de Firebase (firebaseConfig)" }),
          el("textarea", {
            className: "account-input account-textarea",
            rows: "6",
            spellcheck: "false",
            placeholder: 'const firebaseConfig = {\n  apiKey: "…",\n  projectId: "…"\n};',
            disabled: busy,
            dataset: { accountField: "config" },
          }),
        ]),
        el("div", { className: "account-actions" }, [
          primary("Guardar configuración", saveConfig, "save-config"),
          editingConfig &&
            linkBtn("Cancelar", () => {
              editingConfig = false;
              message = "";
              render();
            }, "cancel-config"),
        ]),
        el("p", { className: "account-note", text: `Cómo crear el proyecto y qué pegar: ${SETUP_GUIDE} en el repositorio.` }),
      ];
    }

    const project = el("div", { className: "account-row" }, [
      el("span", { className: "account-row-label", text: "Proyecto" }),
      el("span", { className: "account-row-value", text: status.projectId }),
      status.phase === "signed-out" &&
        linkBtn("Cambiar", () => {
          editingConfig = true;
          message = "";
          render();
        }, "edit-config"),
    ]);

    if (status.phase === "signed-out") {
      return [
        project,
        field("Correo", { type: "email", autocomplete: "username", dataset: { accountField: "email" } }),
        field("Contraseña", {
          type: "password",
          autocomplete: "current-password",
          dataset: { accountField: "password" },
          onKeydown: onEnter(signIn),
        }),
        el("label", { className: "account-check" }, [
          el("input", { type: "checkbox", disabled: busy, dataset: { accountField: "remember" } }),
          el("span", { text: "Recordar en este equipo (solo equipos personales)" }),
        ]),
        el("div", { className: "account-actions" }, [
          primary("Iniciar sesión", signIn, "sign-in"),
          el("button", {
            className: "secondary-btn account-google-btn",
            type: "button",
            text: "Continuar con Google",
            disabled: busy,
            dataset: { accountAction: "google-sign-in" },
            onClick: signInWithGoogle,
          }),
        ]),
      ];
    }

    const user = el("div", { className: "account-row" }, [
      el("span", { className: "account-row-label", text: "Cuenta" }),
      el("span", { className: "account-row-value", text: status.email }),
      linkBtn("Cerrar sesión", () => run(async () => (await account.signOut(), { ok: true })), "sign-out"),
    ]);

    if (status.phase === "locked") {
      const isNewVault = status.vaultExists === false;
      const submit = () => unlock(isNewVault);
      return [
        project,
        user,
        el("p", {
          className: "account-lead",
          text: isNewVault
            ? `Elige la frase de cifrado de tu cuenta (mínimo ${ACCOUNT_MIN_PASSPHRASE_LENGTH} caracteres). Solo tú la conoces: no se guarda ni se puede recuperar, y la pedirá cada equipo nuevo.`
            : "Escribe tu frase de cifrado para abrir la configuración de tu cuenta en este equipo.",
        }),
        field("Frase de cifrado", {
          type: "password",
          autocomplete: "off",
          dataset: { accountField: "passphrase" },
          onKeydown: isNewVault ? null : onEnter(submit),
        }),
        isNewVault &&
          field("Repite la frase", {
            type: "password",
            autocomplete: "off",
            dataset: { accountField: "passphraseConfirm" },
            onKeydown: onEnter(submit),
          }),
        el("div", { className: "account-actions" }, [
          primary(isNewVault ? "Crear frase y sincronizar" : "Desbloquear", submit, "unlock"),
        ]),
      ];
    }

    const sync = describeAccountSync(status);
    const conflicts = status.lastSync?.conflicts?.length || 0;
    const syncDraftsCheckbox = /** @type {HTMLInputElement} */ (
      el("input", {
        type: "checkbox",
        checked: Boolean(status.syncDrafts),
        disabled: busy,
        dataset: { accountField: "syncDrafts" },
        onChange: (/** @type {Event} */ event) => {
          const checked = Boolean(/** @type {HTMLInputElement | null} */ (event?.target)?.checked);
          if (typeof account.setSyncDrafts === "function") {
            account.setSyncDrafts(checked).catch(() => {});
          }
        },
      })
    );
    syncDraftsCheckbox.checked = Boolean(status.syncDrafts);
    return [
      project,
      user,
      el("div", { className: `account-sync-state is-${sync.tone}`, role: "status", text: sync.text }),
      conflicts > 0 &&
        el("p", {
          className: "account-note",
          text: "Un elemento cambió en dos equipos: se conservó la versión más reciente.",
        }),
      el("div", { className: "account-actions" }, [
        el("button", {
          className: "secondary-btn account-sync-btn",
          type: "button",
          disabled: busy || status.syncing,
          dataset: { accountAction: "sync" },
          onClick: () => account.syncNow(),
          iconText: ["refresh", "Sincronizar ahora", 12],
        }),
      ]),
      el("div", { className: "account-group" }, [
        el("div", { className: "account-legend", text: "Se sincroniza" }),
        el(
          "ul",
          { className: "account-items" },
          itemLabels().map((label) => el("li", { text: label }))
        ),
      ]),
      el("div", { className: "account-group" }, [
        el("div", { className: "account-legend", text: "Moldes de preconsulta (dato clínico)" }),
        el("label", { className: "account-check" }, [
          syncDraftsCheckbox,
          el("span", {
            text: "Sincronizar moldes de preconsulta cifrados en Firebase (requiere autorización institucional)",
          }),
        ]),
        el("p", {
          className: "account-note",
          text: status.syncDrafts
            ? "Los moldes se cifran en este equipo antes de subir a tu colección drafts y caducan automáticamente."
            : "Desactivado por defecto: tus moldes se guardan cifrados solo en este equipo y no se suben a Firebase.",
        }),
      ]),
      el("p", {
        className: "account-note",
        text: status.remember
          ? "Equipo recordado: no pedirá la frase al volver a abrir el panel. Cierra sesión para olvidarlo."
          : "Equipo no recordado: la frase se pedirá al volver a abrir el panel.",
      }),
    ];
  }

  let lastPhase = "";

  function render() {
    if (!openFlag || !modalEl) return;
    const status = account.getStatus();
    lastPhase = `${status.phase}|${status.vaultExists}|${editingConfig}`;
    const bar = el("div", { className: "order-modal-bar" }, [
      el("button", {
        className: "pdf-btn back-nav-btn",
        type: "button",
        title: "Volver (Esc)",
        dataset: { accountAction: "close" },
        onClick: close,
        iconText: ["arrowLeft", "Volver", 12],
      }),
      el("div", { className: "order-modal-title-wrap" }, [
        el("h2", { className: "order-modal-title", text: "Cuenta y sincronización" }),
      ]),
    ]);
    const body = el("div", { className: "order-modal-body account-body" }, [
      ...renderBody(status).filter(Boolean),
      busy && busyNote && el("p", { className: "account-note", role: "status", text: busyNote }),
      message && el("div", { className: "inline-error account-error", role: "alert", text: message }),
    ]);
    modalEl.replaceChildren(bar, body);
  }

  /**
   * Status updates must not wipe what is being typed: forms re-render only on a phase change.
   * @param {import("./account.js").AccountStatus} status
   */
  function onStatus(status) {
    if (!openFlag || busy) return;
    const phaseKey = `${status.phase}|${status.vaultExists}|${editingConfig}`;
    if (status.phase === "ready" || phaseKey !== lastPhase) render();
  }

  function open() {
    if (!modalEl) return;
    focusRestorer.capture();
    openFlag = true;
    message = "";
    modalEl.classList.remove("hidden");
    unsubscribe = account.subscribe(onStatus);
    render();
    if (account.getStatus().phase === "locked") account.refreshVaultState();
  }

  return { open, close, isOpen };
}
