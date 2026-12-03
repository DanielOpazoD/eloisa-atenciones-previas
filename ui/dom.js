/**
 * Safe DOM creation & clinical UX helpers (strictly XSS-safe: textContent only).
 */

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
