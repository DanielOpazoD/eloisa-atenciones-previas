/**
 * Previous diagnoses catalog normalization and CIE-10 autocomplete matching for Rayen / Eloísa.
 * Loaded after `lib/rayen-contracts.js` and before `lib/rayen-catalogs.js` in the Eloísa tab
 * and Side Panel (merged seamlessly onto `EloisaContracts` & `EloisaRayenCatalogs`).
 */
/**
 * @typedef {{
 *   pad2?: (n: number) => string,
 *   parseRayenDay?: (str: string) => Date | null,
 * }} RayenDxCatalogCoreDeps
 */
((root, factory) => {
  const core =
    root.EloisaContracts ||
    (typeof require === "function" ? require("./rayen-contracts.js") : null);
  const api = factory(core);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaRayenDiagnosisCatalog = api;
  if (root.EloisaContracts && typeof root.EloisaContracts === "object") {
    Object.assign(root.EloisaContracts, api);
  }
})(typeof globalThis !== "undefined" ? globalThis : self, (/** @type {RayenDxCatalogCoreDeps | null} */ core) => {
  const pad2 = core?.pad2 || ((/** @type {number | string} */ n) => String(n).padStart(2, "0"));
  const parseRayenDay = core?.parseRayenDay || (() => null);

  /** @param {unknown} v @returns {Record<string, unknown> | null} */
  function asRecord(v) {
    return v && typeof v === "object" ? /** @type {Record<string, unknown>} */ (v) : null;
  }

  /** @param {unknown} str */
  function normalizeCatalogText(str) {
    return String(str || "")
      .trim()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ");
  }

  /** @param {unknown} raw */
  function formatRayenShortDate(raw) {
    const d = parseRayenDay(String(raw || ""));
    if (!d) return "";
    return `${pad2(d.getDate())}-${pad2(d.getMonth() + 1)}-${d.getFullYear()}`;
  }

  /** @param {unknown} raw */
  function parseRayenDateTs(raw) {
    const m = String(raw || "")
      .trim()
      .match(/^(\d{4})(\d{2})(\d{2})(?:\s+(\d{2})(\d{2})(\d{2}))?/);
    if (!m) return 0;
    const d = new Date(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4] || 0),
      Number(m[5] || 0),
      Number(m[6] || 0)
    );
    return Number.isNaN(d.getTime()) ? 0 : d.getTime();
  }

  /** @type {Readonly<Record<number, string>>} */
  const DIAGNOSIS_STATUS_LABELS = Object.freeze({
    0: "Ninguno",
    1: "Sospecha",
    2: "Confirmado",
    3: "Cierre de caso o alta",
    4: "Alta GES",
    5: "Descarte",
    6: "Tamizaje",
  });

  /** @param {unknown} text */
  function stripDxStatusTags(text) {
    return String(text || "")
      .replace(
        /\s*[-–—]?\s*\(\s*(?:confirmad[oa]|sospecha|descartad[oa]|descarte|cierre\s+de\s+caso(?:\s+o\s+alta)?|alta\s+ges|tamizaje|nueva|repetida|auge|ges|eno)\s*\)\s*/gi,
        " "
      )
      .replace(/\s*[-–—]\s*$/, "")
      .replace(/\s{2,}/g, " ")
      .trim();
  }

  /** @param {unknown} text */
  function extractCie10Code(text) {
    const m = String(text || "")
      .trim()
      .match(/\b([A-TV-Z][0-9]{2}(?:\.[0-9A-Z]{1,2})?)\b/i);
    return m ? m[1].toUpperCase() : "";
  }

  /** @param {Record<string, unknown> | null | undefined} rawDx @param {string} fullText */
  function inferDiagnosisEstadoId(rawDx, fullText) {
    const explicit = Number(rawDx?.Estado ?? rawDx?.IdEstado ?? rawDx?.EstadoDiagnostico ?? 0);
    if (explicit >= 1 && explicit <= 6) return explicit;
    const norm = normalizeCatalogText(fullText);
    if (/\bsospech/.test(norm)) return 1;
    if (/\bconfirmad/.test(norm)) return 2;
    if (/\bcierre\s+de\s+caso|\balta\b/.test(norm)) return 3;
    if (/\bdescart/.test(norm)) return 5;
    if (/\btamizaj/.test(norm)) return 6;
    return 2;
  }

  /**
   * Extracts a clean, newest-first, deduplicated catalog of previous diagnoses
   * from a patient's longitudinal `HistorialAtencion` records.
   * @param {{ rawAttentions?: unknown[] }} [input]
   */
  function normalizePreviousDiagnosesCatalog({ rawAttentions = [] } = {}) {
    const byKey = new Map();

    const sortedAtts = [...(Array.isArray(rawAttentions) ? rawAttentions : [])].sort((a, b) => {
      const ra = asRecord(a);
      const rb = asRecord(b);
      const ta = parseRayenDateTs(ra?.Fecha || ra?.FechaAtencion || "");
      const tb = parseRayenDateTs(rb?.Fecha || rb?.FechaAtencion || "");
      return tb - ta;
    });

    for (const rawAtt of sortedAtts) {
      const att = asRecord(rawAtt);
      if (!att) continue;
      const fechaRaw = String(att.Fecha || att.FechaAtencion || "").trim();
      const fechaDisplay = formatRayenShortDate(fechaRaw);
      const fechaTs = parseRayenDateTs(fechaRaw);
      const funcs = Array.isArray(att.FuncionariosPrestadores) ? att.FuncionariosPrestadores : [];
      const firstFunc = asRecord(funcs[0]);
      const doctorName = String(firstFunc?.NombreCompleto || firstFunc?.Nombre || "").trim();

      for (const rawDxItem of Array.isArray(att.Diagnosticos) ? att.Diagnosticos : []) {
        const rawDx = asRecord(rawDxItem);
        if (!rawDx) continue;
        const rawClasif = String(
          rawDx.ClasificacionDiagnostica || rawDx.Clasificacion || rawDx.NombreDiagnostico || ""
        ).trim();
        const rawDesc = String(
          rawDx.DescripcionDiagnostico || rawDx.Descripcion || rawDx.Diagnostico || ""
        ).trim();
        const rawCode = String(
          rawDx.CodigoEstandar ||
            rawDx.CodigoCIE10 ||
            rawDx.Codigo ||
            extractCie10Code(rawClasif) ||
            extractCie10Code(rawDesc) ||
            ""
        )
          .trim()
          .toUpperCase();

        const cleanClasif = stripDxStatusTags(rawClasif)
          .replace(new RegExp(`^${rawCode.replace(".", "\\.")}\\s*[-–—:]?\\s*`, "i"), "")
          .trim();
        const cleanDesc = stripDxStatusTags(rawDesc)
          .replace(new RegExp(`^${rawCode.replace(".", "\\.")}\\s*[-–—:]?\\s*`, "i"), "")
          .trim();
        const label = cleanClasif || cleanDesc;
        if (!label && !rawCode) continue;

        const estadoId = inferDiagnosisEstadoId(rawDx, `${rawDesc} ${rawClasif}`);
        const key = rawCode ? `c:${rawCode}` : `t:${normalizeCatalogText(label)}`;

        const existing = byKey.get(key);
        if (existing) {
          existing.count += 1;
          if (!existing.code && rawCode) existing.code = rawCode;
          if (!existing.clasificacion && cleanClasif) existing.clasificacion = cleanClasif;
          if (!existing.descripcion && cleanDesc) existing.descripcion = cleanDesc;
          if (rawDx.EsAuge || rawDx.EsGes) existing.esAuge = true;
          if (rawDx.EsENO) existing.esENO = true;
          continue;
        }

        byKey.set(key, {
          key,
          code: rawCode,
          clasificacion: cleanClasif || label,
          descripcion: cleanDesc || cleanClasif || label,
          label: label || rawCode,
          estadoId,
          estadoLabel: DIAGNOSIS_STATUS_LABELS[estadoId] || "Confirmado",
          esAuge: Boolean(rawDx.EsAuge || rawDx.EsGes),
          esENO: Boolean(rawDx.EsENO),
          fechaRaw,
          fechaDisplay,
          fechaTs,
          doctorName,
          count: 1,
        });
      }
    }

    return [...byKey.values()].sort(
      (a, b) => b.fechaTs - a.fechaTs || b.count - a.count || a.label.localeCompare(b.label)
    );
  }

  /**
   * Builds 1–3 search queries for Eloísa's CIE-10 `#diagnosis` autocomplete (prefers exact code).
   * @param {{ code?: string, clasificacion?: string, descripcion?: string } | null | undefined} dx
   */
  function buildDiagnosisSearchQueries(dx) {
    if (!dx) return [];
    /** @type {string[]} */
    const queries = [];
    const push = (/** @type {unknown} */ q) => {
      const s = String(q || "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 40)
        .trim();
      if (s.length >= 3 && !queries.some((x) => normalizeCatalogText(x) === normalizeCatalogText(s))) {
        queries.push(s);
      }
    };

    if (dx.code) push(dx.code);
    if (dx.clasificacion) {
      push(dx.clasificacion);
      const words = String(dx.clasificacion).split(/\s+/).filter((w) => w.length >= 3);
      if (words.length >= 2) push(words.slice(0, 2).join(" "));
    }
    if (dx.descripcion && dx.descripcion !== dx.clasificacion) {
      push(dx.descripcion);
    }
    return queries;
  }

  /**
   * Picks the best matching CIE-10 autocomplete `<li>` option for a previous diagnosis.
   * @param {Array<{ text?: unknown, [k: string]: unknown }>} options
   * @param {{ code?: string, clasificacion?: string, label?: string } | null | undefined} targetDx
   */
  function matchDiagnosisOption(options, targetDx) {
    const list = Array.isArray(options) ? options.filter(Boolean) : [];
    if (!list.length || !targetDx) return null;

    const codeNorm = normalizeCatalogText(targetDx.code || "");
    const labelNorm = normalizeCatalogText(targetDx.clasificacion || targetDx.label || "");

    if (codeNorm) {
      const byExactCode = list.find((o) => {
        const t = normalizeCatalogText(o.text || "");
        const firstTok = t.split(/\s+/)[0] || "";
        return firstTok === codeNorm || t.startsWith(`${codeNorm} `);
      });
      if (byExactCode) return byExactCode;
    }

    if (labelNorm) {
      const byExact = list.find((o) => normalizeCatalogText(o.text || "").includes(labelNorm));
      if (byExact) return byExact;

      const tokens = labelNorm.split(/\s+/).filter((w) => w.length >= 4);
      if (tokens.length > 0) {
        const byTokens = list.find((o) => {
          const t = normalizeCatalogText(o.text || "");
          return tokens.every((tok) => t.includes(tok));
        });
        if (byTokens) return byTokens;
      }
    }

    return list.length === 1 ? list[0] : null;
  }

  return {
    DIAGNOSIS_STATUS_LABELS,
    stripDxStatusTags,
    normalizePreviousDiagnosesCatalog,
    buildDiagnosisSearchQueries,
    matchDiagnosisOption,
  };
});
