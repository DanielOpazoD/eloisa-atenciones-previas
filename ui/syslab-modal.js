import { el, createFocusRestorer } from "./dom.js";
import { computeChileanRutDv, formatRut, normalizeRut } from "../lib/clinical/formatters.js";

function getRutBody(raw) {
  if (!/^[\d.\s]+-?[0-9kK]$/.test(String(raw || "").trim())) return "";
  const normalized = normalizeRut(raw);
  const body = normalized.slice(0, -1);
  return /^\d{5,9}$/.test(body) && computeChileanRutDv(body) === normalized.slice(-1) ? body : "";
}

export function createSyslabModal({ modalEl, callSyslab, requestPermission, openPdfBytes }) {
  const focus = createFocusRestorer();
  let patient = null;
  let body = null;
  let status = null;
  let revision = 0;
  let busy = false;
  let mode = "checking";
  let error = "";
  let exams = null;
  let report = null;

  function close() {
    if (!patient) return;
    revision += 1;
    patient = body = status = exams = report = null;
    modalEl.classList.add("hidden");
    modalEl.replaceChildren();
    focus.restore();
  }

  function closeIfPatientChanged(attentionId) {
    if (!patient || patient.attentionId === attentionId) return false;
    close();
    return true;
  }

  async function run(request, onSuccess) {
    if (!patient || busy) return;
    const current = revision;
    busy = true;
    error = "";
    render();
    try {
      const result = await request();
      if (current !== revision) return;
      if (result?.ok) {
        onSuccess(result);
      } else {
        if (result?.needsPermission || result?.needsToken) {
          mode = result.needsPermission ? "permission" : "token";
          exams = report = null;
        }
        error = result?.error || "No se pudo completar la consulta a SYSLAB.";
      }
    } catch {
      if (current === revision) error = "No se pudo completar la consulta a SYSLAB.";
    } finally {
      if (current === revision) {
        busy = false;
        render();
      }
    }
  }

  function button(text, onClick) {
    return el("button", { type: "button", className: "mmrad-act-btn", text, onClick });
  }

  function tokenForm() {
    const input = el("input", {
      id: "syslabExtensionToken", className: "mmrad-filter-input",
      type: "password", autocomplete: "off", autocapitalize: "none", spellcheck: "false",
      required: true, minlength: 32, maxlength: 512,
    });
    return el("form", {
      className: "order-card",
      method: "post",
      onSubmit: (event) => {
        event.preventDefault();
        const token = /** @type {HTMLInputElement} */ (input).value.trim();
        /** @type {HTMLInputElement} */ (input).value = "";
        void run(() => callSyslab("saveToken", { token }), () => { mode = "ready"; });
      },
    }, [
      el("label", { for: "syslabExtensionToken", text: "Clave de extensión SYSLAB" }),
      input,
      el("button", { type: "submit", className: "mmrad-act-btn is-primary", text: "Verificar y guardar" }),
    ]);
  }

  function examCard(exam) {
    const title = [exam.date, exam.time].filter(Boolean).join(" · ");
    const content = [
      el("strong", { text: title || "Orden SYSLAB" }),
      el("p", { className: "phi", text: exam.exams.join(" · ") }),
      el("div", { className: "mmrad-exam-actions" }, [
        button("Ver resultados", () => {
          report = null;
          void run(() => callSyslab("details", { links: [exam.link] }), (result) => {
            report = {
              link: exam.link,
              pending: result.omittedUrls.includes(exam.link),
              findings: result.data.find((item) => item.url === exam.link)?.findings || [],
            };
          });
        }),
        button("Abrir PDF", () => void run(() => callSyslab("pdf", { link: exam.link }), (result) => {
          const bytes = Uint8Array.from(atob(result.base64), (value) => value.charCodeAt(0));
          openPdfBytes({ bytes, title: "Informe SYSLAB", fileName: "informe_syslab.pdf" });
        })),
      ]),
    ];
    if (report?.link === exam.link) {
      content.push(report.findings.length
        ? el("ul", { className: "mmrad-report-box phi", "aria-label": "Resultados SYSLAB" },
          report.findings.map((item) => el("li", {
            text: [item.section, item.analysis, [item.result, item.unit].filter(Boolean).join(" "),
              item.refValue ? "Referencia " + item.refValue : ""].filter(Boolean).join(" · "),
          })))
        : el("p", { text: report.pending ? "Informe pendiente de validación." : "Sin resultados estructurados. Revisa el PDF." }));
    }
    return el("article", { className: "order-card" }, content);
  }

  function render() {
    if (!body || !patient) return;
    status.className = error ? "inline-error" : "";
    status.textContent = busy ? "Consultando SYSLAB…" : error;
    const nodes = [];
    if (!patient.rut) {
      nodes.push(el("p", { text: "La atención no tiene un RUT con dígito verificador válido." }));
    } else if (!busy && mode === "permission") {
      nodes.push(button("Autorizar acceso a SYSLAB", () => void run(
        () => requestPermission().then((granted) => granted
          ? callSyslab("status")
          : { ok: false, needsPermission: true, error: "No se concedió el permiso de Chrome." }),
        () => { mode = "ready"; }
      )));
    } else if (!busy && mode === "token") {
      nodes.push(tokenForm());
    } else if (!busy && mode === "ready") {
      nodes.push(el("div", { className: "mmrad-exam-actions" }, [
        button(exams ? "Actualizar órdenes" : "Consultar órdenes", () => {
          exams = report = null;
          void run(() => callSyslab("search", { rut: patient.rut }), (result) => { exams = result.data; });
        }),
        button("Olvidar clave", () => void run(() => callSyslab("clearToken"), () => {
          mode = "token";
          exams = report = null;
        })),
      ]));
      if (exams?.length) nodes.push(...exams.map(examCard));
      else if (exams) nodes.push(el("p", { text: "No se encontraron órdenes en SYSLAB." }));
    } else if (!busy && error) {
      nodes.push(button("Reintentar", checkStatus));
    }
    body.replaceChildren(...nodes);
  }

  function checkStatus() {
    void run(() => callSyslab("status"), () => { mode = "ready"; });
  }

  function open(att) {
    if (!modalEl || !att) return;
    if (!patient) focus.capture();
    revision += 1;
    busy = false;
    mode = "checking";
    error = "";
    exams = report = null;
    const rawRut = att.rutRaw || att.rutFormatted;
    patient = { attentionId: att.id, rut: getRutBody(rawRut) };
    const closeButton = el("button", {
      className: "pdf-btn back-nav-btn", type: "button", text: "← Volver", onClick: close,
    });
    body = el("div", { className: "syslab-content" });
    status = el("div", { role: "status" });
    modalEl.replaceChildren(el("div", { className: "order-modal-bar" }, [
      closeButton,
      el("span", { className: "order-modal-title", text: "Resultados SYSLAB" }),
      el("span", { className: "order-modal-patient phi",
        text: [att.patientName, patient.rut ? formatRut(rawRut) : ""].filter(Boolean).join(" · ") }),
    ]), el("div", { className: "order-modal-body" }, [status, body]));
    modalEl.classList.remove("hidden");
    closeButton.focus();
    if (patient.rut) checkStatus();
    else render();
  }

  return { open, close, closeIfPatientChanged, isOpen: () => Boolean(patient) };
}
