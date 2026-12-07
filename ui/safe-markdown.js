/**
 * XSS-safe renderer for LLM clinical prose: headings, bullets, numbered items and
 * bold spans become DOM nodes (`textContent` only, zero HTML string injection).
 */
import { el } from "./dom.js";

/**
 * Renders bold inline spans (`**text**`) strictly as Text + <strong> DOM nodes (XSS-safe).
 * @param {string} line
 * @returns {Array<Node|string>}
 */
function renderInlineBoldNodes(line) {
  const nodes = [];
  const str = String(line || "");
  const re = /\*\*([^*]+)\*\*/g;
  let lastIdx = 0;
  let m;
  while ((m = re.exec(str)) !== null) {
    if (m.index > lastIdx) nodes.push(str.slice(lastIdx, m.index));
    nodes.push(el("strong", { text: m[1] }));
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < str.length) nodes.push(str.slice(lastIdx));
  return nodes.length ? nodes : [str];
}

/**
 * Renders structured LLM clinical prose (headings, bullets, numbered items, paragraphs)
 * into strictly XSS-safe DOM elements (zero HTML string injection).
 * @param {string} markdown
 * @returns {HTMLElement[]}
 */
export function renderSafeMarkdownNodes(markdown) {
  const lines = String(markdown || "").replace(/\r\n/g, "\n").split("\n");
  /** @type {HTMLElement[]} */
  const blocks = [];
  /** @type {HTMLElement|null} */
  let currentList = null;
  let currentListTag = "";

  const flushList = () => {
    if (currentList) {
      blocks.push(currentList);
      currentList = null;
      currentListTag = "";
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushList();
      continue;
    }

    const headingMatch = trimmed.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch) {
      flushList();
      blocks.push(el("h4", { className: "ai-md-h" }, renderInlineBoldNodes(headingMatch[1])));
      continue;
    }

    const bulletMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch) {
      if (!currentList || currentListTag !== "ul") {
        flushList();
        currentList = el("ul", { className: "ai-md-list" });
        currentListTag = "ul";
      }
      if (currentList) {
        currentList.appendChild(el("li", {}, renderInlineBoldNodes(bulletMatch[1])));
      }
      continue;
    }

    const numMatch = trimmed.match(/^\d+[.)]\s+(.+)$/);
    if (numMatch) {
      if (!currentList || currentListTag !== "ol") {
        flushList();
        currentList = el("ol", { className: "ai-md-list" });
        currentListTag = "ol";
      }
      if (currentList) {
        currentList.appendChild(el("li", {}, renderInlineBoldNodes(numMatch[1])));
      }
      continue;
    }

    flushList();
    blocks.push(el("p", { className: "ai-md-p" }, renderInlineBoldNodes(trimmed)));
  }

  flushList();
  return blocks;
}
