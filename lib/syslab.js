/**
 * Fixed-origin SYSLAB transport for the MV3 service worker.
 * References from the bridge are opaque values, never request destinations.
 */
((root) => {
  const { SYSLAB_ORIGIN } =
    typeof module === "object" && module.exports
      ? require("./rayen-contracts.js")
      : root.EloisaContracts;
  const MAX_PDF_BYTES = 4 * 1024 * 1024;
  const TIMEOUT_MS = 28_000; // Respond before Chrome's 30-second fetch limit for workers.
  const isReference = (value) =>
    typeof value === "string" && value.length <= 4096 &&
    /^hhr-syslab-remote:\/\/report\/[A-Za-z0-9_-]+$/.test(value);
  const invalid = () => ({ ok: false, error: "Solicitud SYSLAB no válida." });
  const badResponse = () => ({ ok: false, error: "El puente SYSLAB devolvió una respuesta inesperada." });

  async function readPdf(response) {
    if (Number(response.headers.get("Content-Length")) > MAX_PDF_BYTES || !response.body) {
      return null;
    }
    const reader = response.body.getReader();
    let total = 0;
    let binary = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > MAX_PDF_BYTES) {
          await reader.cancel();
          return null;
        }
        for (let offset = 0; offset < value.length; offset += 0x8000) {
          binary += String.fromCharCode(...value.subarray(offset, offset + 0x8000));
        }
      }
    } finally {
      reader.releaseLock();
    }
    return binary.startsWith("%PDF-") ? btoa(binary) : null;
  }

  async function requestSyslab({ action, payload, token, fetchImpl }) {
    const url = new URL("/health", SYSLAB_ORIGIN);
    const pdf = action === "pdf";
    const headers = {
      Authorization: "Bearer " + token,
      Accept: pdf ? "application/pdf" : "application/json",
      "ngrok-skip-browser-warning": "true",
    };
    let body;
    if (action === "search") {
      if (typeof payload.rut !== "string" || !/^\d{5,9}$/.test(payload.rut)) return invalid();
      url.pathname = "/api/exams";
      url.searchParams.set("rut", payload.rut);
    } else if (action === "details") {
      const { links } = payload;
      if (!Array.isArray(links) || links.length < 1 || links.length > 3 ||
          links.some((link) => !isReference(link)) || new Set(links).size !== links.length) {
        return invalid();
      }
      url.pathname = "/api/exams/details";
      headers["Content-Type"] = "application/json";
      body = JSON.stringify({ links });
    } else if (pdf) {
      if (!isReference(payload.link)) return invalid();
      url.pathname = "/api/exams/pdf";
      url.searchParams.set("link", payload.link);
    } else if (action !== "health") {
      return invalid();
    }

    try {
      const response = await fetchImpl(url.href, {
        method: body ? "POST" : "GET",
        headers,
        body,
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status === 401) {
        return { ok: false, needsToken: true, error: "La clave de SYSLAB no es válida o fue revocada." };
      }
      if (!response.ok) {
        return { ok: false, error: "SYSLAB no pudo completar la consulta. Reintenta o actualiza la búsqueda." };
      }
      const type = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
      if (pdf) {
        if (type !== "application/pdf") return badResponse();
        const base64 = await readPdf(response);
        return base64 ? { ok: true, base64 } : badResponse();
      }
      if (type !== "application/json") return badResponse();
      const result = await response.json();
      if (result?.success !== true) return badResponse();
      if (action === "health") {
        return result.connected === true ? { ok: true } : badResponse();
      }
      if (!Array.isArray(result.data)) return badResponse();
      if (action === "details") {
        const { links } = payload;
        if (!Array.isArray(result.omittedUrls) ||
            result.omittedUrls.some((link) => !links.includes(link)) ||
            result.data.some((report) => !links.includes(report?.url) ||
              !Array.isArray(report.findings) || report.findings.some((finding) => !finding ||
                typeof finding.analysis !== "string" || typeof finding.result !== "string"))) {
          return badResponse();
        }
        return { ok: true, data: result.data, omittedUrls: result.omittedUrls };
      }
      if (result.data.some((exam) => !isReference(exam?.link) ||
          !Array.isArray(exam.exams) || exam.exams.some((name) => typeof name !== "string"))) {
        return badResponse();
      }
      return { ok: true, data: result.data.map(({ date, time, link, exams }) => ({ date, time, link, exams })) };
    } catch {
      return { ok: false, error: "No se pudo comunicar con SYSLAB. Reintenta la consulta." };
    }
  }

  if (typeof module === "object" && module.exports) module.exports = requestSyslab;
  else root.EloisaSyslab = requestSyslab;
})(globalThis);
