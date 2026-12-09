/**
 * Previous recipes & diagnoses catalog normalization, Vademecum/CIE-10 matching,
 * and active medication brief formatting for Rayen / Eloísa.
 * Loaded after `lib/rayen-contracts.js` in the Eloísa tab and Side Panel (not needed in SW).
 */
/**
 * @typedef {{
 *   pad2?: (n: number) => string,
 *   parseRayenDay?: (str: string) => Date | null,
 * }} RayenCatalogsCoreDeps
 * @typedef {{
 *   dosisUnitaria?: number | string,
 *   intervalo?: number | string,
 *   duracion?: number | string,
 *   tipoUnidadIntervalo?: number | string,
 *   tipoUnidadDuracion?: number | string,
 *   observacion?: unknown,
 *   descripcion?: unknown,
 *   descripcionArticulo?: unknown,
 *   idArticulo?: number | string,
 *   idArticuloGenerico?: number | string,
 *   suspendido?: unknown,
 * }} CatalogDrugInput
 * @typedef {{
 *   tipoReceta: string,
 *   idTipoReceta: number,
 *   esExterna: boolean,
 *   fechaRaw: string,
 *   doctorName: string,
 * }} CatalogRecipeMeta
 * @typedef {{
 *   id?: unknown,
 *   Id?: unknown,
 *   idArticuloGenerico?: unknown,
 *   IdArticuloGenerico?: unknown,
 *   nombreGenerico?: unknown,
 *   NombreGenerico?: unknown,
 *   restricted?: unknown,
 *   [k: string]: unknown,
 * }} ArticleOption
 */
((root, factory) => {
  const core = root.EloisaContracts || (typeof require === "function" ? require("./rayen-contracts.js") : null);
  const api = factory(core);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaRayenCatalogs = api;
  if (root.EloisaContracts && typeof root.EloisaContracts === "object") {
    Object.assign(root.EloisaContracts, api);
  }
})(typeof globalThis !== "undefined" ? globalThis : self, (/** @type {RayenCatalogsCoreDeps | null} */ core) => {
  const pad2 = core?.pad2 || ((/** @type {number | string} */ n) => String(n).padStart(2, "0"));
  const parseRayenDay = core?.parseRayenDay || (() => null);

  /** @param {unknown} v @returns {Record<string, unknown> | null} */
  function asRecord(v) {
    return v && typeof v === "object" ? /** @type {Record<string, unknown>} */ (v) : null;
  }

  /** @type {Readonly<Record<number, Readonly<{ id: number, name: string, pluralName: string, prefix: string }>>>} */
  const RAYEN_TIME_UNITS = Object.freeze({
    0: Object.freeze({ id: 0, name: "Ninguna", pluralName: "Ninguna", prefix: "" }),
    1: Object.freeze({ id: 1, name: "Segundo", pluralName: "Segundos", prefix: "sg" }),
    2: Object.freeze({ id: 2, name: "Minuto", pluralName: "Minutos", prefix: "n" }),
    3: Object.freeze({ id: 3, name: "Hora", pluralName: "Horas", prefix: "h" }),
    4: Object.freeze({ id: 4, name: "Día", pluralName: "Días", prefix: "d" }),
    5: Object.freeze({ id: 5, name: "Semana", pluralName: "Semanas", prefix: "s" }),
    6: Object.freeze({ id: 6, name: "Mes", pluralName: "Meses", prefix: "m" }),
    7: Object.freeze({ id: 7, name: "Año", pluralName: "Años", prefix: "a" }),
    8: Object.freeze({ id: 8, name: "Vez", pluralName: "Veces", prefix: "v" }),
  });

  /** @param {number | string} unitId @param {number} [fallbackId] */
  function getRayenTimeUnit(unitId, fallbackId = 3) {
    const id = Number(unitId);
    if (RAYEN_TIME_UNITS[id] && id > 0) return RAYEN_TIME_UNITS[id];
    return RAYEN_TIME_UNITS[fallbackId] || RAYEN_TIME_UNITS[3];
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

  /**
   * Formats a structured Rayen prescription's posology in clear Spanish for the renewal menu.
   * @param {CatalogDrugInput | null | undefined} drug
   */
  function formatPrescriptionPosologySummary(drug) {
    if (!drug) return "";
    const parts = [];
    const dose = Number(drug.dosisUnitaria || 0);
    const interval = Number(drug.intervalo || 0);
    const dur = Number(drug.duracion || 0);

    if (dose > 0 && interval > 0) {
      const intUnit = getRayenTimeUnit(drug.tipoUnidadIntervalo ?? 3, 3);
      const intLabel = interval === 1 ? intUnit.name.toLowerCase() : intUnit.pluralName.toLowerCase();
      parts.push(`${dose} cada ${interval} ${intLabel}`);
    } else if (dose > 0) {
      parts.push(`Dosis ${dose}`);
    }

    if (dur > 0) {
      const durUnit = getRayenTimeUnit(drug.tipoUnidadDuracion ?? 4, 4);
      const durLabel = dur === 1 ? durUnit.name.toLowerCase() : durUnit.pluralName.toLowerCase();
      parts.push(`por ${dur} ${durLabel}`);
    }

    const obs = String(drug.observacion || "").trim();
    if (obs) parts.push(obs);

    if (parts.length) return parts.join(" · ");
    return String(drug.descripcion || "").trim();
  }

  const PHARM_FORM_CUT_RE =
    /\b(?:comprimid\w*|capsul\w*|c[aá]psul\w*|soluci[oó]n\w*|suspensi[oó]n\w*|jarabe\w*|gotas?\b|inyectable\w*|ampolla\w*|frasco\w*|tableta\w*|gragea\w*|crema\w*|ung[uü]ento\w*|pomada\w*|gel\b|sobre\w*|polvo\w*|inhalador\w*|aerosol\w*|supositorio\w*|colirio\w*|parche\w*|recub\w*|ent[eé]ric\w*|prolongad\w*|masticable\w*|efervescente\w*)/i;

  /**
   * Builds 1–3 ordered search queries (>= 4 chars) for Eloísa's `ArticuloValidado` autocomplete,
   * safely avoiding Rayen's 50-char truncation on `DescripcionArticulo`.
   * @param {unknown} descripcionArticulo
   */
  function buildDrugSearchQueries(descripcionArticulo) {
    const raw = String(descripcionArticulo || "")
      .replace(/\s+/g, " ")
      .trim();
    if (raw.length < 4) return [];

    const noParen = raw.split(/\s*\(|,\s+/)[0].trim();
    const cutMatch = noParen.match(PHARM_FORM_CUT_RE);
    const core =
      cutMatch && cutMatch.index != null && cutMatch.index > 3
        ? noParen.slice(0, cutMatch.index).trim()
        : noParen;

    const words = core.split(/\s+/).filter(Boolean);
    /** @type {string[]} */
    const candidates = [];
    const pushIfValid = (/** @type {unknown} */ q) => {
      const clean = String(q || "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 32)
        .trim();
      if (clean.length >= 4 && !candidates.some((x) => normalizeCatalogText(x) === normalizeCatalogText(clean))) {
        candidates.push(clean);
      }
    };

    // 1. Molecule + strength (most specific without pharmaceutical form noise)
    pushIfValid(core);
    // 2. First 2 words (e.g. "Losartan 50" or "Bisoprolol Fumarato")
    if (words.length >= 2) pushIfValid(words.slice(0, 2).join(" "));
    // 3. Molecule name only (widest reliable fallback)
    if (words.length >= 1 && words[0].length >= 4) pushIfValid(words[0]);
    if (!candidates.length) pushIfValid(raw.slice(0, 20));

    return candidates;
  }

  /** @param {unknown} text */
  function extractStrengthTokens(text) {
    const norm = normalizeCatalogText(text).replace(/,/g, ".");
    const matches = norm.match(/\d+(?:\.\d+)?\s*(?:mg|mcg|ug|g|ml|ui|%|u)\b/g) || [];
    return matches.map((m) => m.replace(/\s+/g, ""));
  }

  /**
   * Selects the best matching `ArticuloValidado` option from Eloísa's autocomplete list.
   * Priority: exact `id === idArticulo` > `idArticuloGenerico` > normalized name prefix > molecule+strength.
   * @param {ArticleOption[]} options @param {CatalogDrugInput | null | undefined} targetDrug
   */
  function matchArticleOption(options, targetDrug) {
    const list = Array.isArray(options) ? options.filter(Boolean) : [];
    if (!list.length || !targetDrug) return null;

    const targetId = Number(targetDrug.idArticulo || 0);
    const targetGenId = Number(targetDrug.idArticuloGenerico || 0);
    const targetName = normalizeCatalogText(targetDrug.descripcionArticulo || "");
    const targetFirstWord = targetName.split(" ")[0] || "";
    const targetStrengths = extractStrengthTokens(targetDrug.descripcionArticulo || "");

    const pickPreferred = (/** @type {ArticleOption[]} */ matches) => {
      if (!matches.length) return null;
      return matches.find((m) => !m.restricted) || matches[0];
    };

    if (targetId > 0) {
      const exactId = list.filter(
        (o) => Number(o.id ?? o.Id ?? 0) === targetId
      );
      if (exactId.length) return pickPreferred(exactId);
    }

    if (targetGenId > 0) {
      const exactGen = list.filter(
        (o) => Number(o.idArticuloGenerico ?? o.IdArticuloGenerico ?? 0) === targetGenId
      );
      if (exactGen.length) return pickPreferred(exactGen);
    }

    if (targetName) {
      const exactName = list.filter((o) => {
        const n = normalizeCatalogText(o.nombreGenerico ?? o.NombreGenerico ?? "");
        return n && (n === targetName || n.startsWith(targetName) || targetName.startsWith(n));
      });
      if (exactName.length) return pickPreferred(exactName);
    }

    if (targetFirstWord.length >= 4 && targetStrengths.length > 0) {
      const byStrength = list.filter((o) => {
        const n = normalizeCatalogText(o.nombreGenerico ?? o.NombreGenerico ?? "");
        if (!n.includes(targetFirstWord)) return false;
        const optStrengths = extractStrengthTokens(n);
        return targetStrengths.every((st) => optStrengths.includes(st));
      });
      if (byStrength.length) return pickPreferred(byStrength);
    }

    if (targetFirstWord.length >= 4 && list.length === 1) {
      const n = normalizeCatalogText(list[0].nombreGenerico ?? list[0].NombreGenerico ?? "");
      if (n.includes(targetFirstWord)) return list[0];
    }

    return null;
  }

  /** @param {Record<string, unknown> | null | undefined} rec @param {Partial<CatalogRecipeMeta> | null | undefined} meta */
  function inferTipoRecetaLabel(rec, meta) {
    if (meta?.tipoReceta) return meta.tipoReceta;
    const tipoRec = rec?.TipoReceta;
    if (tipoRec) {
      if (typeof tipoRec === "string") return tipoRec.trim();
      const tipoObj = asRecord(tipoRec);
      return String(tipoObj?.Nombre || tipoObj?.Descripcion || "").trim();
    }
    const idTipo = Number(rec?.IdTipoReceta || meta?.idTipoReceta || 0);
    if (rec?.EsExterna || meta?.esExterna) return "Externa";
    if (idTipo === 2) return "Crónica";
    if (idTipo === 1) return "Morbilidad";
    return "Receta";
  }

  /**
   * Builds a unified, newest-first catalog of previous recipes and deduplicated active drugs
   * from `GET Farmacia/Receta/id=...`, `POST HistorialAtencion`, and `GET FarmacoEnUso`.
   * @param {{ rawRecetas?: unknown[], rawAttentions?: unknown[], farmacosEnUso?: unknown[] }} [input]
   */
  function normalizePreviousRecipesCatalog({
    rawRecetas = [],
    rawAttentions = [],
    farmacosEnUso = [],
  } = {}) {
    /** @type {Map<number, CatalogRecipeMeta>} */
    const metaByRecetaId = new Map();
    /** @type {Map<number, Record<string, unknown>[]>} */
    const fallbackDrugsByRecetaId = new Map();

    for (const rawAtt of Array.isArray(rawAttentions) ? rawAttentions : []) {
      const att = asRecord(rawAtt);
      if (!att) continue;
      const fechaAtt = String(att.Fecha || att.FechaAtencion || "").trim();
      const funcs = Array.isArray(att.FuncionariosPrestadores) ? att.FuncionariosPrestadores : [];
      const firstFunc = asRecord(funcs[0]);
      const docName = String(firstFunc?.NombreCompleto || firstFunc?.Nombre || "").trim();

      for (const rawR of Array.isArray(att.Recetas) ? att.Recetas : []) {
        const r = asRecord(rawR);
        const rid = Number(r?.Id ?? r?.IdReceta ?? 0);
        if (!r || !(rid > 0)) continue;
        const rTipoObj = asRecord(r.TipoReceta);
        const tipoStr =
          typeof r.TipoReceta === "string"
            ? r.TipoReceta.trim()
            : String(rTipoObj?.Nombre || rTipoObj?.Descripcion || r.NombreTipoReceta || "").trim();
        metaByRecetaId.set(rid, {
          tipoReceta: tipoStr,
          idTipoReceta: Number(r.IdTipoReceta || 0),
          esExterna: Boolean(r.EsExterna),
          fechaRaw: String(r.FechaGeneracion || fechaAtt || "").trim(),
          doctorName: docName,
        });
      }

      for (const rawP of Array.isArray(att.Prescripciones) ? att.Prescripciones : []) {
        const p = asRecord(rawP);
        const pReceta = asRecord(p?.Receta);
        const rid = Number(p?.IdReceta ?? pReceta?.Id ?? 0);
        if (!p || !(rid > 0)) continue;
        if (!metaByRecetaId.has(rid)) {
          const recObj = pReceta || {};
          const recTipoObj = asRecord(recObj.TipoReceta);
          const tipoStr =
            typeof recObj.TipoReceta === "string"
              ? recObj.TipoReceta.trim()
              : String(recTipoObj?.Nombre || recTipoObj?.Descripcion || "").trim();
          metaByRecetaId.set(rid, {
            tipoReceta: tipoStr,
            idTipoReceta: Number(recObj.IdTipoReceta || 0),
            esExterna: Boolean(p.EsExterna || recObj.EsExterna),
            fechaRaw: String(recObj.FechaGeneracion || fechaAtt || "").trim(),
            doctorName: docName,
          });
        }
        let bucket = fallbackDrugsByRecetaId.get(rid);
        if (!bucket) {
          bucket = [];
          fallbackDrugsByRecetaId.set(rid, bucket);
        }
        bucket.push(p);
      }
    }

    for (const rawF of Array.isArray(farmacosEnUso) ? farmacosEnUso : []) {
      const f = asRecord(rawF);
      const rid = Number(f?.IdReceta || 0);
      if (f && rid > 0 && !metaByRecetaId.has(rid)) {
        metaByRecetaId.set(rid, {
          tipoReceta: "",
          idTipoReceta: Number(f.IdTipoReceta || 0),
          esExterna: false,
          fechaRaw: String(f.FechaReceta || "").trim(),
          doctorName: "",
        });
      }
    }

    const recipeMap = new Map();

    const addNormalizedRecipe = (/** @type {Record<string, unknown>} */ rec, /** @type {unknown} */ rawPrescriptions, /** @type {boolean} */ isStructured) => {
      const idReceta = Number(rec?.Id ?? rec?.id ?? 0);
      if (!(idReceta > 0)) return;
      /** @type {Partial<CatalogRecipeMeta>} */
      const meta = metaByRecetaId.get(idReceta) || {};
      const fechaRaw = String(
        rec?.FechaGeneracion || rec?.FechaCita || meta.fechaRaw || ""
      ).trim();
      const fechaDisplay = formatRayenShortDate(fechaRaw);
      const fechaTs = parseRayenDateTs(fechaRaw);
      const tipoLabel = inferTipoRecetaLabel(rec, meta);
      const idTipoReceta = Number(rec?.IdTipoReceta || meta.idTipoReceta || 0);
      const esExterna = Boolean(rec?.EsExterna ?? meta.esExterna);
      const doctorName = String(
        rec?.NombreFuncionarioPrestador || meta.doctorName || ""
      ).trim();

      const drugs = [];
      for (const rawP of Array.isArray(rawPrescriptions) ? rawPrescriptions : []) {
        const p = asRecord(rawP);
        if (!p || p.EsBorrado === true) continue;
        const pArt = asRecord(p.Articulo);
        const descArt = String(
          p.DescripcionArticulo ||
            pArt?.NombreGenerico ||
            String(p.Descripcion || "").split(":")[0] ||
            ""
        )
          .replace(/\s+/g, " ")
          .trim();
        if (!descArt) continue;

        const drug = {
          id: Number(p.Id || 0),
          idArticulo: Number(p.IdArticulo || pArt?.Id || 0),
          idArticuloGenerico: Number(
            p.IdArticuloGenerico || pArt?.IdArticuloGenerico || 0
          ),
          descripcionArticulo: descArt,
          descripcion: String(p.Descripcion || "").trim(),
          dosisUnitaria: Number(p.DosisUnitaria || 0),
          intervalo: Number(p.Intervalo || 0),
          tipoUnidadIntervalo: Number(p.TipoUnidadIntervalo || 3),
          duracion: Number(p.Duracion || 0),
          tipoUnidadDuracion: Number(p.TipoUnidadDuracion || 4),
          observacion: String(p.Observacion || "").trim(),
          idDiagnostico: Number(p.IdDiagnostico || 0),
          motivoPrescripcion: String(p.MotivoPrescripcion || "").trim(),
          idTipoPrescripcion: Number(p.IdTipoPrescripcion || 0),
          suspendido: Boolean(p.SuspenderTratamiento || p.Suspendido),
          structured: Boolean(
            isStructured && Number(p.DosisUnitaria || 0) > 0 && Number(p.Intervalo || 0) > 0
          ),
          sourceRecetaId: idReceta,
          sourceTipoLabel: tipoLabel,
          sourceFechaDisplay: fechaDisplay,
          sourceFechaTs: fechaTs,
          sourceEsExterna: esExterna,
          posologySummary: "",
        };
        drug.posologySummary = formatPrescriptionPosologySummary(drug);
        drugs.push(drug);
      }

      if (!drugs.length) return;
      recipeMap.set(idReceta, {
        idReceta,
        idTipoReceta,
        tipoLabel,
        esExterna,
        fechaRaw,
        fechaDisplay,
        fechaTs,
        doctorName,
        activeCount: drugs.filter((d) => !d.suspendido).length,
        totalCount: drugs.length,
        drugs,
      });
    };

    for (const rawRec of Array.isArray(rawRecetas) ? rawRecetas : []) {
      const rec = asRecord(rawRec);
      if (!rec) continue;
      addNormalizedRecipe(rec, rec.Prescripciones, true);
    }

    for (const [rid, prescList] of fallbackDrugsByRecetaId.entries()) {
      if (recipeMap.has(rid)) continue;
      /** @type {Partial<CatalogRecipeMeta>} */
      const meta = metaByRecetaId.get(rid) || {};
      addNormalizedRecipe(
        {
          Id: rid,
          IdTipoReceta: meta.idTipoReceta || 0,
          EsExterna: Boolean(meta.esExterna),
          FechaGeneracion: meta.fechaRaw || "",
          NombreFuncionarioPrestador: meta.doctorName || "",
        },
        prescList,
        false
      );
    }

    const recipes = [...recipeMap.values()].sort(
      (a, b) => b.fechaTs - a.fechaTs || b.idReceta - a.idReceta
    );

    const seenDrugKey = new Map();
    for (const rec of recipes) {
      for (const drug of rec.drugs) {
        const key =
          drug.idArticulo > 0
            ? `a:${drug.idArticulo}`
            : `n:${normalizeCatalogText(drug.descripcionArticulo)}`;
        const prev = seenDrugKey.get(key);
        if (!prev) {
          seenDrugKey.set(key, drug);
        } else if (prev.suspendido && !drug.suspendido) {
          seenDrugKey.set(key, drug);
        } else if (!prev.structured && drug.structured && prev.suspendido === drug.suspendido) {
          seenDrugKey.set(key, drug);
        }
      }
    }

    return {
      recipes,
      allDrugs: [...seenDrugKey.values()],
    };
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

  /**
   * Formats active medications from `normalizePreviousRecipesCatalog` into the clinician's
   * ultra-brief inline summary (e.g. `Espironolactona 25 mg: 1.5 comp/d, Omeprazol 20 mg: 1 cap/d`).
   * @param {Array<CatalogDrugInput | null | undefined>} allDrugs
   */
  function formatActiveMedsBriefList(allDrugs) {
    const active = (Array.isArray(allDrugs) ? allDrugs : []).filter(
      /** @returns {d is CatalogDrugInput} */
      (d) => Boolean(d && !d.suspendido && d.descripcionArticulo)
    );
    if (!active.length) return "";

    const parts = [];
    for (const d of active) {
      const rawName = String(d.descripcionArticulo || "").replace(/\s+/g, " ").trim();
      const noParen = rawName.split(/\s*\(|,\s+/)[0].trim();
      const cutMatch = noParen.match(PHARM_FORM_CUT_RE);
      const shortName =
        cutMatch && cutMatch.index != null && cutMatch.index > 3
          ? noParen.slice(0, cutMatch.index).trim()
          : noParen;

      const normFull = normalizeCatalogText(rawName);
      let unitAbbr = "comp";
      if (/\bgotas?\b/.test(normFull)) unitAbbr = "gt";
      else if (/\bcapsul/.test(normFull)) unitAbbr = "cap";
      else if (/\bml\b|\bjarabe|\bsolucion\s+oral|\bsuspension/.test(normFull)) unitAbbr = "ml";
      else if (/\binhal|\baerosol|\bpuff/.test(normFull)) unitAbbr = "puff";
      else if (/\bsobre/.test(normFull)) unitAbbr = "sobre";
      else if (/\bui\b|\binsulina/.test(normFull)) unitAbbr = "UI";

      const obsNorm = normalizeCatalogText(d.observacion || "");
      const isSos = /\bsos\b|seg[uú]n\s+necesidad|en\s+caso\s+de/.test(obsNorm);

      const dose = Number(d.dosisUnitaria || 0);
      const interval = Number(d.intervalo || 0);
      const uInt = Number(d.tipoUnidadIntervalo || 3);

      let regimen = "";
      if (dose > 0) {
        if (isSos) {
          regimen = `${dose} ${unitAbbr} SOS`;
        } else if (uInt === 3 && interval === 24) {
          regimen = `${dose} ${unitAbbr}/d`;
        } else if (uInt === 3 && interval > 0) {
          regimen = `${dose} ${unitAbbr} c${interval}h`;
        } else if (uInt === 4 && interval === 1) {
          regimen = `${dose} ${unitAbbr}/d`;
        } else if (uInt === 4 && interval > 1) {
          regimen = `${dose} ${unitAbbr} c/${interval}d`;
        } else if (uInt === 5 && interval > 0) {
          regimen = `${dose} ${unitAbbr} c/${interval}sem`;
        } else {
          regimen = `${dose} ${unitAbbr}`;
        }
      }

      parts.push(regimen ? `${shortName}: ${regimen}` : shortName);
    }

    return parts.join(", ");
  }

  /**
   * Builds the signed Azure Blob HTTPS URL for a Rayen `GestorDocumento` attachment
   * matching Eloísa's exact `TokenGestorDocumento` -> `createBlobServiceWithSas` contract.
   * Returns `""` if required fields are missing or the resulting URL is not strictly `https://`.
   * @param {{ tokenData?: { sas?: unknown, connection?: unknown, uri?: unknown } | null, patientId?: number | string, pathAzure?: string }} [opts]
   */
  function buildGestorDocumentoUrl(opts = {}) {
    const { tokenData, patientId, pathAzure } = opts || {};
    const pid = Number(patientId || 0);
    const cleanPath = String(pathAzure || "").trim();
    const rawSas = String(tokenData?.sas || "").trim().replace(/^\?+/, "");
    if (!(pid > 0) || !cleanPath || !rawSas) return "";

    if (/^https:\/\//i.test(cleanPath)) {
      const sep = cleanPath.includes("?") ? "&" : "?";
      return `${cleanPath}${sep}${rawSas}`;
    }

    const rawConn = String(tokenData?.connection || tokenData?.uri || "").trim();
    if (!/^https:\/\//i.test(rawConn)) return "";

    const withoutQuery = rawConn.split("?")[0];
    const baseRoot = withoutQuery
      .replace(new RegExp(`/${pid}/?$`), "")
      .replace(/\/+$/, "");
    if (!/^https:\/\//i.test(baseRoot)) return "";

    const encodedBlobPath = cleanPath
      .replace(/^\/+/, "")
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    return `${baseRoot}/${encodeURIComponent(String(pid))}/${encodedBlobPath}?${rawSas}`;
  }

  return {
    RAYEN_TIME_UNITS,
    getRayenTimeUnit,
    formatPrescriptionPosologySummary,
    buildDrugSearchQueries,
    matchArticleOption,
    normalizePreviousRecipesCatalog,
    DIAGNOSIS_STATUS_LABELS,
    stripDxStatusTags,
    normalizePreviousDiagnosesCatalog,
    buildDiagnosisSearchQueries,
    matchDiagnosisOption,
    formatActiveMedsBriefList,
    buildGestorDocumentoUrl,
  };
});
