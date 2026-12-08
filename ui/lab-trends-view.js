// @ts-check
/**
 * Pure stateless DOM + SVG sparkline renderer for Longitudinal Lab Trends &
 * Race-Free CKD-EPI 2021 eGFR inside the SYSLAB modal.
 *
 * Security & visual invariants:
 *  - Strictly zero `innerHTML`: SVG sparklines built with `document.createElementNS`.
 *  - Zero external chart libraries; responsive 2-column card grid styled with design tokens.
 */
import { el, svgIcon } from "./dom.js";
import { buildLabTrendSeries, formatLabTrendsSummary } from "../lib/clinical/lab-trends.js";

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * @typedef {{
 *   value: number,
 *   displayValue: string,
 *   shortDate: string,
 *   status?: string,
 * }} LabTrendPoint
 *
 * @typedef {{
 *   id: string,
 *   label: string,
 *   unit: string,
 *   points?: LabTrendPoint[],
 *   latest: LabTrendPoint,
 *   refRange?: { low?: number | null, high?: number | null } | null,
 *   isAlert?: boolean,
 *   isWorsening?: boolean,
 *   higherIsWorse?: boolean | null,
 *   deltaDisplay?: string,
 *   spanLabel?: string,
 *   kdigoStage?: string,
 *   kdigoStageLabel?: string,
 * }} LabTrendSeries
 *
 * @typedef {{
 *   trendsOpen?: boolean,
 *   trendsLoading?: boolean,
 *   orders?: unknown[],
 *   detailsCache: { get: (key: string) => unknown } | Map<string, unknown> | Record<string, unknown>,
 *   canSendToAnamnesis?: boolean,
 *   [key: string]: unknown,
 * }} LabTrendsViewState
 *
 * @typedef {{
 *   onCopy: (text: string, msg: string) => void,
 *   onSendToAnamnesis?: (text: string) => void,
 *   [key: string]: unknown,
 * }} LabTrendsActions
 */

/** @param {string} tag @param {Record<string, string | number>} attrs */
function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  return node;
}

/** @param {string} stage */
function kdigoBadgeClass(stage) {
  if (stage === "G1" || stage === "G2") return "badge-teal";
  if (stage === "G3a" || stage === "G3b") return "badge-amber";
  return "badge-red";
}

/**
 * Builds a clean inline SVG sparkline (`144×36`) with optional shaded reference band.
 * @param {LabTrendSeries} series
 */
function buildSparklineSvg(series) {
  const W = 144;
  const H = 36;
  const padX = 6;
  const padY = 5;
  const plotW = W - padX * 2;
  const plotH = H - padY * 2;

  const pts = series.points || [];
  const vals = pts.map((p) => p.value);
  let yMin = Math.min(...vals);
  let yMax = Math.max(...vals);

  const refLow = series.refRange?.low;
  const refHigh = series.refRange?.high;
  if (typeof refLow === "number" && Number.isFinite(refLow)) yMin = Math.min(yMin, refLow);
  if (typeof refHigh === "number" && Number.isFinite(refHigh)) yMax = Math.max(yMax, refHigh);
  if (series.id === "egfr") {
    yMin = Math.min(yMin, 15);
    yMax = Math.max(yMax, 95);
  }

  const span = yMax - yMin;
  const margin = span > 0 ? span * 0.14 : Math.max(Math.abs(yMax) * 0.15, 1);
  const lo = yMin - margin;
  const hi = yMax + margin;
  const toY = (/** @type {number} */ v) => {
    const t = (v - lo) / (hi - lo || 1);
    return Number((padY + plotH * (1 - t)).toFixed(1));
  };

  const svg = svgEl("svg", {
    class: "lab-sparkline-svg",
    viewBox: `0 0 ${W} ${H}`,
    width: W,
    height: H,
    "aria-hidden": "true",
    focusable: "false",
  });

  // Shaded reference band (normal target zone)
  const bandLow = typeof refLow === "number" && Number.isFinite(refLow) ? refLow : lo;
  const bandHigh = typeof refHigh === "number" && Number.isFinite(refHigh) ? refHigh : hi;
  if (bandHigh > bandLow && (refLow != null || refHigh != null)) {
    const topY = Math.max(padY, toY(Math.min(bandHigh, hi)));
    const botY = Math.min(padY + plotH, toY(Math.max(bandLow, lo)));
    if (botY > topY) {
      svg.appendChild(
        svgEl("rect", {
          class: "lab-sparkline-ref",
          x: padX,
          y: topY.toFixed(1),
          width: plotW,
          height: (botY - topY).toFixed(1),
          rx: 2,
        })
      );
    }
  }

  // Reference threshold hairline for eGFR 60 mL/min
  if (series.id === "egfr") {
    const y60 = toY(60);
    if (y60 >= padY && y60 <= padY + plotH) {
      svg.appendChild(
        svgEl("line", {
          class: "lab-sparkline-threshold",
          x1: padX,
          x2: W - padX,
          y1: y60,
          y2: y60,
          "stroke-dasharray": "2 2",
        })
      );
    }
  }

  // Plot coordinates (chronological x spacing; single point centered)
  const coords = pts.map((p, idx) => {
    const x =
      pts.length === 1
        ? W / 2
        : padX + (plotW * idx) / (pts.length - 1);
    return { x: Number(x.toFixed(1)), y: toY(p.value), point: p };
  });

  if (coords.length >= 2) {
    svg.appendChild(
      svgEl("polyline", {
        class: `lab-sparkline-line${series.isAlert ? " is-alert" : ""}`,
        fill: "none",
        points: coords.map((c) => `${c.x},${c.y}`).join(" "),
      })
    );
  }

  coords.forEach((c, idx) => {
    const isLatest = idx === coords.length - 1;
    const isPointAlert = c.point.status === "high" || c.point.status === "low";
    svg.appendChild(
      svgEl("circle", {
        class: `lab-sparkline-dot${isLatest ? " is-latest" : ""}${isPointAlert ? " is-alert" : ""}`,
        cx: c.x,
        cy: c.y,
        r: isLatest ? 3.2 : 2.1,
      })
    );
  });

  return svg;
}

/** @param {LabTrendSeries} series */
function buildTrendCard(series) {
  const isEgfr = series.id === "egfr";
  const latest = series.latest;
  const pts = series.points || [];

  const titleBadges = [];
  if (isEgfr && series.kdigoStage) {
    titleBadges.push(
      el("span", {
        className: `badge ${kdigoBadgeClass(series.kdigoStage)}`,
        title: `${series.kdigoStage} — ${series.kdigoStageLabel || ""}`,
        text: series.kdigoStage,
      })
    );
  } else if (pts.length >= 2) {
    titleBadges.push(
      el("span", {
        className: "lab-trend-count",
        text: `${pts.length} med.`,
      })
    );
  }

  const deltaTone =
    !series.deltaDisplay
      ? ""
      : series.isWorsening
        ? " is-worse"
        : series.higherIsWorse != null
          ? " is-better"
          : " is-neutral";

  const dateFooter =
    pts.length >= 2
      ? el("div", { className: "lab-trend-dates" }, [
          el("span", { text: pts[0].shortDate }),
          el("span", { text: latest.shortDate }),
        ])
      : el("div", { className: "lab-trend-dates is-single" }, [
          el("span", { text: latest.shortDate || "Último control" }),
        ]);

  const pointsTooltip = pts
    .map((p) => `${p.shortDate}: ${p.displayValue} ${series.unit}`.trim())
    .join(" · ");

  return el(
    "article",
    {
      className: `lab-trend-card${isEgfr ? " is-egfr" : ""}${series.isAlert ? " is-alert" : ""}`,
      dataset: { labTrendId: series.id },
      title: pointsTooltip,
    },
    [
      el("div", { className: "lab-trend-card-head" }, [
        el("span", { className: "lab-trend-name", text: series.label }),
        ...titleBadges,
      ]),
      el("div", { className: "lab-trend-metric-row" }, [
        el("span", {
          className: `lab-trend-value${series.isAlert ? " is-alert" : ""}`,
          text: latest.displayValue,
        }),
        series.unit && el("span", { className: "lab-trend-unit", text: series.unit }),
        series.deltaDisplay &&
          el("span", {
            className: `lab-trend-delta${deltaTone}`,
            title: series.spanLabel ? `Cambio previo (${series.spanLabel})` : "Cambio respecto a control previo",
            text: series.spanLabel ? `${series.deltaDisplay} (${series.spanLabel})` : series.deltaDisplay,
          }),
      ]),
      el("div", { className: "lab-trend-spark-wrap" }, [buildSparklineSvg(series)]),
      dateFooter,
    ]
  );
}

/**
 * Renders the inline Longitudinal Lab Trends + CKD-EPI 2021 panel inside SYSLAB modal.
 * @param {LabTrendsViewState} view
 * @param {LabTrendsActions} actions
 */
export function buildLabTrendsPanel(view, actions) {
  if (!view.trendsOpen) return null;

  const trendsError = typeof view.trendsError === "string" ? view.trendsError : "";
  const currentAtt = /** @type {{ birthDateRaw?: string, ageText?: string, sexLabel?: string } | null | undefined} */ (
    view.currentAtt
  );
  const trendsAgeOverride =
    typeof view.trendsAgeOverride === "string" || typeof view.trendsAgeOverride === "number"
      ? view.trendsAgeOverride
      : null;
  const trendsSexOverride =
    typeof view.trendsSexOverride === "string" ? view.trendsSexOverride : "";
  const onCloseTrends =
    typeof actions.onCloseTrends === "function"
      ? /** @type {() => void} */ (actions.onCloseTrends)
      : undefined;
  const onTrendsAgeChange =
    typeof actions.onTrendsAgeChange === "function"
      ? /** @type {(val: string) => void} */ (actions.onTrendsAgeChange)
      : null;
  const onTrendsSexChange =
    typeof actions.onTrendsSexChange === "function"
      ? /** @type {(val: string) => void} */ (actions.onTrendsSexChange)
      : null;

  const headerNode = el("div", { className: "syslab-compare-head lab-trends-head" }, [
    el("div", { className: "lab-trends-title-wrap" }, [
      svgIcon("trendingUp", 13),
      el("span", { className: "syslab-compare-title", text: "Tendencias y VFG (CKD-EPI 2021)" }),
    ]),
    el("div", { className: "lab-trends-head-actions" }, [
      el("button", {
        className: "syslab-mini-btn",
        type: "button",
        dataset: { syslabAction: "close-trends" },
        title: "Cerrar panel de tendencias",
        "aria-label": "Cerrar panel de tendencias",
        icon: ["close", 11],
        onClick: onCloseTrends,
      }),
    ]),
  ]);

  if (view.trendsLoading) {
    return el("section", { className: "syslab-compare-panel lab-trends-panel", dataset: { syslabTrends: "1" } }, [
      headerNode,
      el("div", { className: "mmrad-inline-loading" }, [
        el("span", { className: "spinner spinner-xs" }),
        el("span", { text: "Construyendo curvas longitudinales y VFG (CKD-EPI 2021)…" }),
      ]),
    ]);
  }

  if (trendsError) {
    return el("section", { className: "syslab-compare-panel lab-trends-panel", dataset: { syslabTrends: "1" } }, [
      headerNode,
      el("div", { className: "inline-error", text: trendsError }),
    ]);
  }

  const patient = {
    birthDateRaw: currentAtt?.birthDateRaw || "",
    ageText: currentAtt?.ageText || "",
    ageYears:
      trendsAgeOverride != null && trendsAgeOverride !== ""
        ? Number(trendsAgeOverride)
        : undefined,
    sexLabel: trendsSexOverride || currentAtt?.sexLabel || "",
  };

  const report = buildLabTrendSeries({
    orders: view.orders || [],
    detailsMap: view.detailsCache,
    patient,
  });

  const summaryText = formatLabTrendsSummary(report);
  const metaParts = [
    `${report.analyzedOrdersCount} ${report.analyzedOrdersCount === 1 ? "orden analizada" : "órdenes analizadas"}`,
    report.dateSpanLabel,
    report.patientDemographics.ageYears != null ? `${report.patientDemographics.ageYears}a` : "",
    report.patientDemographics.sexLabel,
  ].filter(Boolean);

  const actionRow = el("div", { className: "lab-trends-toolbar" }, [
    el("span", { className: "lab-trends-meta", text: metaParts.join(" · ") }),
    summaryText &&
      el("div", { className: "lab-trends-copy-actions" }, [
        el("button", {
          className: "syslab-mini-btn is-accent",
          type: "button",
          dataset: { syslabAction: "copy-trends" },
          title: "Copiar línea clínica de tendencias y VFG (CKD-EPI 2021)",
          iconText: ["copy", "Copiar", 10],
          onClick: () => actions.onCopy(summaryText, "Tendencias Lab HHR + VFG copiadas"),
        }),
        view.canSendToAnamnesis &&
          el("button", {
            className: "syslab-mini-btn",
            type: "button",
            dataset: { syslabAction: "trends-to-anamnesis" },
            title: "Enviar tendencias de laboratorio al editor de anamnesis abierto",
            iconText: ["edit", "A Anamnesis", 10],
            onClick: () => actions.onSendToAnamnesis?.(summaryText),
          }),
      ]),
  ]);

  // Lightweight fallback inputs ONLY when Eloísa record lacks age or sex for CKD-EPI 2021
  const demoFallbackNode = report.egfrMissingDemographics
    ? el("div", { className: "lab-trends-demo-bar", dataset: { labTrendsDemoFallback: "1" } }, [
        el("span", {
          className: "lab-trends-demo-hint",
          text: "Completa edad/sexo para calcular VFG CKD-EPI 2021:",
        }),
        el("input", {
          className: "lab-trends-age-input",
          type: "number",
          min: "18",
          max: "120",
          placeholder: "Edad",
          "aria-label": "Edad en años para CKD-EPI 2021",
          value: trendsAgeOverride ?? (report.patientDemographics.ageYears ?? ""),
          onInput: (/** @type {Event} */ e) =>
            onTrendsAgeChange?.(/** @type {HTMLInputElement} */ (e.target).value),
        }),
        el("button", {
          className: `syslab-seg-btn${(trendsSexOverride || report.patientDemographics.sexLabel) === "Mujer" ? " is-active" : ""}`,
          type: "button",
          dataset: { labTrendsSex: "Mujer" },
          text: "Mujer",
          onClick: () => onTrendsSexChange?.("Mujer"),
        }),
        el("button", {
          className: `syslab-seg-btn${(trendsSexOverride || report.patientDemographics.sexLabel) === "Hombre" ? " is-active" : ""}`,
          type: "button",
          dataset: { labTrendsSex: "Hombre" },
          text: "Hombre",
          onClick: () => onTrendsSexChange?.("Hombre"),
        }),
      ])
    : null;

  const contentNode =
    report.series.length === 0
      ? el("div", {
          className: "mmrad-empty-note",
          text: "No se detectaron parámetros longitudinales cuantitativos en las órdenes analizadas.",
        })
      : el(
          "div",
          { className: "lab-trends-grid" },
          report.series.map((s) => buildTrendCard(s))
        );

  return el(
    "section",
    { className: "syslab-compare-panel lab-trends-panel", dataset: { syslabTrends: "1" } },
    [headerNode, actionRow, demoFallbackNode, contentNode].filter(Boolean)
  );
}
