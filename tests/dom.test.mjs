import test from "node:test";
import assert from "node:assert/strict";
import { buildHighlightedNodes, el } from "../ui/dom.js";

function installMinimalDomStub() {
  const prev = globalThis.document;
  globalThis.document = {
    createTextNode(text) {
      return { nodeType: 3, textContent: String(text) };
    },
    createElement(tag) {
      const node = {
        nodeType: 1,
        tagName: tag.toUpperCase(),
        className: "",
        textContent: "",
        dataset: {},
        attributes: {},
        children: [],
        setAttribute(k, v) {
          this.attributes[k] = String(v);
        },
        addEventListener() {},
        appendChild(child) {
          this.children.push(child);
          return child;
        },
      };
      return node;
    },
  };
  return () => {
    globalThis.document = prev;
  };
}

test("buildHighlightedNodes matches accent-insensitively and merges overlapping tokens", () => {
  const restore = installMinimalDomStub();
  try {
    const nodes = buildHighlightedNodes("Cefalea por Migraña clásica", "migrana mig");
    assert.equal(nodes.length, 3);
    assert.equal(nodes[0].textContent, "Cefalea por ");
    assert.equal(nodes[1].tagName, "MARK");
    assert.equal(nodes[1].className, "search-hit");
    assert.equal(nodes[1].textContent, "Migraña");
    assert.equal(nodes[2].textContent, " clásica");

    // 1-char query ignored
    const single = buildHighlightedNodes("Hipertensión", "h");
    assert.equal(single.length, 1);
    assert.equal(single[0].nodeType, 3);
  } finally {
    restore();
  }
});

test("buildHighlightedNodes and el stay strictly XSS-safe via textContent", () => {
  const restore = installMinimalDomStub();
  try {
    const payload = '<img src=x onerror="alert(1)">';
    const nodes = buildHighlightedNodes(payload, "onerror");
    assert.equal(nodes.some((n) => n.tagName === "IMG"), false);
    const reconstructed = nodes.map((n) => n.textContent).join("");
    assert.equal(reconstructed, payload);
    assert.equal(nodes.find((n) => n.tagName === "MARK")?.textContent, "onerror");

    const div = el("div", { text: payload });
    assert.equal(div.textContent, payload);
    assert.equal(div.children.length, 0);
  } finally {
    restore();
  }
});
