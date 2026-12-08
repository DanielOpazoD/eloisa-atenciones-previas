/**
 * SYSLAB clinical lab normalization, specimen isolation, reference-range
 * evaluation, priority ranking, and deduplication (pure ESM domain module).
 *
 * Invariant (hueso): blood vs. urine/other-fluid specimens are classified
 * explicitly so urine analytes never collide with systemic blood rows
 * (except RAC & RPC ratios).
 */

/**
 * @typedef {"urine" | "other-fluid" | "blood" | "ratio" | "unknown"} SyslabSpecimen
 * @typedef {"qualitative" | "unknown" | "low" | "high" | "normal"} SyslabRangeStatus
 * @typedef {{
 *   link?: string,
 *   id?: string | number,
 *   date?: string,
 *   time?: string,
 *   origin?: string,
 *   validationSignature?: string,
 *   exams?: readonly unknown[],
 * }} SyslabOrderLike
 * @typedef {{
 *   analysis?: string,
 *   section?: string,
 *   result?: string,
 *   unit?: string,
 *   refValue?: string,
 *   qualitative?: boolean,
 * }} SyslabFindingLike
 * @typedef {{
 *   analysis?: string,
 *   section?: string,
 *   result: string,
 *   unit?: string,
 *   refValue?: string,
 *   qualitative?: boolean,
 *   canonicalAnalysis: string,
 *   cleanUnit: string,
 *   specimen: SyslabSpecimen,
 *   status: SyslabRangeStatus,
 *   suppressed: boolean,
 *   essential: boolean,
 *   rank: number,
 * }} PreparedSyslabFinding
 * @typedef {{ findings?: readonly unknown[] }} SyslabDetailLike
 */

/** @param {unknown} str */
export function stripAccentsUpper(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[°º]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
}

/** @param {unknown} order */
export function orderKey(order) {
  const rec = order && typeof order === "object" ? /** @type {SyslabOrderLike} */ (order) : null;
  return String(rec?.link || rec?.id || "");
}

const UNIT_CANONICAL_MAP = new Map([
  ["o/o", "%"],
  ["%", "%"],
  ["mg/dl", "mg/dL"],
  ["g/dl", "g/dL"],
  ["mg/l", "mg/L"],
  ["mg/lt", "mg/L"],
  ["ug/l", "ug/L"],
  ["ug/dl", "ug/dL"],
  ["ng/dl", "ng/dL"],
  ["ng/ml", "ng/mL"],
  ["ng/l", "ng/L"],
  ["pg/ml", "pg/mL"],
  ["uui/ml", "uUI/mL"],
  ["mui/l", "mUI/L"],
  ["ui/l", "UI/L"],
  ["u/l", "U/L"],
  ["mmol/l", "mmol/L"],
  ["meq/l", "mEq/L"],
  ["ml/min", "mL/min"],
  ["fl", "fL"],
  ["pg", "pg"],
  ["mg/g", "mg/g"],
  ["mg/mg", "mg/mg"],
  ["mm/hr", "mm/h"],
  ["mm/h", "mm/h"],
  ["seg", "s"],
]);

/** @param {unknown} rawUnit */
function normalizeSyslabUnit(rawUnit) {
  let clean = String(rawUnit || "")
    .replace(/^[\s|]+|[\s|]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  // Real SYSLAB HHR uses capital letter O in "1O^3/ul" / "1O^6/ul"
  clean = clean.replace(/\b1[oO]\s*\^\s*([369])/g, "10^$1");
  const mapped = UNIT_CANONICAL_MAP.get(clean.toLowerCase());
  if (mapped) return mapped;
  return clean.replace(/\bo\/o\b/gi, "%");
}

/** @param {unknown} unit */
function usesScaledCellUnit(unit) {
  return /(?:x|×)?1[0oO]\s*\^?\s*[369]/i.test(String(unit || ""));
}

/** @param {unknown} refValue */
function referenceDeclaresDecimals(refValue) {
  const ref = String(refValue || "");
  return (
    /\d+,\d+/.test(ref) ||
    /\d+\.\d{1,2}(?!\d)/.test(ref) ||
    /\b0\.\d{3,}\b/.test(ref)
  );
}

/** @param {unknown} unit */
function usesWholeNumberUnit(unit) {
  const compact = String(unit || "").replace(/[\s|]/g, "");
  return /^(?:(?:U|UI|IU)\/?L|(?:(?:C[ÉE]L(?:ULA)?S?|CELLS?)\/?)?\/?(?:[UµΜ]L|MM(?:\^?3|³)))$/i.test(
    compact
  );
}

/**
 * Parses Chilean SYSLAB numbers safely, distinguishing grouped thousands (`1.720 U/L`)
 * from decimal dots (`1.2 mg/dL`) and comma decimals (`13,4`).
 * @param {unknown} rawValue
 * @param {{ unit?: unknown, refValue?: unknown }} [opts]
 */
function parseSyslabMeasurement(rawValue, { unit = "", refValue = "" } = {}) {
  const compact = String(rawValue || "").replace(/\s+/g, "");
  const m = compact.match(/^([<>]=?|[≤≥])?([+-]?\d[\d.,]*)$/);
  if (!m || !m[2]) return null;
  const numeric = m[2];
  const unsigned = numeric.replace(/^[+-]/, "");
  let normalized = numeric;

  if (numeric.includes(",") && numeric.includes(".")) {
    const commaIsDecimal = numeric.lastIndexOf(",") > numeric.lastIndexOf(".");
    normalized = commaIsDecimal
      ? numeric.replace(/\./g, "").replace(",", ".")
      : numeric.replace(/,/g, "");
  } else if (numeric.includes(",")) {
    normalized = numeric.replace(",", ".");
  } else if (/^\d{1,3}(?:\.\d{3}){2,}$/.test(unsigned)) {
    normalized = numeric.replace(/\./g, "");
  } else if (
    /^\d{1,3}\.\d{3}$/.test(unsigned) &&
    !unsigned.startsWith("0.") &&
    !usesScaledCellUnit(unit) &&
    !referenceDeclaresDecimals(refValue) &&
    usesWholeNumberUnit(unit)
  ) {
    normalized = numeric.replace(".", "");
  }

  const value = Number(normalized);
  if (!Number.isFinite(value)) return null;
  const comp = m[1] === "≤" ? "<=" : m[1] === "≥" ? ">=" : m[1] || "=";
  return { comparator: comp, value };
}

/**
 * Conservative clinical range classifier: flags only unambiguous numeric out-of-range
 * findings (`"low"` / `"high"`) and `"qualitative"`, never guessing on multi-strata ranges.
 * @param {unknown} result
 * @param {unknown} refValue
 * @param {boolean} [qualitative]
 * @param {string} [unit]
 * @returns {SyslabRangeStatus}
 */
function evaluateFindingRange(result, refValue, qualitative = false, unit = "") {
  if (qualitative === true) return "qualitative";
  const parsedVal = parseSyslabMeasurement(result, { unit, refValue });
  if (!parsedVal || parsedVal.comparator !== "=") return "unknown";
  const num = parsedVal.value;
  const ref = String(refValue || "").trim();
  if (!ref || ref.includes("\n") || /\b(?:hombre|mujer|masc|fem|edad|años|meses)\b/i.test(ref)) {
    return "unknown";
  }

  const rangeMatch = ref.match(
    /^([+-]?\d[\d.,]*)\s*(?:-|–|—|a)\s*([+-]?\d[\d.,]*)$/i
  );
  if (rangeMatch) {
    const low = parseSyslabMeasurement(rangeMatch[1], { unit, refValue })?.value;
    const high = parseSyslabMeasurement(rangeMatch[2], { unit, refValue })?.value;
    if (low != null && high != null && low <= high) {
      if (num < low) return "low";
      if (num > high) return "high";
      return "normal";
    }
  }

  const upperMatch = ref.match(
    /^(?:<=?|≤|menor\s+(?:a|o\s+igual\s+a)|hasta)\s*([+-]?\d[\d.,]*)$/i
  );
  if (upperMatch) {
    const high = parseSyslabMeasurement(upperMatch[1], { unit, refValue })?.value;
    if (high != null) return num > high ? "high" : "normal";
  }

  const lowerMatch = ref.match(
    /^(?:>=?|≥|mayor\s+(?:a|o\s+igual\s+a)|desde)\s*([+-]?\d[\d.,]*)$/i
  );
  if (lowerMatch) {
    const low = parseSyslabMeasurement(lowerMatch[1], { unit, refValue })?.value;
    if (low != null) return num < low ? "low" : "normal";
  }

  return "unknown";
}

const URINE_SPECIMEN_MARKERS = [
  "ORINA",
  "URINARIO",
  "URINARIA",
  "SEDIMENTO",
  "ALBUMINURIA",
  "MICROALBUMINURIA",
  "CREATININURIA",
  "CREATINURIA",
  "PROTEINURIA",
  "UROCULTIVO",
];

const OTHER_FLUID_MARKERS = [
  "LIQUIDO",
  "LCR",
  "PLEURAL",
  "ASCITICO",
  "ARTICULAR",
  "PERITONEAL",
];

const BLOOD_SPECIMEN_MARKERS = [
  "SANGRE",
  "SUERO",
  "PLASMA",
  "HEMOGRAMA",
  "PERFIL HEPATICO",
  "PERFIL LIPIDICO",
  "PERFIL BIOQUIMICO",
  "BIOQUIMICA",
  "FORMULA LEUCOCITARIA",
  "ELECTROLITOS",
  "COAGULACION",
  "GASES",
];

/** @param {SyslabFindingLike | null | undefined} finding @returns {SyslabSpecimen} */
function classifySyslabSpecimen(finding) {
  const section = stripAccentsUpper(finding?.section || "");
  const sig = stripAccentsUpper(
    `${finding?.section || ""} ${finding?.analysis || ""} ${finding?.unit || ""}`
  );
  if (URINE_SPECIMEN_MARKERS.some((m) => sig.includes(m))) return "urine";
  if (
    OTHER_FLUID_MARKERS.some((m) =>
      m === "LCR" ? sig.split(" ").includes("LCR") : sig.includes(m)
    )
  ) {
    return "other-fluid";
  }
  if (BLOOD_SPECIMEN_MARKERS.some((m) => section.includes(m))) return "blood";
  return "unknown";
}

/** @param {unknown} raw */
function fixSyslabEncodingGlitches(raw) {
  return String(raw || "")
    .replace(/\u00a2/g, "ó")
    .replace(/Triglic#ridos/gi, "Triglicéridos")
    .replace(/F#sforo/gi, "Fósforo")
    .replace(/Prote#na/gi, "Proteína")
    .replace(/Nitr#geno/gi, "Nitrógeno")
    .replace(/Hemogl#bina/gi, "Hemoglobina")
    .replace(/Neutr#filos/gi, "Neutrófilos")
    .replace(/Bas#filos/gi, "Basófilos")
    .replace(/Eosin#filos/gi, "Eosinófilos")
    .replace(/Cet#nicos/gi, "Cetónicos")
    .replace(/Hemat#es/gi, "Hematíes")
    .replace(/Raz#n/gi, "Razón")
    .replace(/#cido/gi, "Ácido")
    .replace(/\s+/g, " ")
    .trim();
}

/** @type {Array<[RegExp, string]>} */
const ANALYSIS_CANONICAL_REPLACEMENTS = [
  [/^\s*Sodio\s*\(\s*Na\s*\)\s*$/i, "Sodio"],
  [/^\s*Potasio\s*\(\s*K\s*\)\s*$/i, "Potasio"],
  [/^\s*Cloro\s*\(\s*Cl\s*\)\s*$/i, "Cloro"],
  [/HCO3\s*ACTUAL/i, "HCO3"],
  [/Hb\.\s*Corp\.\s*Media\s*-\s*HCM/i, "HCM"],
  [/Vol\.\s*Corp\.\s*Medio\s*VCM/i, "VCM"],
  [/Conc\.\s*Hb\.\s*Corp\.\s*Media\s*CHCM/i, "CHCM"],
  [/Veloc\.\s*Filtr\.\s*Glomer\.?/i, "VFG"],
  [/^\s*V\.?\s*H\.?\s*S\.?\s*$/i, "VHS"],
  [/^\s*T\.?\s*(?:de\s+)?Protrombina\s*%\s*$/i, "Protrombina"],
  [/^\s*Leucocitos(?:\s+totales)?\s*$/i, "Recuento Leucocitos"],
  [/^\s*Rcto\.?\s*Leucocitos\s*$/i, "Recuento Leucocitos"],
  [/^\s*Plaquetas\s*$/i, "Recuento de Plaquetas"],
  [/^\s*Neutr[oó]filos(?:\s+segmentados)?\s*$/i, "Segmentados"],
  [/^\s*Creatinina(?:\s+s[eé]rica)?\s*$/i, "Creatinina"],
  [/^\s*(?:Nitr[oó]geno\s+Ureico(?:\s+(?:en\s+Sangre|S[eé]rico))?(?:\s*\(?\s*B\.?U\.?N\.?\s*\)?)?|B\.U\.N\.?)\s*$/i, "BUN"],
  [/^\s*PCR\s*$/i, "Proteína C Reactiva"],
  [/^\s*Prote[ií]na\s+C\s+Reactiva\s*$/i, "Proteína C Reactiva"],
  [/^\s*Prot\.?\s*C\.?\s*Reactiva\s*$/i, "Proteína C Reactiva"],
  [/^\s*(?:ASAT\s*\/\s*GOT|GOT\s*\(ASAT\)|AST)\s*$/i, "GOT"],
  [/^\s*(?:ALAT\s*\/\s*GPT|GPT\s*\(ALAT\)|ALT)\s*$/i, "GPT"],
  [/^\s*Hemoglobina\s+Glicosilada(?:\s*#?\d*)?\s*$/i, "Hb glicosilada"],
  [/^\s*HbA1c\s*$/i, "Hb glicosilada"],
  [/^\s*Bilirrubina\s+T\.?\s*$/i, "Bilirrubina Total"],
  [/^\s*Bilirrubina\s+D\.?\s*$/i, "Bilirrubina Directa"],
  [/^\s*Bilirrubina\s+I\.?\s*$/i, "Bilirrubina Indirecta"],
  [/^\s*(?:CK|CPK|Creatin(?:a\s+)?(?:fosfo)?(?:quinasa|kinasa))(?:\s*-?\s*Total)?\s*$/i, "CK Total"],
  [/^\s*Acido\s+Urico\s*$/i, "Ácido Úrico"],
  [/^\s*Albumina\s*$/i, "Albúmina"],
  [/^\s*Fosforo\s*$/i, "Fósforo"],
  [/^\s*Eosinofilos\s*$/i, "Eosinófilos"],
  [/^\s*Basofilos\s*$/i, "Basófilos"],
  [/^\s*(?:Colesterol[\s-]+)?LDL(?:\s+Colesterol)?\s*$/i, "LDL"],
  [/^\s*(?:Colesterol[\s-]+)?HDL(?:\s+Colesterol)?\s*$/i, "HDL"],
  [/^\s*Dimero\s*D\s*$/i, "Dímero D"],
];

/** @param {unknown} name @param {unknown} section */
function normalizeUrineRatioName(name, section) {
  const rawUpper = stripAccentsUpper(name);
  const sTok = stripAccentsUpper(section);
  // Strip trailing values or annotations (`: 238,9`, `= RAC`, `= RPC`, `.`)
  const nTok = rawUpper
    .replace(/\s*:\s*[\d.,<>-].*$/, "")
    .replace(/\.+$/, "")
    .trim();

  if (
    nTok === "RPC" ||
    /=\s*RPC\b/.test(nTok) ||
    /\(\s*RPC\s*\)/.test(nTok)
  ) {
    return "RPC";
  }
  if (
    nTok === "RAC" ||
    /=\s*RAC\b/.test(nTok) ||
    /\(\s*RAC\s*\)/.test(nTok)
  ) {
    return "RAC";
  }

  const hasSlashCreat = /\/\s*CREAT/.test(nTok);
  const hasRatioCue =
    nTok.includes("REL") ||
    nTok.includes("RAZON") ||
    nTok.includes("INDICE") ||
    nTok.includes("COCIENTE") ||
    nTok.includes("RATIO");
  const hasCreatWord =
    nTok.includes("CREATININUR") ||
    nTok.includes("CREATINUR") ||
    hasSlashCreat ||
    (hasRatioCue && nTok.includes("CREATININ"));
  const isRatioPrompt =
    nTok.length === 0 ||
    /^(?:REL(?:AC(?:ION)?)?\.?|RAZON|INDICE|COCIENTE|RATIO)$/.test(nTok) ||
    ((nTok.includes("RELAC") || nTok.includes("RELACION") || nTok.includes("RAZON") || nTok.includes("INDICE")) &&
      !nTok.includes("ALBUM") &&
      !nTok.includes("PROTEIN") &&
      !nTok.includes("CREAT"));

  const secHasCreat =
    sTok.includes("CREATININUR") ||
    sTok.includes("CREATINUR") ||
    /\/\s*CREAT/.test(sTok);

  if (
    ((nTok.includes("PROTEINURIA") || nTok.includes("PROTEINA") || nTok.includes("PROTEINAS")) &&
      hasCreatWord) ||
    (isRatioPrompt && sTok.includes("PROTEINURIA") && (secHasCreat || sTok.includes("RPC")))
  ) {
    return "RPC";
  }

  if (
    ((nTok.includes("ALBUMINA") || nTok.includes("ALBUMINURIA") || nTok.includes("MICROALB")) &&
      hasCreatWord) ||
    (isRatioPrompt &&
      (sTok.includes("ALBUMINA") || nTok.includes("ALBUMINURIA") || sTok.includes("ALBUMINURIA") || sTok.includes("MICROALB")) &&
      (secHasCreat || sTok.includes("RAC")))
  ) {
    return "RAC";
  }

  return null;
}

/** @param {unknown} rawName @param {unknown} [section] */
function normalizeSyslabAnalysisName(rawName, section = "") {
  let cleaned = fixSyslabEncodingGlitches(rawName).replace(/\.+$/, "").trim();
  const cleanSection = fixSyslabEncodingGlitches(section);

  // Infer RAC/RPC before short-circuiting empty analysis names (SYSLAB sometimes puts
  // the full ratio title in `section` like `RELAC. ALBUMINA/CREATINURIA= RAC.` with empty `analysis`).
  const ratio = normalizeUrineRatioName(cleaned, cleanSection);
  if (ratio) return ratio;

  if (!cleaned) return "";

  const specimen = classifySyslabSpecimen({ section: cleanSection, analysis: cleaned, unit: "" });
  if (specimen === "urine") {
    return cleaned;
  }

  // Never turn viral PCR ("PCR SARS-CoV-19", "PCR PANEL") into C-reactive protein
  if (/PCR\s*(?:SARS|COV|COVID|PANEL|VIRAL|INFLUENZA|VRS|MPOX)/i.test(cleaned)) {
    return cleaned;
  }

  for (const [pattern, replacement] of ANALYSIS_CANONICAL_REPLACEMENTS) {
    cleaned = cleaned.replace(pattern, replacement);
  }
  return cleaned.trim();
}

const SECONDARY_NOISE_PATTERNS = [
  "RAZON A/G",
  "CHCM",
  "HCM",
  "CONC.HB.CORP",
  "SO2C",
  "CO2 TOTAL",
  "DESEABLE",
  "INDICE DE RIESGO",
  "GLUCOSA PROMEDIO",
  "RECUENTO HEMATIES",
  "HEMATIES",
  "RDW",
  "BEECF",
  "GLOBULINAS",
  "N° DE INGRESO",
  "NO DE INGRESO",
  "NUMERO DE INGRESO",
  "MIDAS",
  "TIPO DE MUESTRA",
  "DIRECTOR TECNICO",
  "RESULTADO VIA WEB",
  "FECHA Y HORA",
  "VLDL",
  "BILIRRUBINA INDIRECTA",
];

const ZERO_IMMATURE_WBC_PATTERNS = [
  "BACILIFORMES",
  "MIELOCITOS",
  "JUVENILES",
  "BLASTOS",
  "PROMIELOCITOS",
  "BASOFILOS",
  "EOSINOFILOS",
  "MONOCITOS",
];

const CLINICAL_PRIORITY_LIST = [
  "HEMOGLOBINA",
  "HEMATOCRITO",
  "RECUENTO LEUCOCITOS",
  "SEGMENTADOS",
  "RECUENTO DE PLAQUETAS",
  "VCM",
  "HCM",
  "LINFOCITOS",
  "VHS",
  "PROTEINA C REACTIVA",
  "PROCALCITONINA",
  "TROPONINA",
  "NT-PROBNP",
  "BNP",
  "DIMERO D",
  "PROTROMBINA",
  "INR",
  "TTPK",
  "TTPA",
  "BUN",
  "CREATININA",
  "VFG",
  "SODIO",
  "POTASIO",
  "CLORO",
  "CALCIO",
  "FOSFORO",
  "MAGNESIO",
  "ACIDO URICO",
  "GLICEMIA",
  "HB GLICOSILADA",
  "COLESTEROL TOTAL",
  "LDL",
  "HDL",
  "TRIGLICERIDOS",
  "RAC",
  "RPC",
  "BILIRRUBINA TOTAL",
  "BILIRRUBINA DIRECTA",
  "GOT",
  "GPT",
  "GGT",
  "FOSFATASA ALCALINA",
  "ALBUMINA",
  "PROTEINAS TOTALES",
  "LDH",
  "LIPASA",
  "CK TOTAL",
  "TSH",
  "T4 LIBRE",
  "T4L",
  "T3",
  "FERRITINA",
  "VITAMINA B12",
  "VITAMINA D",
  "PH",
  "PCO2",
  "PO2",
  "HCO3",
  "LACTATO",
];

/** @param {unknown} canonicalName */
function getClinicalSortRank(canonicalName) {
  const upper = stripAccentsUpper(canonicalName);
  for (let i = 0; i < CLINICAL_PRIORITY_LIST.length; i += 1) {
    const token = CLINICAL_PRIORITY_LIST[i];
    if (upper === token || upper.startsWith(`${token} `) || upper.includes(token)) {
      return i;
    }
  }
  return CLINICAL_PRIORITY_LIST.length + 10;
}

/** @param {SyslabFindingLike | null | undefined} finding */
function isAdministrativeMetadataFinding(finding) {
  const upper = stripAccentsUpper(finding?.analysis || "");
  const resUpper = stripAccentsUpper(finding?.result || "");
  return (
    upper.includes("MIDAS") ||
    resUpper.includes("MIDAS") ||
    upper.includes("INGRESO") ||
    upper.includes("DIRECTOR TECNICO") ||
    upper.includes("RESULTADO VIA WEB") ||
    upper.includes("TIPO DE MUESTRA") ||
    upper === "HORA" ||
    upper === "DESEABLE" ||
    upper === "NORMAL" ||
    upper === "MUY ALTO" ||
    /^CONTROL\s+(?:BUENO|REGULAR|MALO|OPTIMO|SUBOPTIMO|DEFICIENTE|ADECUADO)/.test(upper) ||
    /^(?:NO\s+DIABETICO|PREDIABETES|DIABETES)$/.test(upper)
  );
}

/**
 * Analytes that must NOT be reported standalone in clinical summaries, Esenciales,
 * Alterados, or comparisons (available only when user explicitly clicks "Todos"):
 *  - Uremia / Urea (always report BUN only)
 *  - Standalone Creatininuria / Creatinuria / Creatinina en orina (only RAC & RPC should be reported)
 *  - Standalone urine ratio support rows (Microalbuminuria / Albuminuria / spot Proteinuria in ratio panels)
 * @param {SyslabFindingLike | null | undefined} finding
 * @param {string} canonicalAnalysis
 * @param {string} specimen
 */
function isSuppressedClinicalAnalyte(finding, canonicalAnalysis, specimen) {
  const canon = stripAccentsUpper(canonicalAnalysis);
  if (!canon || canon === "RAC" || canon === "RPC") return false;

  // Leave only BUN, never Uremia/Urea
  if (/^(?:UREMIA|UREA)(?:\s*\([^)]*\))?$/.test(canon)) return true;

  // Never report standalone Creatininuria / Creatinuria / Creatinina en orina
  if (
    /^CREATIN(?:IN)?URI[A]?$/.test(canon) ||
    /^CREATININA\s+(?:EN\s+)?ORIN/.test(canon) ||
    /^CREATININA\s+URINAR/.test(canon) ||
    (specimen === "urine" && canon.startsWith("CREATININ"))
  ) {
    return true;
  }

  // Never report standalone Microalbuminuria / spot Albuminuria / spot Proteinuria support components
  // (preserve explicit 24-hour urine protein collections like "Proteinuria en 24 horas")
  if (canon === "MICROALBUMINURIA" || canon === "ALBUMINURIA") return true;
  if (specimen === "urine" && canon === "ALBUMINA") return true;
  if (
    (canon === "PROTEINURIA" || canon === "PROTEINURIA AISLADA") &&
    !/24\s*H/i.test(`${finding?.section || ""} ${finding?.analysis || ""}`)
  ) {
    return true;
  }

  return false;
}

/**
 * Determines whether a finding belongs in the clean "Esenciales" clinical view.
 * Abnormal findings (`high`/`low`) are ALWAYS kept unless explicitly suppressed
 * (such as Uremia or standalone Creatininuria).
 * @param {SyslabFindingLike | null | undefined} finding
 * @param {string} [status]
 */
function isEssentialSyslabFinding(finding, status = "unknown") {
  if (isAdministrativeMetadataFinding(finding)) return false;
  const canonicalName = normalizeSyslabAnalysisName(finding?.analysis || "", finding?.section || "");
  const canon = stripAccentsUpper(canonicalName);
  if (!canon) return false;
  const specimen =
    canonicalName === "RAC" || canonicalName === "RPC"
      ? "ratio"
      : classifySyslabSpecimen(finding);
  if (isSuppressedClinicalAnalyte(finding, canonicalName, specimen)) return false;
  if (status === "high" || status === "low") return true;
  if (SECONDARY_NOISE_PATTERNS.some((p) => canon.includes(p))) return false;
  if (canon === "T. DE PROTROMBINA SEG" || canon === "T DE PROTROMBINA SEG") return false;
  // Hide benign negative/absent urine sediment rows in "Esenciales" (always visible in "Todos")
  if (specimen === "urine") {
    const resUp = stripAccentsUpper(finding?.result || "");
    if (
      resUp === "NO SE OBSERVA" ||
      resUp === "NO SE OBSERVAN" ||
      resUp === "NEGATIVO" ||
      resUp === "NORMAL" ||
      resUp === "ESCASAS" ||
      resUp === "0 -" ||
      resUp === "0"
    ) {
      return false;
    }
  }
  if (ZERO_IMMATURE_WBC_PATTERNS.some((p) => canon.includes(p))) {
    return false;
  }
  return true;
}

/** @param {string} specimen @param {string} canonicalAnalysis */
function specimenDedupeBucket(specimen, canonicalAnalysis) {
  if (canonicalAnalysis === "RAC" || canonicalAnalysis === "RPC") return "ratio";
  if (specimen === "urine") return "urine";
  if (specimen === "other-fluid") return "other-fluid";
  return "systemic";
}

/**
 * Deduplicates repeated analytes inside a single order (e.g. Creatinina appearing in both
 * `CREA + VFG` and `CREATININA`), enriches with normalized display fields, and sorts clinically.
 * @param {unknown} rawFindings
 * @returns {PreparedSyslabFinding[]}
 */
function prepareOrderFindings(rawFindings) {
  const list = Array.isArray(rawFindings) ? rawFindings : [];
  /** @type {Map<string, PreparedSyslabFinding>} */
  const byKey = new Map();

  for (const rawItem of list) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const raw = /** @type {SyslabFindingLike & Record<string, unknown>} */ (rawItem);
    if (!String(raw.result || "").trim()) continue;
    if (isAdministrativeMetadataFinding(raw)) continue;
    let canonicalAnalysis = normalizeSyslabAnalysisName(raw.analysis, raw.section);
    if (!canonicalAnalysis) continue;
    // Guard against qualitative dipstick "Leucocitos: Negativo" under `section: GENERAL`
    // being promoted into blood "Recuento Leucocitos"
    if (
      canonicalAnalysis === "Recuento Leucocitos" &&
      (raw.qualitative || !/\d/.test(String(raw.result || "")))
    ) {
      canonicalAnalysis = "Leucocitos";
    }
    const cleanUnit = normalizeSyslabUnit(raw.unit);
    /** @type {SyslabSpecimen} */
    const specimen =
      canonicalAnalysis === "RAC" || canonicalAnalysis === "RPC"
        ? "ratio"
        : classifySyslabSpecimen(raw);
    const status = evaluateFindingRange(raw.result, raw.refValue, raw.qualitative, cleanUnit);
    const suppressed = isSuppressedClinicalAnalyte(raw, canonicalAnalysis, specimen);
    const key = `${specimenDedupeBucket(specimen, canonicalAnalysis)}||${stripAccentsUpper(canonicalAnalysis)}`;

    const enriched = /** @type {PreparedSyslabFinding} */ ({
      ...raw,
      canonicalAnalysis,
      cleanUnit,
      specimen,
      status,
      suppressed,
      essential: !suppressed && isEssentialSyslabFinding(raw, status),
      rank: getClinicalSortRank(canonicalAnalysis),
    });

    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, enriched);
    } else {
      const existingScore = (existing.refValue ? 2 : 0) + (existing.cleanUnit ? 1 : 0);
      const nextScore = (enriched.refValue ? 2 : 0) + (enriched.cleanUnit ? 1 : 0);
      if (nextScore > existingScore) {
        byKey.set(key, enriched);
      }
    }
  }

  return [...byKey.values()].sort((a, b) => a.rank - b.rank);
}

export {
  normalizeSyslabUnit,
  parseSyslabMeasurement,
  evaluateFindingRange,
  classifySyslabSpecimen,
  fixSyslabEncodingGlitches,
  normalizeSyslabAnalysisName,
  isEssentialSyslabFinding,
  specimenDedupeBucket,
  prepareOrderFindings,
};
