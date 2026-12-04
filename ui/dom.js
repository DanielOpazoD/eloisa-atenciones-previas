/**
 * Safe DOM creation & clinical UX helpers (strictly XSS-safe: textContent only).
 */

const SVG_NS = "http://www.w3.org/2000/svg";

const ICON_PATHS = {
  printer: [
    "M6 9V2h12v7",
    "M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2",
    "M6 14h12v8H6z",
  ],
  history: [
    "M3 12a9 9 0 1 0 3-6.7L3 8",
    "M3 3v5h5",
    "M12 7v5l3 2",
  ],
  download: [
    "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4",
    "M7 10l5 5 5-5",
    "M12 15V3",
  ],
  external: [
    "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6",
    "M15 3h6v6",
    "M10 14L21 3",
  ],
  mine: [
    "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",
    "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
    "M16 11l2 2 4-4",
  ],
  unlock: [
    "M7 11V7a5 5 0 0 1 9.9-1",
    "M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z",
  ],
};

export function svgIcon(name, size = 13) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of ICON_PATHS[name] || []) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

export function el(tag, attrs = {}, children = []) {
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

export function debounce(fn, waitMs = 120) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), waitMs);
  };
}

export async function copyTextToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}

/**
 * Safely splits text into Text nodes and <mark class="search-hit"> elements
 * matching accent-insensitive search tokens without ever touching innerHTML.
 */
export function buildHighlightedNodes(text, query) {
  const str = String(text ?? "");
  const rawTokens = String(query ?? "")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  if (!str || !rawTokens.length) {
    return [document.createTextNode(str)];
  }

  // Build accent-stripped index map back to original string indices
  const chars = Array.from(str);
  const normChars = [];
  const origIndex = [];
  let cursor = 0;
  for (const ch of chars) {
    const stripped = ch
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    for (let j = 0; j < stripped.length; j += 1) {
      normChars.push(stripped[j]);
      origIndex.push(cursor);
    }
    cursor += ch.length;
  }
  const normStr = normChars.join("");

  // Collect matched spans [start, end) in original string coordinates
  const spans = [];
  for (const tok of rawTokens) {
    let from = 0;
    while (from < normStr.length) {
      const idx = normStr.indexOf(tok, from);
      if (idx === -1) break;
      const startOrig = origIndex[idx];
      const endIdx = idx + tok.length;
      const endOrig =
        endIdx < origIndex.length ? origIndex[endIdx] : str.length;
      if (endOrig > startOrig) {
        spans.push([startOrig, endOrig]);
      }
      from = idx + tok.length;
    }
  }

  if (!spans.length) {
    return [document.createTextNode(str)];
  }

  // Merge overlapping spans
  spans.sort((a, b) => a[0] - b[0]);
  const merged = [spans[0]];
  for (let i = 1; i < spans.length; i += 1) {
    const prev = merged[merged.length - 1];
    const curr = spans[i];
    if (curr[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], curr[1]);
    } else {
      merged.push(curr);
    }
  }

  const out = [];
  let pos = 0;
  for (const [s, e] of merged) {
    if (s > pos) out.push(document.createTextNode(str.slice(pos, s)));
    const mark = document.createElement("mark");
    mark.className = "search-hit";
    mark.textContent = str.slice(s, e);
    out.push(mark);
    pos = e;
  }
  if (pos < str.length) {
    out.push(document.createTextNode(str.slice(pos)));
  }
  return out;
}
