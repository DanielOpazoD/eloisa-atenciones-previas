import { formatInputDate, formatRut } from "../lib/clinical/formatters.js";
import { createFocusRestorer, el } from "./dom.js";
import { PDF_BUNDLE_MAX_DOCS } from "./pdf-bundle.js";
import {
  EXALAB_HOME_URL,
  checkExalabSession,
  exalabErrorMessage,
  exalabRut,
  fetchExalabPdf,
  searchExalab,
  validExalabDate,
} from "./exalab-client.js";

export function createExalabModal({
  modalEl,
  requestPermission,
  openExternalUrl,
  openPdfBytes,
  openMergedPdf = /** @type {((opts: any) => any) | null} */ (null),
  client = null,
}) {
  const exalabClient = {
    checkExalabSession,
    searchExalab,
    fetchExalabPdf,
    ...(client || {}),
  };
  const focus = createFocusRestorer();
  const closeButton = modalEl.querySelector("button[data-exalab-close]");
  const portalButton = modalEl.querySelector("button[data-exalab-portal]");
  const checkButton = modalEl.querySelector("button[data-exalab-check]");
  const bundleButton = modalEl.querySelector("button[data-exalab-bundle]");
  const bundleLabel = modalEl.querySelector("[data-exalab-bundle-label]");
  const patientLabel = modalEl.querySelector("[data-exalab-patient]");
  const form = modalEl.querySelector("form");
  const fromInput = form.querySelector("input[name=from]");
  const toInput = form.querySelector("input[name=to]");
  const submit = form.querySelector("button[type=submit]");
  const status = modalEl.querySelector("[role=status]");
  const results = modalEl.querySelector("ul");
  /** @type {{ id: unknown, rut: string, lifetime: AbortController } | null} */
  let selection = null;
  let busy = false;
  /** @type {any[]} */
  let listedFolios = [];

  const patientRut = (att) => exalabRut(att?.rutRaw || att?.rutFormatted);
  const say = (text, isError = false) => {
    status.classList.toggle("exalab-error", isError);
    status.textContent = text;
  };

  function syncControls() {
    fromInput.disabled = busy;
    toInput.disabled = busy;
    submit.disabled = busy || !selection?.rut;
    checkButton.disabled = busy;
    if (bundleButton) {
      const joinable = typeof openMergedPdf === "function" && listedFolios.length >= 2;
      bundleButton.classList.toggle("hidden", !joinable);
      bundleButton.disabled = busy;
      if (bundleLabel) {
        bundleLabel.textContent = `PDF unido (${Math.min(listedFolios.length, PDF_BUNDLE_MAX_DOCS)})`;
      }
    }
    for (const button of results.querySelectorAll("button")) {
      button.setAttribute("aria-disabled", String(busy));
    }
  }

  function close() {
    if (!selection) return;
    selection.lifetime.abort();
    selection = null;
    busy = false;
    modalEl.classList.add("hidden");
    patientLabel.textContent = "";
    results.replaceChildren();
    listedFolios = [];
    syncControls();
    toInput.removeAttribute("aria-invalid");
    say("");
    focus.restore();
  }

  /** @param {any} [att] */
  function open(att = null) {
    close();
    focus.capture();
    selection = { id: att?.id, rut: patientRut(att), lifetime: new AbortController() };
    form.closest("search").classList.toggle("hidden", !att);
    const today = new Date();
    const from = new Date(today);
    from.setFullYear(from.getFullYear() - 1);
    if (from.getMonth() !== today.getMonth()) from.setDate(0);
    fromInput.value = formatInputDate(from);
    toInput.value = formatInputDate(today);
    patientLabel.textContent = [att?.patientName, selection.rut && formatRut(selection.rut)].filter(Boolean).join(" · ");
    const invalidPatient = Boolean(att && !selection.rut);
    say(invalidPatient ? "La atención requiere un RUT válido para consultar Exalab." : "", invalidPatient);
    syncControls();
    modalEl.classList.remove("hidden");
    closeButton.focus();
  }

  function closeIfAttentionChanged(att) {
    if (selection?.id == null || (selection.id === att?.id && selection.rut === patientRut(att))) return false;
    close();
    return true;
  }

  async function openReport(exam) {
    if (busy || !selection) return;
    const active = selection;
    busy = true;
    syncControls();
    say("Abriendo el PDF original…");
    try {
      const bytes = await exalabClient.fetchExalabPdf({ exam, rut: active.rut, signal: active.lifetime.signal });
      if (selection !== active) return;
      openPdfBytes({
        bytes,
        title: `Exalab · Folio ${exam.id}`,
        fileName: `Exalab_${exam.date}_${exam.id}.pdf`,
      });
      say("");
    } catch (error) {
      if (selection === active) say(exalabErrorMessage(error), true);
    } finally {
      if (selection === active) {
        busy = false;
        syncControls();
      }
    }
  }

  /**
   * Joins the original PDFs of the listed folios into one document. Each folio goes
   * through the same `fetchExalabPdf` as "Ver PDF", so its patient-identity check
   * still runs per report; a folio that fails it is left out and named in the index.
   */
  function openJoinedReports() {
    if (busy || !selection || typeof openMergedPdf !== "function") return;
    const active = selection;
    const folios = listedFolios.slice(0, PDF_BUNDLE_MAX_DOCS);
    if (folios.length < 2) return;
    openMergedPdf({
      title: `Exalab · ${folios.length} folios`,
      fileName: `Exalab_${folios.length}_folios.pdf`,
      loadingMessage: "Preparando los PDF originales de Exalab…",
      emptyMessage: "No hay folios de Exalab para unir.",
      items: folios.map((exam) => ({
        label: `Folio ${exam.id}`,
        detail: [exam.date.split("-").reverse().join("-"), exam.laboratory].filter(Boolean).join(" · "),
        load: async () => {
          try {
            return await exalabClient.fetchExalabPdf({ exam, rut: active.rut, signal: active.lifetime.signal });
          } catch (error) {
            throw new Error(exalabErrorMessage(error));
          }
        },
      })),
    });
  }

  function showFolios(folios) {
    listedFolios = Array.isArray(folios) ? folios : [];
    const rows = document.createDocumentFragment();
    for (const exam of folios) {
      const date = exam.date.split("-").reverse().join("-");
      rows.append(el("li", { className: "exalab-folio" }, [
        el("div", { className: "exalab-folio-info" }, [
          el("strong", { text: `Folio ${exam.id}` }),
          el("span", { className: "exalab-folio-meta", text: [date, exam.time, exam.laboratory].filter(Boolean).join(" · ") }),
          exam.exams && el("span", { className: "exalab-folio-exams", text: exam.exams }),
        ]),
        el("button", {
          className: "pdf-btn",
          type: "button",
          text: "Ver PDF",
          "aria-label": `Ver PDF del folio ${exam.id}`,
          onClick: () => openReport(exam),
        }),
      ]));
    }
    results.replaceChildren(rows);
    say(folios.length === 0 ? "Sin folios de Exalab en el período seleccionado."
      : folios.length === 1 ? "1 folio encontrado." : `${folios.length} folios encontrados.`);
  }

  function runSearch(event) {
    event.preventDefault();
    if (busy || !selection?.rut) return;
    const from = fromInput.value;
    const to = toInput.value;
    results.replaceChildren();
    listedFolios = [];
    if (!validExalabDate(from) || !validExalabDate(to) || from > to) {
      say("La fecha Hasta debe ser igual o posterior a Desde.", true);
      toInput.setAttribute("aria-invalid", "true");
      toInput.focus();
      return;
    }
    return runPortalOperation("Consultando folios en Exalab…", async (active) => {
      const folios = await exalabClient.searchExalab({ rut: active.rut, from, to, signal: active.lifetime.signal });
      if (selection === active) showFolios(folios);
    });
  }

  async function runPortalOperation(message, action) {
    const active = selection;
    if (busy || !active) return;
    busy = true;
    syncControls();
    say(message);
    try {
      // Request within the submit gesture; Chrome can prompt on the first visit.
      const allowed = await requestPermission();
      if (selection !== active) return;
      if (!allowed) {
        say("Autoriza el acceso a Exalab en Chrome para continuar.", true);
        return;
      }
      await action(active);
    } catch (error) {
      if (selection === active) say(exalabErrorMessage(error), true);
    } finally {
      if (selection === active) {
        busy = false;
        syncControls();
      }
    }
  }

  form.addEventListener("input", () => {
    results.replaceChildren();
    listedFolios = [];
    syncControls();
    toInput.removeAttribute("aria-invalid");
    say("");
  });
  form.addEventListener("submit", runSearch);
  closeButton.addEventListener("click", close);
  portalButton.addEventListener("click", () => openExternalUrl(EXALAB_HOME_URL));
  if (bundleButton) bundleButton.addEventListener("click", openJoinedReports);
  checkButton.addEventListener("click", () => runPortalOperation("Comprobando sesión en Exalab…", async (active) => {
    await exalabClient.checkExalabSession();
    if (selection === active) say("Sesión de Exalab activa en este perfil de Chrome.");
  }));
  modalEl.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    const controls = [...modalEl.querySelectorAll("button:not(:disabled), input:not(:disabled)")]
      .filter((control) => !control.closest(".hidden"));
    const first = controls[0];
    const last = controls.at(-1);
    const active = document.activeElement;
    const wrap = event.shiftKey ? active === first : active === last;
    if (wrap) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  });

  return { open, close, closeIfAttentionChanged, isOpen: () => selection !== null };
}
