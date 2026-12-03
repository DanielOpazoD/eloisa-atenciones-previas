(() => {
  const C = window.EloisaClinical;
  const { LruCache, RequestGate } = window.EloisaReliability;

  const PREFS_KEY = "eloisa_ap_prefs_v1";
  const HOVER_DELAY_MS = 160;
  const INACTIVITY_PRIVACY_MS = 10 * 60 * 1000;
  const ELOISA_SERVER_CAP = 600;

  const myGate = new RequestGate();
  const patientGate = new RequestGate();

  const state = {
    session: null,
    activePatientOnScreen: null,
    activePatientDismissed: false,

    // Mode: "mine" | "patientHistory"
    mode: "mine",

    // My attentions state
    datePresetDays: 30,
    customFrom: "",
    customTo: "",
    myAttentions: [],
    myRawCount: 0,
    myLoading: false,
    myError: "",

    // Patient full history drill-down state
    patientContext: null, // { idUsuario, patientName, rutFormatted, rutRaw, ageText, sexLabel }
    patientHistoryRangeDays: 365,
    patientHistoryOnlyMine: false,
    patientAttentions: [],
    patientRawCount: 0,
    patientLoading: false,
    patientError: "",

    // Filters & view
    searchQuery: "",
    viewMode: "chrono", // "chrono" | "patients"
    onlyWithAnamnesis: false,
    expandedPatients: new Set(),

    // Selection / Hover / Reader state
    hoverPreviewEnabled: true,
    pinnedId: null,
    previewedId: null,
    readerExpanded: false,
    privacyMode: false,
    splitRatio: 0.44,

    // Bounded in-memory LRU detail cache (never written to disk)
    detailCache: new LruCache(80), // attentionId -> { detail, idUsuario }
    detailInFlight: new Map(), // attentionId -> Promise
  };

  let hoverTimer = null;
  let toastTimer = null;
  let activePatientPollTimer = null;
  let inactivityTimer = null;
  let lastRenderedDetailId = null;

  const $ = (id) => document.getElementById(id);

  const dom = {
    app: $("app"),
    sessionSubtitle: $("sessionSubtitle"),
    btnHoverToggle: $("btnHoverToggle"),
    btnPrivacy: $("btnPrivacy"),
    btnRefresh: $("btnRefresh"),

    activePatientBar: $("activePatientBar"),
    activePatientText: $("activePatientText"),
    btnFilterActivePatient: $("btnFilterActivePatient"),
    btnDismissActivePatient: $("btnDismissActivePatient"),

    patientHistoryBar: $("patientHistoryBar"),
    btnBackToMine: $("btnBackToMine"),
    drilldownPatientName: $("drilldownPatientName"),
    drilldownPatientSub: $("drilldownPatientSub"),
    btnHistoryOnlyMine: $("btnHistoryOnlyMine"),
    selectPatientRange: $("selectPatientRange"),

    filtersSection: $("filtersSection"),
    searchInput: $("searchInput"),
    btnClearSearch: $("btnClearSearch"),
    datePresetsRow: $("datePresetsRow"),
    btnToggleCustomDates: $("btnToggleCustomDates"),
    customDateRow: $("customDateRow"),
    inputFromDate: $("inputFromDate"),
    inputToDate: $("inputToDate"),
    btnApplyDates: $("btnApplyDates"),
    viewModeGroup: $("viewModeGroup"),
    btnViewChrono: $("btnViewChrono"),
    btnViewPatients: $("btnViewPatients"),
    btnFilterAnamnesis: $("btnFilterAnamnesis"),
    resultCount: $("resultCount"),

    gateView: $("gateView"),
    gateIcon: $("gateIcon"),
    gateTitle: $("gateTitle"),
    gateMessage: $("gateMessage"),
    btnOpenEloisa: $("btnOpenEloisa"),
    btnRetryConnect: $("btnRetryConnect"),

    workspace: $("workspace"),
    listPane: $("listPane"),
    listLoading: $("listLoading"),
    listLoadingText: $("listLoadingText"),
    listCapWarning: $("listCapWarning"),
    listError: $("listError"),
    attentionList: $("attentionList"),
    splitHandle: $("splitHandle"),

    detailPane: $("detailPane"),
    detailEmpty: $("detailEmpty"),
    detailContentWrap: $("detailContentWrap"),
    readerModePill: $("readerModePill"),
    btnUnpin: $("btnUnpin"),
    btnPrevAtt: $("btnPrevAtt"),
    btnNextAtt: $("btnNextAtt"),
    btnToggleExpand: $("btnToggleExpand"),
    detailBody: $("detailBody"),

    privacyBanner: $("privacyBanner"),
    btnDisablePrivacy: $("btnDisablePrivacy"),
    toast: $("toast"),
  };

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "className") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k === "dataset" && typeof v === "object") {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv != null) node.dataset[dk] = String(dv);
        }
      } else if (k.startsWith("on") && typeof v === "function") {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else {
        node.setAttribute(k, v === true ? "" : String(v));
      }
    }
    const list = Array.isArray(children) ? children : [children];
    for (const child of list) {
      if (child == null || child === false) continue;
      node.appendChild(
        typeof child === "string" ? document.createTextNode(child) : child
      );
    }
    return node;
  }

  function showToast(msg) {
    dom.toast.textContent = msg;
    dom.toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      dom.toast.classList.add("hidden");
    }, 2000);
  }

  async function copyToClipboard(text, successMsg) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(successMsg);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      showToast(successMsg);
    }
  }

  async function loadPreferences() {
    try {
      const stored = await chrome.storage.local.get(PREFS_KEY);
      const prefs = stored && stored[PREFS_KEY];
      if (!prefs || typeof prefs !== "object") return;
      if (typeof prefs.hoverPreviewEnabled === "boolean") {
        state.hoverPreviewEnabled = prefs.hoverPreviewEnabled;
      }
      if (typeof prefs.datePresetDays === "number") {
        state.datePresetDays = prefs.datePresetDays;
      }
      if (prefs.viewMode === "chrono" || prefs.viewMode === "patients") {
        state.viewMode = prefs.viewMode;
      }
      if (typeof prefs.splitRatio === "number" && prefs.splitRatio >= 0.2 && prefs.splitRatio <= 0.78) {
        state.splitRatio = prefs.splitRatio;
      }
    } catch {
      // Defaults are fine
    }
  }

  function savePreferences() {
    try {
      chrome.storage.local.set({
        [PREFS_KEY]: {
          hoverPreviewEnabled: state.hoverPreviewEnabled,
          datePresetDays: state.datePresetDays,
          viewMode: state.viewMode,
          splitRatio: state.splitRatio,
        },
      });
    } catch {
      // Ignore storage failures
    }
  }

  async function callEloisaBridge(payload) {
    return await chrome.runtime.sendMessage({
      type: "ELOISA_BRIDGE_CALL",
      payload,
    });
  }

  function computeDateRange(days) {
    const to = new Date();
    const from = new Date(to.getFullYear(), to.getMonth(), to.getDate());
    if (days > 0) {
      from.setDate(from.getDate() - days);
    }
    return {
      fromDate: C.formatRayenDateParam(from, false),
      toDate: C.formatRayenDateParam(to, true),
      fromInput: C.formatInputDate(from),
      toInput: C.formatInputDate(to),
    };
  }

  function clearClinicalMemory() {
    myGate.invalidate();
    patientGate.invalidate();
    state.myAttentions = [];
    state.myRawCount = 0;
    state.patientAttentions = [];
    state.patientRawCount = 0;
    state.patientContext = null;
    state.mode = "mine";
    state.pinnedId = null;
    state.previewedId = null;
    state.detailCache.clear();
    state.detailInFlight.clear();
    state.activePatientOnScreen = null;
  }

  function showGate({ icon, title, message, showOpenBtn = true }) {
    dom.gateIcon.textContent = icon;
    dom.gateTitle.textContent = title;
    dom.gateMessage.textContent = message;
    dom.btnOpenEloisa.classList.toggle("hidden", !showOpenBtn);
    dom.gateView.classList.remove("hidden");
    dom.workspace.classList.add("hidden");
    dom.filtersSection.classList.add("hidden");
    dom.patientHistoryBar.classList.add("hidden");
    dom.activePatientBar.classList.add("hidden");
  }

  function showWorkspace() {
    dom.gateView.classList.add("hidden");
    dom.workspace.classList.remove("hidden");
    dom.filtersSection.classList.remove("hidden");
  }

  function updateHeaderUI() {
    if (state.session && state.session.loggedIn) {
      dom.sessionSubtitle.textContent = `${state.session.doctorName} · ${state.session.nodeName}`;
    } else {
      dom.sessionSubtitle.textContent = "Sin sesión activa en Eloísa";
    }

    dom.btnHoverToggle.setAttribute("aria-pressed", String(state.hoverPreviewEnabled));
    dom.btnHoverToggle.title = state.hoverPreviewEnabled
      ? "Vista previa al pasar el cursor: ACTIVADA (clic para desactivar)"
      : "Vista previa al pasar el cursor: DESACTIVADA (clic para activar)";

    dom.btnPrivacy.setAttribute("aria-pressed", String(state.privacyMode));
    dom.app.classList.toggle("privacy-active", state.privacyMode);
    dom.privacyBanner.classList.toggle("hidden", !state.privacyMode);

    dom.btnViewChrono.classList.toggle("active", state.viewMode === "chrono");
    dom.btnViewChrono.setAttribute("aria-pressed", String(state.viewMode === "chrono"));
    dom.btnViewPatients.classList.toggle("active", state.viewMode === "patients");
    dom.btnViewPatients.setAttribute("aria-pressed", String(state.viewMode === "patients"));

    dom.btnFilterAnamnesis.setAttribute("aria-pressed", String(state.onlyWithAnamnesis));
    dom.btnHistoryOnlyMine.setAttribute("aria-pressed", String(state.patientHistoryOnlyMine));

    dom.workspace.classList.toggle("reader-expanded", state.readerExpanded);
    dom.btnToggleExpand.textContent = state.readerExpanded ? "⤡" : "⤢";
    dom.btnToggleExpand.title = state.readerExpanded
      ? "Volver a vista dividida"
      : "Ampliar visor clínico a pantalla completa";

    // Sync active patient bar
    const ap = state.activePatientOnScreen;
    if (
      state.session?.loggedIn &&
      state.mode === "mine" &&
      ap &&
      (ap.rutRaw || ap.name) &&
      !state.activePatientDismissed
    ) {
      const label = [ap.name, ap.rutRaw ? C.formatRut(ap.rutRaw) : ""]
        .filter(Boolean)
        .join(" · ");
      dom.activePatientText.textContent = `En Eloísa: ${label}`;
      dom.activePatientText.classList.add("phi");
      dom.activePatientBar.classList.remove("hidden");
    } else {
      dom.activePatientBar.classList.add("hidden");
    }

    // Mode bars
    const isHistory = state.mode === "patientHistory";
    dom.patientHistoryBar.classList.toggle("hidden", !isHistory);
    dom.datePresetsRow.classList.toggle("hidden", isHistory);
    if (isHistory) {
      dom.customDateRow.classList.add("hidden");
    }
    dom.viewModeGroup.classList.toggle("hidden", isHistory);

    if (isHistory && state.patientContext) {
      dom.drilldownPatientName.textContent = state.patientContext.patientName;
      dom.drilldownPatientSub.textContent = [
        state.patientContext.rutFormatted ? `RUN ${state.patientContext.rutFormatted}` : "",
        state.patientContext.ageText,
      ]
        .filter(Boolean)
        .join(" · ");
    }

    // Preset pills active state
    dom.datePresetsRow.querySelectorAll(".preset-pill").forEach((btn) => {
      if (btn.dataset.custom) {
        btn.classList.toggle("active", state.datePresetDays === -1);
      } else {
        btn.classList.toggle("active", Number(btn.dataset.days) === state.datePresetDays);
      }
    });

    applySplitRatio();
  }

  function applySplitRatio() {
    const isWide = window.innerWidth >= 760;
    if (isWide) {
      dom.listPane.style.height = "";
      dom.listPane.style.width = `${Math.round(state.splitRatio * 100)}%`;
    } else {
      dom.listPane.style.width = "";
      dom.listPane.style.height = `${Math.round(state.splitRatio * 100)}%`;
    }
  }

  function getActiveSourceList() {
    return state.mode === "patientHistory"
      ? state.patientAttentions
      : state.myAttentions;
  }

  function getVisibleAttentions() {
    const source = getActiveSourceList();
    return C.filterAttentions(source, state.searchQuery, {
      onlyWithAnamnesis: state.onlyWithAnamnesis,
      onlyMineFnpId:
        state.mode === "patientHistory" && state.patientHistoryOnlyMine
          ? state.session?.fnpId || 0
          : 0,
    });
  }

  function getDisplayedAttentionId() {
    return state.pinnedId != null ? state.pinnedId : state.previewedId;
  }

  function findAttentionById(id) {
    if (id == null) return null;
    const fromActive = getActiveSourceList().find((a) => a.id === id);
    if (fromActive) return fromActive;
    const fromMine = state.myAttentions.find((a) => a.id === id);
    if (fromMine) return fromMine;
    return state.patientAttentions.find((a) => a.id === id) || null;
  }

  function replaceAttentionInState(updated) {
    if (!updated) return;
    const patch = (arr) => {
      const idx = arr.findIndex((a) => a.id === updated.id);
      if (idx !== -1) arr[idx] = updated;
    };
    patch(state.myAttentions);
    patch(state.patientAttentions);
  }

  async function ensureAttentionDetail(att) {
    if (!att || !att.id || att.detailLoaded || att.flags.esIntegracion || att.flags.esVacuna) {
      return;
    }

    if (state.detailCache.has(att.id)) {
      const cached = state.detailCache.get(att.id);
      const merged = C.mergeAttentionDetail(att, cached.detail, cached.idUsuario);
      replaceAttentionInState(merged);
      if (getDisplayedAttentionId() === att.id) {
        renderDetail();
      }
      return;
    }

    if (state.detailInFlight.has(att.id)) {
      return state.detailInFlight.get(att.id);
    }

    att.detailLoading = true;
    att.detailError = "";
    if (getDisplayedAttentionId() === att.id) {
      renderDetail();
    }

    const promise = (async () => {
      try {
        const res = await callEloisaBridge({
          action: "FETCH_ATTENTION_DETAIL",
          attentionId: att.id,
          idCita: att.idCita,
          idUsuario: att.idUsuario,
        });

        const current = findAttentionById(att.id) || att;

        if (!res || !res.ok) {
          if (res && res.code === "SESSION_EXPIRED") {
            handleSessionLost(res.error);
            return;
          }
          current.detailLoading = false;
          current.detailError =
            (res && res.error) || "No se pudo cargar el detalle complementario.";
          replaceAttentionInState(current);
          if (getDisplayedAttentionId() === current.id) {
            renderDetail();
          }
          return;
        }

        state.detailCache.set(current.id, {
          detail: res.detail,
          idUsuario: res.idUsuario || current.idUsuario || 0,
        });

        const merged = C.mergeAttentionDetail(
          current,
          res.detail,
          res.idUsuario || 0
        );
        replaceAttentionInState(merged);
        if (getDisplayedAttentionId() === merged.id) {
          renderDetail();
        }
      } catch (err) {
        const current = findAttentionById(att.id) || att;
        current.detailLoading = false;
        current.detailError = String(err && err.message ? err.message : err);
        replaceAttentionInState(current);
        if (getDisplayedAttentionId() === current.id) {
          renderDetail();
        }
      } finally {
        state.detailInFlight.delete(att.id);
      }
    })();

    state.detailInFlight.set(att.id, promise);
    return promise;
  }

  function handleSessionLost(message) {
    clearClinicalMemory();
    state.session = null;
    updateHeaderUI();
    showGate({
      icon: "🔐",
      title: "Sesión de Eloísa no activa",
      message:
        message ||
        "Inicia sesión en clinicohangaroa.eloisa.cl/main para cargar tus atenciones previas.",
      showOpenBtn: true,
    });
  }

  async function loadMyAttentions() {
    const reqToken = myGate.next();
    state.myLoading = true;
    state.myError = "";
    dom.btnRefresh.classList.add("spinning");
    renderList();

    let fromDate;
    let toDate;
    if (state.datePresetDays === -1 && state.customFrom && state.customTo) {
      const f = C.parseInputDate(state.customFrom);
      const t = C.parseInputDate(state.customTo);
      if (f && t) {
        fromDate = C.formatRayenDateParam(f, false);
        toDate = C.formatRayenDateParam(t, true);
      }
    }
    if (!fromDate || !toDate) {
      const range = computeDateRange(
        state.datePresetDays >= 0 ? state.datePresetDays : 30
      );
      fromDate = range.fromDate;
      toDate = range.toDate;
      state.customFrom = range.fromInput;
      state.customTo = range.toInput;
      dom.inputFromDate.value = state.customFrom;
      dom.inputToDate.value = state.customTo;
    }

    try {
      const res = await callEloisaBridge({
        action: "FETCH_MY_ATTENTIONS",
        fromDate,
        toDate,
      });

      // Discard stale out-of-order responses cleanly
      if (!myGate.isCurrent(reqToken)) return;

      if (!res || !res.ok) {
        if (res && res.code === "ABORTED") return;
        if (
          res &&
          (res.code === "NO_ELOISA_TAB" ||
            res.code === "NOT_LOGGED_IN" ||
            res.code === "SESSION_EXPIRED")
        ) {
          handleSessionLost(res.error);
          return;
        }
        state.myError = (res && res.error) || "Error al consultar atenciones.";
        return;
      }

      state.session = res.session;
      state.activePatientOnScreen = res.activePatient || null;
      const rawList = Array.isArray(res.attentions) ? res.attentions : [];
      state.myRawCount = rawList.length;

      const normalized = rawList
        .map(C.normalizeAttention)
        .filter(Boolean)
        .sort((a, b) => b.fechaTs - a.fechaTs);

      // Re-apply cached details if already fetched during this session
      state.myAttentions = normalized.map((att) => {
        if (state.detailCache.has(att.id)) {
          const cached = state.detailCache.get(att.id);
          return C.mergeAttentionDetail(att, cached.detail, cached.idUsuario);
        }
        return att;
      });

      showWorkspace();
      updateHeaderUI();
    } catch (err) {
      if (!myGate.isCurrent(reqToken)) return;
      state.myError = `Error inesperado: ${err && err.message ? err.message : err}`;
    } finally {
      if (myGate.isCurrent(reqToken)) {
        state.myLoading = false;
        dom.btnRefresh.classList.remove("spinning");
        if (state.session?.loggedIn) {
          renderList();
          renderDetail();
        }
      }
    }
  }

  async function openPatientFullHistory(att) {
    if (!att) return;
    patientGate.invalidate();
    state.mode = "patientHistory";
    state.patientContext = {
      idUsuario: att.idUsuario || 0,
      attentionId: att.id,
      idCita: att.idCita,
      patientName: att.patientName,
      rutFormatted: att.rutFormatted,
      rutRaw: att.rutRaw,
      ageText: att.ageText,
      sexLabel: att.sexLabel,
    };
    state.patientHistoryOnlyMine = false;
    state.patientAttentions = [];
    state.patientRawCount = 0;
    state.searchQuery = "";
    dom.searchInput.value = "";
    dom.btnClearSearch.classList.add("hidden");
    state.pinnedId = att.id;
    state.previewedId = null;
    updateHeaderUI();
    await loadPatientHistory();
  }

  async function loadPatientHistory() {
    if (!state.patientContext) return;
    const reqToken = patientGate.next();
    state.patientLoading = true;
    state.patientError = "";
    renderList();

    const range = computeDateRange(state.patientHistoryRangeDays || 365);

    try {
      const res = await callEloisaBridge({
        action: "FETCH_PATIENT_HISTORY",
        idUsuario: state.patientContext.idUsuario,
        attentionId: state.patientContext.attentionId,
        idCita: state.patientContext.idCita,
        fromDate: range.fromDate,
        toDate: range.toDate,
      });

      // Never render a stale patient's history into the newly selected patient
      if (!patientGate.isCurrent(reqToken) || state.mode !== "patientHistory") {
        return;
      }

      if (!res || !res.ok) {
        if (res && res.code === "ABORTED") return;
        if (res && res.code === "SESSION_EXPIRED") {
          handleSessionLost(res.error);
          return;
        }
        state.patientError =
          (res && res.error) || "No se pudo cargar el historial del paciente.";
        return;
      }

      if (res.idUsuario && state.patientContext) {
        state.patientContext.idUsuario = res.idUsuario;
      }

      const rawList = Array.isArray(res.attentions) ? res.attentions : [];
      state.patientRawCount = rawList.length;

      const normalized = rawList
        .map(C.normalizeAttention)
        .filter(Boolean)
        .map((att) => {
          if (!att.idUsuario && res.idUsuario) att.idUsuario = res.idUsuario;
          if (state.detailCache.has(att.id)) {
            const cached = state.detailCache.get(att.id);
            return C.mergeAttentionDetail(att, cached.detail, cached.idUsuario);
          }
          return att;
        })
        .sort((a, b) => b.fechaTs - a.fechaTs);

      state.patientAttentions = normalized;
      if (
        normalized.length &&
        !normalized.some((a) => a.id === state.pinnedId)
      ) {
        state.pinnedId = normalized[0].id;
      }

      const current = findAttentionById(state.pinnedId);
      if (current) ensureAttentionDetail(current);
    } catch (err) {
      if (!patientGate.isCurrent(reqToken)) return;
      state.patientError = String(err && err.message ? err.message : err);
    } finally {
      if (patientGate.isCurrent(reqToken)) {
        state.patientLoading = false;
        renderList();
        renderDetail();
      }
    }
  }

  async function initializeConnection() {
    showGate({
      icon: "⏳",
      title: "Conectando con Eloísa…",
      message: "Verificando sesión activa en clinicohangaroa.eloisa.cl/main.",
      showOpenBtn: false,
    });

    try {
      const res = await callEloisaBridge({ action: "GET_SESSION" });
      if (!res || !res.ok) {
        handleSessionLost(res && res.error);
        return;
      }
      if (!res.session || !res.session.loggedIn) {
        handleSessionLost(
          "Inicia sesión en clinicohangaroa.eloisa.cl/main. El panel detectará tu sesión automáticamente."
        );
        return;
      }

      state.session = res.session;
      state.activePatientOnScreen = res.activePatient || null;
      showWorkspace();
      updateHeaderUI();
      await loadMyAttentions();
    } catch (err) {
      handleSessionLost(
        `No se pudo conectar con la pestaña de Eloísa (${
          err && err.message ? err.message : err
        }).`
      );
    }
  }

  function pinAttention(att) {
    if (!att) return;
    clearTimeout(hoverTimer);
    if (state.pinnedId === att.id) {
      // Clicking an already-pinned card unpins it so hover browsing resumes smoothly
      state.pinnedId = null;
      state.previewedId = att.id;
    } else {
      state.pinnedId = att.id;
      state.previewedId = null;
    }
    updateListSelectionClasses();
    renderDetail();
    ensureAttentionDetail(att);
  }

  function scheduleHoverPreview(att) {
    if (!state.hoverPreviewEnabled) return;
    if (state.pinnedId != null) return; // Don't hijack a pinned clinical note
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      if (state.pinnedId != null) return;
      if (state.previewedId === att.id) return;
      state.previewedId = att.id;
      updateListSelectionClasses();
      renderDetail();
      ensureAttentionDetail(att);
    }, HOVER_DELAY_MS);
  }

  function cancelHoverPreview() {
    clearTimeout(hoverTimer);
  }

  function updateListSelectionClasses() {
    const cards = dom.attentionList.querySelectorAll(".att-card[data-id]");
    for (const card of cards) {
      const id = Number(card.dataset.id);
      card.classList.toggle("is-pinned", state.pinnedId === id);
      card.classList.toggle(
        "is-previewed",
        state.pinnedId == null && state.previewedId === id
      );
      card.setAttribute(
        "aria-selected",
        String(state.pinnedId === id || state.previewedId === id)
      );
    }
  }

  function buildAttentionCard(att, { compactPatient = false } = {}) {
    const isPinned = state.pinnedId === att.id;
    const isPreviewed = state.pinnedId == null && state.previewedId === att.id;

    const primaryDiag = att.diagnosticos[0]
      ? [att.diagnosticos[0].clasificacion, att.diagnosticos[0].descripcion]
          .filter(Boolean)
          .join(" — ")
      : "";

    const snippet = att.anamnesis[0]
      ? att.anamnesis[0].historia || att.anamnesis[0].motivo
      : att.observacionPostCierre || att.actividades[0]?.descripcion || "";

    const badges = [];
    if (att.flags.esUrgencia) {
      badges.push(el("span", { className: "badge badge-red", text: "Urgencia" }));
    }
    if (att.flags.esAuge) {
      badges.push(el("span", { className: "badge badge-blue", text: "GES" }));
    }
    if (att.flags.esENO) {
      badges.push(el("span", { className: "badge badge-amber", text: "ENO" }));
    }
    if (att.flags.enmendada) {
      badges.push(el("span", { className: "badge badge-amber", text: "Enmendada" }));
    }
    if (att.flags.incompleta) {
      badges.push(el("span", { className: "badge badge-amber", text: "En curso" }));
    }

    const metaParts = [];
    if (!compactPatient) {
      if (att.rutFormatted) metaParts.push(el("span", { className: "phi", text: att.rutFormatted }));
      if (att.ageText) metaParts.push(el("span", { text: `· ${att.ageText}` }));
    }
    if (att.tipoDeAtencion) {
      metaParts.push(el("span", { text: compactPatient ? att.tipoDeAtencion : `· ${att.tipoDeAtencion}` }));
    }
    if (state.mode === "patientHistory" && att.funcionarios[0]?.nombre) {
      metaParts.push(el("span", { text: `· ${att.funcionarios[0].nombre}` }));
    }

    const titleText = compactPatient
      ? att.tipoDeAtencion || "Atención clínica"
      : att.patientName;

    const card = el(
      "div",
      {
        className: [
          "att-card",
          isPinned ? "is-pinned" : "",
          isPreviewed ? "is-previewed" : "",
          att.flags.enmendada ? "is-amended" : "",
        ]
          .filter(Boolean)
          .join(" "),
        role: "option",
        "aria-selected": String(isPinned || isPreviewed),
        dataset: { id: att.id },
        onClick: () => pinAttention(att),
        onDblclick: () => {
          state.pinnedId = att.id;
          state.previewedId = null;
          state.readerExpanded = true;
          updateHeaderUI();
          updateListSelectionClasses();
          renderDetail();
          ensureAttentionDetail(att);
        },
        onMouseenter: () => scheduleHoverPreview(att),
        onMouseleave: () => cancelHoverPreview(),
      },
      [
        el("div", { className: "att-top" }, [
          el("span", {
            className: compactPatient ? "att-patient" : "att-patient phi",
            text: titleText,
          }),
          el("span", {
            className: "att-date",
            text: C.formatRelativeDay(att.fechaRaw),
          }),
        ]),
        (metaParts.length || badges.length) &&
          el("div", { className: "att-meta" }, [...metaParts, ...badges]),
        primaryDiag &&
          el("div", { className: "att-diag phi", text: primaryDiag }),
        snippet && el("div", { className: "att-snippet phi", text: snippet }),
      ]
    );

    return card;
  }

  function renderList() {
    const isHistory = state.mode === "patientHistory";
    const loading = isHistory ? state.patientLoading : state.myLoading;
    const error = isHistory ? state.patientError : state.myError;
    const rawCount = isHistory ? state.patientRawCount : state.myRawCount;

    dom.listLoading.classList.toggle("hidden", !loading);
    dom.listLoadingText.textContent = isHistory
      ? "Cargando historial completo del paciente…"
      : "Cargando tus atenciones previas…";

    const hitCap = !loading && !error && rawCount >= ELOISA_SERVER_CAP;
    dom.listCapWarning.classList.toggle("hidden", !hitCap);
    if (hitCap) {
      dom.listCapWarning.textContent =
        "Eloísa devolvió el tope de 600 atenciones. Acota el rango de fechas para no perder registros anteriores.";
    }

    dom.listError.classList.toggle("hidden", !error);
    dom.listError.textContent = error || "";

    const visible = getVisibleAttentions();
    const groups = C.groupByPatient(visible);

    if (isHistory) {
      dom.resultCount.textContent = `${visible.length} atenci${
        visible.length === 1 ? "ón" : "ones"
      }`;
    } else {
      dom.resultCount.textContent = `${visible.length} at. · ${groups.length} pac.`;
    }

    dom.attentionList.replaceChildren();

    if (!visible.length && !loading) {
      const emptyMsg = state.searchQuery
        ? `No se encontraron atenciones para "${state.searchQuery}".`
        : "No hay atenciones registradas en este rango de fechas. Prueba ampliando el período (90d o 1 año).";
      dom.attentionList.appendChild(
        el("div", { className: "list-empty", text: emptyMsg })
      );
      return;
    }

    const frag = document.createDocumentFragment();

    if (!isHistory && state.viewMode === "patients") {
      for (const group of groups) {
        const isExpanded =
          state.expandedPatients.has(group.key) || groups.length <= 3;

        const header = el(
          "button",
          {
            className: "patient-group-header",
            type: "button",
            onClick: () => {
              if (state.expandedPatients.has(group.key)) {
                state.expandedPatients.delete(group.key);
              } else {
                state.expandedPatients.add(group.key);
              }
              renderList();
            },
            onMouseenter: () => {
              if (group.latestAttention) {
                scheduleHoverPreview(group.latestAttention);
              }
            },
            onMouseleave: () => cancelHoverPreview(),
          },
          [
            el("div", { className: "patient-group-main" }, [
              el("div", { className: "att-patient phi", text: group.patientName }),
              el("div", { className: "att-meta" }, [
                group.rutFormatted &&
                  el("span", { className: "phi", text: group.rutFormatted }),
                group.ageText && el("span", { text: `· ${group.ageText}` }),
                el("span", {
                  text: `· Última: ${C.formatDisplayDate(group.latestAttention.fechaRaw)}`,
                }),
              ]),
            ]),
            el("span", {
              className: "patient-group-count",
              text: `${group.attentions.length} at.`,
            }),
          ]
        );

        const groupNode = el("div", { className: "patient-group" }, [header]);

        if (isExpanded) {
          const childrenBox = el(
            "div",
            { className: "patient-group-items" },
            group.attentions.map((att) =>
              buildAttentionCard(att, { compactPatient: true })
            )
          );
          groupNode.appendChild(childrenBox);
        }

        frag.appendChild(groupNode);
      }
    } else {
      for (const att of visible) {
        frag.appendChild(buildAttentionCard(att, { compactPatient: isHistory }));
      }
    }

    dom.attentionList.appendChild(frag);
  }

  function makeSection(title, contentNodes, { variant = "", collapsible = false, open = false } = {}) {
    if (collapsible) {
      return el(
        "details",
        {
          className: `section-card ${variant}`.trim(),
          open: open ? true : null,
        },
        [
          el("summary", { className: "section-header", text: title }),
          el("div", { className: "section-content" }, contentNodes),
        ]
      );
    }

    return el("section", { className: `section-card ${variant}`.trim() }, [
      el("div", { className: "section-header", text: title }),
      el("div", { className: "section-content" }, contentNodes),
    ]);
  }

  function renderFormSubcats(subcats) {
    const nodes = [];
    for (const sc of subcats) {
      if (sc.nombre) {
        nodes.push(el("div", { className: "form-subcat-title", text: sc.nombre }));
      }
      if (sc.campos.length) {
        const rows = sc.campos.map((c) =>
          el("tr", {}, [
            el("td", { className: "kv-key", text: c.etiqueta }),
            el("td", { className: "kv-val phi", text: c.valor || "—" }),
          ])
        );
        nodes.push(el("table", { className: "kv-table" }, [el("tbody", {}, rows)]));
      }
      if (sc.subcategorias.length) {
        nodes.push(...renderFormSubcats(sc.subcategorias));
      }
    }
    return nodes;
  }

  function renderDetail() {
    const displayId = getDisplayedAttentionId();
    const att = findAttentionById(displayId);

    if (!att) {
      lastRenderedDetailId = null;
      dom.detailEmpty.classList.remove("hidden");
      dom.detailContentWrap.classList.add("hidden");
      return;
    }

    dom.detailEmpty.classList.add("hidden");
    dom.detailContentWrap.classList.remove("hidden");

    const isPinned = state.pinnedId === att.id;
    dom.readerModePill.textContent = isPinned
      ? "📌 Fijada · Puedes leer y copiar"
      : "👁 Vista previa (hover) · Clic para fijar";
    dom.readerModePill.className = `mode-pill ${isPinned ? "pinned" : "preview"}`;
    dom.btnUnpin.classList.toggle("hidden", !isPinned || !state.hoverPreviewEnabled);

    // Update prev/next buttons
    const visible = getVisibleAttentions();
    const idx = visible.findIndex((a) => a.id === att.id);
    dom.btnPrevAtt.disabled = idx <= 0;
    dom.btnNextAtt.disabled = idx === -1 || idx >= visible.length - 1;

    const nodes = [];

    // 1. Patient & Encounter Banner
    const metaBadges = [];
    if (att.rutFormatted) metaBadges.push(el("span", { className: "phi", text: `RUN ${att.rutFormatted}` }));
    if (att.ageText) metaBadges.push(el("span", { text: `· ${att.ageText}` }));
    if (att.sexLabel) metaBadges.push(el("span", { text: `· ${att.sexLabel}` }));

    const encBadges = [];
    if (att.flags.esUrgencia) encBadges.push(el("span", { className: "badge badge-red", text: "Urgencia" }));
    if (att.flags.esAuge) encBadges.push(el("span", { className: "badge badge-blue", text: "GES / AUGE" }));
    if (att.flags.esENO) encBadges.push(el("span", { className: "badge badge-amber", text: "ENO" }));
    if (att.flags.esEspontanea) encBadges.push(el("span", { className: "badge badge-slate", text: "Espontánea" }));
    if (att.flags.esGrupal) encBadges.push(el("span", { className: "badge badge-slate", text: "Grupal" }));
    if (att.flags.enmendada) encBadges.push(el("span", { className: "badge badge-amber", text: "Enmendada" }));

    const prestadoresText = att.funcionarios
      .map((f) => (f.instrumento ? `${f.nombre} (${f.instrumento})` : f.nombre))
      .join(", ");

    const bannerActions = [
      att.rutFormatted &&
        el("button", {
          className: "action-chip secondary",
          type: "button",
          text: "Copiar RUN",
          onClick: () => copyToClipboard(att.rutFormatted, "RUN copiado"),
        }),
      el("button", {
        className: "action-chip",
        type: "button",
        text: "Copiar resumen",
        onClick: () =>
          copyToClipboard(
            C.buildPlainTextSummary(att),
            "Resumen clínico copiado al portapapeles"
          ),
      }),
      state.mode !== "patientHistory" &&
        el("button", {
          className: "action-chip secondary",
          type: "button",
          text: "Historial del paciente",
          onClick: () => openPatientFullHistory(att),
        }),
    ].filter(Boolean);

    nodes.push(
      el("div", { className: "patient-banner" }, [
        el("div", { className: "patient-banner-top" }, [
          el("h2", { className: "patient-banner-name phi", text: att.patientName }),
          el("span", { className: "badge badge-teal", text: att.fechaDisplay }),
        ]),
        el("div", { className: "patient-banner-meta" }, metaBadges),
        att.tipoDeAtencion &&
          el("div", {
            className: "patient-banner-meta",
            text: att.tipoDeAtencion + (prestadoresText ? ` · ${prestadoresText}` : ""),
          }),
        encBadges.length > 0 && el("div", { className: "item-badges" }, encBadges),
        el("div", { className: "patient-banner-actions" }, bannerActions),
      ])
    );

    if (att.detailLoading) {
      nodes.push(
        el("div", { className: "detail-loading-pill" }, [
          el("span", { className: "spinner" }),
          el("span", { text: "Cargando detalle completo (indicaciones, exámenes, formularios)…" }),
        ])
      );
    } else if (att.detailError) {
      nodes.push(
        el("div", {
          className: "inline-error",
          text: `Mostrando resumen base. Detalle complementario no disponible: ${att.detailError}`,
        })
      );
    }

    // 2. Enmendación (if amended)
    if (att.enmendaciones.length) {
      const enItems = att.enmendaciones.map((en) =>
        el("div", { className: "item-row" }, [
          el("div", {
            className: "item-main",
            text: `Enmendada por ${en.funcionario || "funcionario"} ${en.fecha ? `(${en.fecha})` : ""}`,
          }),
          en.motivo && el("div", { className: "item-sub phi", text: `Motivo: ${en.motivo}` }),
          en.justificacion &&
            el("div", { className: "item-sub phi", text: `Justificación: ${en.justificacion}` }),
        ])
      );
      nodes.push(makeSection("Atención enmendada", enItems, { variant: "warning" }));
    }

    // 3. Anamnesis
    if (att.anamnesis.length) {
      const anamNodes = [];
      for (const a of att.anamnesis) {
        if (a.motivo) {
          anamNodes.push(
            el("div", { className: "motivo-box" }, [
              el("div", { className: "motivo-label", text: "Motivo de consulta" }),
              el("div", { className: "phi", text: a.motivo }),
            ])
          );
        }
        if (a.etapa) {
          anamNodes.push(el("div", { className: "badge badge-blue", text: a.etapa }));
        }
        if (a.historia) {
          anamNodes.push(el("p", { className: "clinical-prose phi", text: a.historia }));
        }
      }
      nodes.push(makeSection("Anamnesis / Evolución", anamNodes));
    }

    // 4. Diagnósticos
    if (att.diagnosticos.length) {
      const diagItems = att.diagnosticos.map((d) => {
        const dBadges = [];
        if (d.status) dBadges.push(el("span", { className: "badge badge-teal", text: d.status }));
        if (d.incidence) dBadges.push(el("span", { className: "badge badge-slate", text: d.incidence }));
        if (d.esAuge) dBadges.push(el("span", { className: "badge badge-blue", text: "GES" }));
        if (d.esENO) dBadges.push(el("span", { className: "badge badge-amber", text: "ENO" }));

        return el("li", { className: "item-row" }, [
          d.clasificacion &&
            el("div", { className: "item-main phi", text: d.clasificacion }),
          d.descripcion &&
            d.descripcion !== d.clasificacion &&
            el("div", { className: "item-sub phi", text: d.descripcion }),
          dBadges.length > 0 && el("div", { className: "item-badges" }, dBadges),
        ]);
      });
      nodes.push(makeSection("Diagnósticos", [el("ul", { className: "item-list" }, diagItems)]));
    }

    // 5. Indicaciones y Plan (Indicaciones generales + Ordenes internas + Ordenes atención)
    if (
      att.indicaciones.length ||
      att.ordenAtencionInterna.length ||
      att.ordenesAtencion.length
    ) {
      const indList = [];
      for (const ind of att.indicaciones) {
        indList.push(
          el("li", { className: "item-row" }, [
            el("div", { className: "item-main phi", text: ind.text }),
            ind.extra && el("div", { className: "item-sub phi", text: ind.extra }),
          ])
        );
      }
      for (const o of att.ordenAtencionInterna) {
        const timing = [
          o.cuantosDiasMas ? `Control en ${o.cuantosDiasMas} días` : "",
          o.fechaSugerida ? `Sugerido: ${o.fechaSugerida}` : "",
        ]
          .filter(Boolean)
          .join(" · ");
        indList.push(
          el("li", { className: "item-row" }, [
            el("div", {
              className: "item-main phi",
              text: `Orden de atención interna${o.motivo ? `: ${o.motivo}` : ""}`,
            }),
            timing && el("div", { className: "item-sub", text: timing }),
            o.prioridadAlta &&
              el("div", { className: "item-badges" }, [
                el("span", { className: "badge badge-red", text: "Prioridad alta" }),
              ]),
          ])
        );
      }
      for (const oa of att.ordenesAtencion) {
        indList.push(
          el("li", { className: "item-row" }, [
            el("div", { className: "item-main phi", text: oa.text }),
            oa.extra && el("div", { className: "item-sub phi", text: oa.extra }),
          ])
        );
      }
      nodes.push(
        makeSection("Indicaciones y controles", [el("ul", { className: "item-list" }, indList)])
      );
    }

    // 6. Prescripciones y Recetas
    if (
      att.prescripciones.length ||
      att.tratamientoPaciente.length ||
      att.recetas.length
    ) {
      const rxList = [];
      for (const p of att.prescripciones) {
        const rBadges = [];
        if (p.receta?.tipo) {
          rBadges.push(el("span", { className: "badge badge-teal", text: p.receta.tipo }));
        }
        if (p.receta?.estado) {
          rBadges.push(el("span", { className: "badge badge-slate", text: p.receta.estado }));
        }
        if (p.esExterna) {
          rBadges.push(el("span", { className: "badge badge-blue", text: "Externa" }));
        }
        if (p.receta?.esHearts) {
          rBadges.push(el("span", { className: "badge badge-red", text: "HEARTS" }));
        }
        if (p.suspendido) {
          rBadges.push(el("span", { className: "badge badge-red", text: "Suspendido" }));
        }

        rxList.push(
          el("li", { className: "item-row" }, [
            el("div", {
              className: `item-main phi ${p.suspendido ? "suspended" : ""}`.trim(),
              text: p.descripcion,
            }),
            p.observacion && el("div", { className: "item-sub phi", text: p.observacion }),
            rBadges.length > 0 && el("div", { className: "item-badges" }, rBadges),
          ])
        );
      }

      for (const tp of att.tratamientoPaciente) {
        rxList.push(
          el("li", { className: "item-row" }, [
            el("div", { className: "item-main phi", text: tp.text }),
            tp.extra && el("div", { className: "item-sub phi", text: tp.extra }),
            el("div", { className: "item-badges" }, [
              el("span", { className: "badge badge-slate", text: "Tratamiento paciente" }),
            ]),
          ])
        );
      }

      if (!att.prescripciones.length && att.recetas.length) {
        for (const r of att.recetas) {
          rxList.push(
            el("li", { className: "item-row" }, [
              el("div", {
                className: "item-main",
                text: `${r.tipo || "Receta"}${r.estado ? ` (${r.estado})` : ""}`,
              }),
              r.fechaProximoDespacho &&
                el("div", {
                  className: "item-sub",
                  text: `Próximo despacho: ${r.fechaProximoDespacho}`,
                }),
            ])
          );
        }
      }

      nodes.push(
        makeSection("Recetas y prescripciones", [el("ul", { className: "item-list" }, rxList)])
      );
    }

    // 7. Exámenes y Pruebas Diagnósticas
    if (
      att.examenesSolicitados.length ||
      att.ordenesLaboratorio.length ||
      att.pruebasDiagnosticas.length
    ) {
      const exList = [];
      for (const ex of att.examenesSolicitados) {
        exList.push(
          el("li", { className: "item-row" }, [
            el("div", { className: "item-main phi", text: ex.text }),
            ex.extra && el("div", { className: "item-sub phi", text: ex.extra }),
          ])
        );
      }
      for (const lab of att.ordenesLaboratorio) {
        exList.push(
          el("li", { className: "item-row" }, [
            el("div", { className: "item-main phi", text: lab }),
          ])
        );
      }
      for (const pd of att.pruebasDiagnosticas) {
        exList.push(
          el("li", { className: "item-row" }, [
            el("div", { className: "item-main phi", text: pd.descripcion }),
            pd.estado &&
              el("div", { className: "item-badges" }, [
                el("span", { className: "badge badge-slate", text: pd.estado }),
              ]),
          ])
        );
      }
      nodes.push(
        makeSection("Exámenes y pruebas diagnósticas", [
          el("ul", { className: "item-list" }, exList),
        ])
      );
    }

    // 8. Derivaciones / Interconsultas
    if (att.especialidadesDerivadas.length) {
      const dList = att.especialidadesDerivadas.map((d) =>
        el("li", { className: "item-row" }, [
          el("div", { className: "item-main phi", text: d.descripcion }),
          d.tieneContrarreferencias &&
            el("div", { className: "item-badges" }, [
              el("span", { className: "badge badge-blue", text: "Con contrarreferencia" }),
            ]),
        ])
      );
      nodes.push(
        makeSection("Derivaciones / Interconsultas", [
          el("ul", { className: "item-list" }, dList),
        ])
      );
    }

    // 9. Examen Físico
    if (att.examenesFisicos.length) {
      const efList = att.examenesFisicos.map((ef) =>
        el("li", { className: "item-row" }, [
          el("div", { className: "item-main phi", text: ef.text }),
          ef.extra && el("div", { className: "item-sub phi", text: ef.extra }),
        ])
      );
      nodes.push(
        makeSection("Examen físico", [el("ul", { className: "item-list" }, efList)])
      );
    }

    // 10. Urgencia: Categorización & Evolución
    if (att.categorizacionUrgencia.length || att.evolucionUrgencia.length) {
      const uNodes = [];
      for (const cat of att.categorizacionUrgencia) {
        uNodes.push(
          el("div", { className: "item-row" }, [
            el("div", { className: "item-badges" }, [
              el("span", { className: "badge badge-red", text: cat.nivel }),
              cat.fecha && el("span", { className: "badge badge-slate", text: cat.fecha }),
            ]),
            cat.motivo && el("div", { className: "item-main phi", text: cat.motivo }),
            cat.funcionario && el("div", { className: "item-sub", text: cat.funcionario }),
          ])
        );
      }
      for (const ev of att.evolucionUrgencia) {
        uNodes.push(
          el("div", { className: "item-row" }, [
            el("div", {
              className: "item-sub",
              text: [ev.fecha, ev.funcionario].filter(Boolean).join(" · "),
            }),
            el("p", { className: "clinical-prose phi", text: ev.texto }),
          ])
        );
      }
      nodes.push(makeSection("Urgencia (Categorización / Evolución)", uNodes));
    }

    // 11. Observación post-cierre & Grupal
    if (att.observacionPostCierre) {
      nodes.push(
        makeSection("Observación post-cierre", [
          att.fechaPostCierre &&
            el("div", { className: "item-sub", text: att.fechaPostCierre }),
          el("p", { className: "clinical-prose phi", text: att.observacionPostCierre }),
        ])
      );
    }
    if (att.observacionGrupal) {
      nodes.push(
        makeSection("Observación grupal", [
          el("p", { className: "clinical-prose phi", text: att.observacionGrupal }),
        ])
      );
    }

    // 12. Licencias médicas
    if (att.licencias.length) {
      nodes.push(
        makeSection("Licencias médicas", [
          el(
            "ul",
            { className: "item-list" },
            att.licencias.map((l) =>
              el("li", { className: "item-row" }, [
                el("div", { className: "item-main phi", text: l }),
              ])
            )
          ),
        ])
      );
    }

    // 13. Formularios clínicos realizados
    if (att.formulariosRealizados.length) {
      const formNodes = att.formulariosRealizados.map((f) =>
        el("div", { className: "form-block" }, [
          el("div", { className: "form-title", text: f.nombre }),
          f.fechas && el("div", { className: "form-dates", text: f.fechas }),
          ...renderFormSubcats(f.secciones),
        ])
      );
      nodes.push(
        makeSection(
          `Formularios clínicos (${att.formulariosRealizados.length})`,
          formNodes,
          { collapsible: true, open: true }
        )
      );
    }

    // 14. Actividades
    if (att.actividades.length) {
      const actItems = att.actividades.map((a) =>
        el("li", { className: "item-row" }, [
          el("div", {
            className: "item-main",
            text: `${a.cantidad > 1 ? `${a.cantidad}× ` : ""}${a.descripcion}`,
          }),
          a.detalle.length > 0 &&
            el("div", { className: "item-sub phi", text: a.detalle.join(" · ") }),
        ])
      );
      nodes.push(
        makeSection("Actividades registradas", [
          el("ul", { className: "item-list" }, actItems),
        ], { collapsible: true, open: false })
      );
    }

    // 15. Antecedentes registrados en la atención
    if (C.hasAnyAntecedentes(att.antecedentes)) {
      const antBlocks = [];
      const addAntGroup = (label, items, isDanger = false) => {
        if (!items || !items.length) return;
        antBlocks.push(
          el("div", {}, [
            el("div", {
              className: `sub-heading ${isDanger ? "danger" : ""}`.trim(),
              text: label,
            }),
            el(
              "ul",
              { className: "item-list" },
              items.map((it) =>
                el("li", { className: "item-row" }, [
                  el("div", {
                    className: "item-main phi",
                    text: [it.fecha, it.text].filter(Boolean).join(" · "),
                  }),
                  it.extra && el("div", { className: "item-sub phi", text: it.extra }),
                ])
              )
            ),
          ])
        );
      };

      addAntGroup("Alergias", att.antecedentes.alergias, true);
      addAntGroup("Antecedentes médicos", att.antecedentes.medicos);
      addAntGroup("Antecedentes quirúrgicos", att.antecedentes.quirurgicos);
      addAntGroup("Antecedentes familiares", att.antecedentes.familiares);
      addAntGroup("Hábitos", att.antecedentes.habitos);
      addAntGroup("Factores de riesgo", att.antecedentes.factoresRiesgo);
      addAntGroup("Acuerdos", att.antecedentes.acuerdos);

      nodes.push(
        makeSection("Antecedentes registrados", antBlocks, {
          collapsible: true,
          open: att.antecedentes.alergias.length > 0,
        })
      );
    }

    // Fallback if encounter has minimal content
    if (
      !att.anamnesis.length &&
      !att.diagnosticos.length &&
      !att.prescripciones.length &&
      !att.indicaciones.length &&
      !att.examenesSolicitados.length &&
      !att.formulariosRealizados.length &&
      !att.detailLoading
    ) {
      nodes.push(
        el("div", {
          className: "list-empty",
          text: "Esta atención no tiene texto clínico adicional registrado.",
        })
      );
    }

    const isSameAttention = lastRenderedDetailId === att.id;
    const savedScrollTop = isSameAttention ? dom.detailBody.scrollTop : 0;
    lastRenderedDetailId = att.id;
    dom.detailBody.replaceChildren(...nodes);
    dom.detailBody.scrollTop = savedScrollTop;
  }

  function stepSelection(delta) {
    const visible = getVisibleAttentions();
    if (!visible.length) return;
    const currentId = getDisplayedAttentionId();
    const idx = visible.findIndex((a) => a.id === currentId);
    let nextIdx = idx === -1 ? 0 : idx + delta;
    nextIdx = Math.max(0, Math.min(visible.length - 1, nextIdx));
    const nextAtt = visible[nextIdx];
    if (!nextAtt) return;
    state.pinnedId = nextAtt.id;
    state.previewedId = null;
    updateListSelectionClasses();
    renderDetail();
    ensureAttentionDetail(nextAtt);
    const card = dom.attentionList.querySelector(`.att-card[data-id="${nextAtt.id}"]`);
    if (card) card.scrollIntoView({ block: "nearest" });
  }

  function bindEvents() {
    dom.btnHoverToggle.addEventListener("click", () => {
      state.hoverPreviewEnabled = !state.hoverPreviewEnabled;
      if (!state.hoverPreviewEnabled && state.pinnedId == null) {
        state.previewedId = null;
        renderDetail();
      }
      savePreferences();
      updateHeaderUI();
      showToast(
        state.hoverPreviewEnabled
          ? "Vista previa al pasar el cursor activada"
          : "Vista previa hover desactivada (solo clic)"
      );
    });

    dom.btnPrivacy.addEventListener("click", () => {
      state.privacyMode = !state.privacyMode;
      updateHeaderUI();
      if (!state.privacyMode) resetInactivityTimer();
    });

    dom.btnDisablePrivacy.addEventListener("click", () => {
      state.privacyMode = false;
      updateHeaderUI();
      resetInactivityTimer();
    });

    dom.btnRefresh.addEventListener("click", () => {
      if (!state.session?.loggedIn) {
        initializeConnection();
        return;
      }
      if (state.mode === "patientHistory") {
        loadPatientHistory();
      } else {
        loadMyAttentions();
      }
    });

    dom.btnOpenEloisa.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "ELOISA_OPEN_OR_FOCUS_TAB" }).catch(() => {});
    });

    dom.btnRetryConnect.addEventListener("click", () => {
      initializeConnection();
    });

    // Active patient quick-filter bar
    dom.btnFilterActivePatient.addEventListener("click", () => {
      const ap = state.activePatientOnScreen;
      if (!ap) return;
      const q = ap.rutRaw ? C.formatRut(ap.rutRaw) : ap.name;
      state.searchQuery = q;
      dom.searchInput.value = q;
      dom.btnClearSearch.classList.toggle("hidden", !q);
      renderList();
      const first = getVisibleAttentions()[0];
      if (first) {
        state.pinnedId = first.id;
        state.previewedId = null;
        updateListSelectionClasses();
        renderDetail();
        ensureAttentionDetail(first);
      }
    });

    dom.btnDismissActivePatient.addEventListener("click", () => {
      state.activePatientDismissed = true;
      updateHeaderUI();
    });

    // Drill-down controls
    dom.btnBackToMine.addEventListener("click", () => {
      state.mode = "mine";
      state.patientContext = null;
      state.patientAttentions = [];
      state.searchQuery = "";
      dom.searchInput.value = "";
      dom.btnClearSearch.classList.add("hidden");
      state.readerExpanded = false;
      updateHeaderUI();
      renderList();
      renderDetail();
    });

    dom.btnHistoryOnlyMine.addEventListener("click", () => {
      state.patientHistoryOnlyMine = !state.patientHistoryOnlyMine;
      updateHeaderUI();
      renderList();
    });

    dom.selectPatientRange.addEventListener("change", () => {
      state.patientHistoryRangeDays = Number(dom.selectPatientRange.value) || 365;
      loadPatientHistory();
    });

    // Search
    dom.searchInput.addEventListener("input", () => {
      state.searchQuery = dom.searchInput.value;
      dom.btnClearSearch.classList.toggle("hidden", !state.searchQuery);
      renderList();
    });

    dom.btnClearSearch.addEventListener("click", () => {
      state.searchQuery = "";
      dom.searchInput.value = "";
      dom.btnClearSearch.classList.add("hidden");
      renderList();
      dom.searchInput.focus();
    });

    // Date presets
    dom.datePresetsRow.addEventListener("click", (e) => {
      const btn = e.target.closest(".preset-pill");
      if (!btn) return;
      if (btn.dataset.custom) {
        dom.customDateRow.classList.toggle("hidden");
        return;
      }
      const days = Number(btn.dataset.days);
      state.datePresetDays = days;
      dom.customDateRow.classList.add("hidden");
      savePreferences();
      updateHeaderUI();
      loadMyAttentions();
    });

    dom.btnApplyDates.addEventListener("click", () => {
      const fromVal = dom.inputFromDate.value;
      const toVal = dom.inputToDate.value;
      if (!fromVal || !toVal) {
        showToast("Selecciona fecha de inicio y término");
        return;
      }
      if (fromVal > toVal) {
        showToast("La fecha inicial no puede ser mayor a la final");
        return;
      }
      state.datePresetDays = -1;
      state.customFrom = fromVal;
      state.customTo = toVal;
      updateHeaderUI();
      loadMyAttentions();
    });

    // View mode
    dom.btnViewChrono.addEventListener("click", () => {
      state.viewMode = "chrono";
      savePreferences();
      updateHeaderUI();
      renderList();
    });

    dom.btnViewPatients.addEventListener("click", () => {
      state.viewMode = "patients";
      savePreferences();
      updateHeaderUI();
      renderList();
    });

    dom.btnFilterAnamnesis.addEventListener("click", () => {
      state.onlyWithAnamnesis = !state.onlyWithAnamnesis;
      updateHeaderUI();
      renderList();
    });

    // Reader controls
    dom.btnUnpin.addEventListener("click", () => {
      state.pinnedId = null;
      updateListSelectionClasses();
      renderDetail();
    });

    dom.btnPrevAtt.addEventListener("click", () => stepSelection(-1));
    dom.btnNextAtt.addEventListener("click", () => stepSelection(1));

    dom.btnToggleExpand.addEventListener("click", () => {
      state.readerExpanded = !state.readerExpanded;
      updateHeaderUI();
    });

    // Resizable divider drag
    let isDragging = false;
    dom.splitHandle.addEventListener("pointerdown", (e) => {
      isDragging = true;
      dom.splitHandle.classList.add("dragging");
      dom.splitHandle.setPointerCapture(e.pointerId);
    });

    dom.splitHandle.addEventListener("pointermove", (e) => {
      if (!isDragging) return;
      const rect = dom.workspace.getBoundingClientRect();
      const isWide = window.innerWidth >= 760;
      const ratio = isWide
        ? (e.clientX - rect.left) / Math.max(1, rect.width)
        : (e.clientY - rect.top) / Math.max(1, rect.height);
      state.splitRatio = Math.max(0.2, Math.min(0.76, ratio));
      applySplitRatio();
    });

    const endDrag = () => {
      if (!isDragging) return;
      isDragging = false;
      dom.splitHandle.classList.remove("dragging");
      savePreferences();
    };
    dom.splitHandle.addEventListener("pointerup", endDrag);
    dom.splitHandle.addEventListener("pointercancel", endDrag);

    window.addEventListener("resize", applySplitRatio);

    // Keyboard shortcuts for clinical speed
    document.addEventListener("keydown", (e) => {
      const tag = (e.target && e.target.tagName) || "";
      const isTyping = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

      if (e.key === "/" && !isTyping) {
        e.preventDefault();
        dom.searchInput.focus();
        dom.searchInput.select();
        return;
      }

      if (e.key === "Escape") {
        if (state.privacyMode) {
          state.privacyMode = false;
          updateHeaderUI();
          return;
        }
        if (state.readerExpanded) {
          state.readerExpanded = false;
          updateHeaderUI();
          return;
        }
        if (state.pinnedId != null) {
          state.pinnedId = null;
          updateListSelectionClasses();
          renderDetail();
          return;
        }
      }

      if (!isTyping && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        stepSelection(e.key === "ArrowDown" ? 1 : -1);
      }
    });

    // Listen to live Eloísa login/logout broadcasts from content.js
    chrome.runtime.onMessage.addListener((message) => {
      if (!message || message.type !== "ELOISA_SESSION_BROADCAST") return;
      const s = message.session;
      if (s && s.loggedIn) {
        const wasLoggedOut = !state.session?.loggedIn;
        const userChanged =
          state.session &&
          (state.session.fnpId !== s.fnpId || state.session.nodeId !== s.nodeId);
        state.session = s;
        if (wasLoggedOut || userChanged) {
          clearClinicalMemory();
          state.session = s;
          showWorkspace();
          updateHeaderUI();
          loadMyAttentions();
        }
      } else {
        handleSessionLost("Cerraste sesión en Eloísa. Se limpiaron los datos clínicos de pantalla.");
      }
    });
  }

  async function syncActivePatientOnce() {
    if (
      document.visibilityState !== "visible" ||
      !state.session?.loggedIn ||
      state.mode !== "mine"
    ) {
      return;
    }
    try {
      const res = await callEloisaBridge({ action: "GET_ACTIVE_PATIENT" });
      if (res && res.ok) {
        const prevKey = `${state.activePatientOnScreen?.rutRaw || ""}|${
          state.activePatientOnScreen?.name || ""
        }`;
        const nextAp = res.activePatient || null;
        const nextKey = `${nextAp?.rutRaw || ""}|${nextAp?.name || ""}`;
        if (nextKey !== prevKey) {
          state.activePatientOnScreen = nextAp;
          state.activePatientDismissed = false;
          updateHeaderUI();
        }
      }
    } catch {
      // Non-critical background sync
    }
  }

  function startActivePatientSync() {
    clearInterval(activePatientPollTimer);
    activePatientPollTimer = setInterval(syncActivePatientOnce, 8000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        syncActivePatientOnce();
      }
    });
    window.addEventListener("focus", syncActivePatientOnce);
  }

  function resetInactivityTimer() {
    clearTimeout(inactivityTimer);
    if (!state.session?.loggedIn || state.privacyMode) return;
    inactivityTimer = setTimeout(() => {
      if (state.session?.loggedIn && !state.privacyMode) {
        state.privacyMode = true;
        updateHeaderUI();
      }
    }, INACTIVITY_PRIVACY_MS);
  }

  function setupAutoPrivacy() {
    let lastTouch = 0;
    const onActivity = () => {
      const now = Date.now();
      if (now - lastTouch < 2000) return;
      lastTouch = now;
      resetInactivityTimer();
    };
    for (const evt of ["pointerdown", "keydown", "wheel", "mousemove"]) {
      document.addEventListener(evt, onActivity, { passive: true });
    }
    resetInactivityTimer();
  }

  async function boot() {
    await loadPreferences();
    bindEvents();
    setupAutoPrivacy();
    updateHeaderUI();
    await initializeConnection();
    startActivePatientSync();
  }

  boot();
})();
