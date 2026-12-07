/**
 * Shared lightweight Fake DOM harness for Node UI unit tests (zero jsdom / Playwright overhead).
 */

export function createClassList(initial = []) {
  const set = new Set(initial);
  return {
    add(...names) {
      for (const n of names) if (n) set.add(n);
    },
    remove(...names) {
      for (const n of names) set.delete(n);
    },
    toggle(name, force) {
      if (force === undefined) {
        if (set.has(name)) {
          set.delete(name);
          return false;
        }
        set.add(name);
        return true;
      }
      if (force) set.add(name);
      else set.delete(name);
      return Boolean(force);
    },
    contains(name) {
      return set.has(name);
    },
    toArray() {
      return [...set];
    },
  };
}

function matchSingleToken(n, token) {
  if (!n || n.nodeType !== 1) return false;
  if (token === "span:last-child") return n.tagName === "SPAN";
  if (token.startsWith("#")) {
    const idTarget = token.slice(1);
    return n.id === idTarget || n.attributes?.id === idTarget;
  }
  if (token.startsWith(".")) {
    const bIdx = token.indexOf("[");
    if (bIdx !== -1 && token.endsWith("]")) {
      return matchSingleToken(n, token.slice(0, bIdx)) && matchSingleToken(n, token.slice(bIdx));
    }
    const classes = token.split(".").filter(Boolean);
    return classes.every((c) => n.classList.contains(c));
  }
  if (token.startsWith("[") && token.endsWith("]")) {
    const inner = token.slice(1, -1);
    const eqIdx = inner.indexOf("=");
    if (eqIdx === -1) {
      if (inner.startsWith("data-")) {
        const camel = inner.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        if (n.dataset && camel in n.dataset) return true;
      }
      return inner in n.attributes;
    }
    if (inner[eqIdx - 1] === "*") {
      // Substring match, e.g. [class*='patient'] or tr[style*='background'].
      const attr = inner.slice(0, eqIdx - 1);
      const needle = inner.slice(eqIdx + 1).replace(/^["']|["']$/g, "");
      const actual = attr === "class" ? n.className : n.attributes?.[attr];
      return String(actual || "").includes(needle);
    }
    const k = inner.slice(0, eqIdx);
    const v = inner.slice(eqIdx + 1).replace(/^"|"$/g, "");
    if (k.startsWith("data-")) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      if (n.dataset && n.dataset[camel] === v) return true;
    }
    return n.attributes[k] === v;
  }
  if (token.includes("[") && token.endsWith("]")) {
    const bIdx = token.indexOf("[");
    return matchSingleToken(n, token.slice(0, bIdx)) && matchSingleToken(n, token.slice(bIdx));
  }
  if (token.includes(".") && !token.startsWith(".")) {
    const dIdx = token.indexOf(".");
    return matchSingleToken(n, token.slice(0, dIdx)) && matchSingleToken(n, token.slice(dIdx));
  }
  return n.tagName === token.toUpperCase();
}

function queryAll(root, selector) {
  const groups = String(selector || "")
    .split(",")
    .map((s) => s.trim().match(/(?:\[[^\]]*\]|[^\s])+/g) || [])
    .filter((g) => g.length > 0);
  if (!groups.length) return [];

  const out = [];
  const matchesGroup = (node, ancestors, parts) => {
    if (!matchSingleToken(node, parts[parts.length - 1])) return false;
    if (parts.length === 1) return true;
    let aIdx = ancestors.length - 1;
    for (let pIdx = parts.length - 2; pIdx >= 0; pIdx -= 1) {
      let found = false;
      while (aIdx >= 0) {
        if (matchSingleToken(ancestors[aIdx], parts[pIdx])) {
          found = true;
          aIdx -= 1;
          break;
        }
        aIdx -= 1;
      }
      if (!found) return false;
    }
    return true;
  };

  const walk = (n, ancestors) => {
    for (const c of n.children || []) {
      if (c.nodeType !== 1) continue;
      if (groups.some((parts) => matchesGroup(c, ancestors, parts))) {
        out.push(c);
      }
      walk(c, [...ancestors, c]);
    }
  };
  walk(root, [root]);
  return out;
}

export function createFakeElement(tag) {
  const listeners = new Map();
  let _className = "";
  let _textContent = "";
  const classList = createClassList();

  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    get className() {
      return _className || classList.toArray().join(" ");
    },
    set className(val) {
      _className = String(val || "");
      const parts = _className.split(/\s+/).filter(Boolean);
      for (const existing of classList.toArray()) classList.remove(existing);
      for (const p of parts) classList.add(p);
    },
    classList,
    get textContent() {
      return _textContent;
    },
    set textContent(val) {
      _textContent = val == null ? "" : String(val);
      this.children = [];
    },
    value: "",
    checked: false,
    src: "",
    alt: "",
    hidden: false,
    disabled: false,
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 0,
    dataset: {},
    attributes: {},
    children: [],
    parentNode: null,
    style: {
      setProperty(k, v) {
        this[k] = v;
      },
    },
    id: "",
    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if (k === "id") this.id = String(v);
      if (k === "class") this.className = String(v);
      if (k === "value") this.value = String(v);
      if (k === "checked") this.checked = true;
      if (k === "disabled") this.disabled = true;
      if (k === "hidden") this.hidden = true;
    },
    removeAttribute(k) {
      delete this.attributes[k];
      if (k === "src") this.src = "";
      if (k === "hidden") this.hidden = false;
    },
    getAttribute(k) {
      return this.attributes[k] ?? null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, evt = {}) {
      const event = { target: node, currentTarget: node, stopPropagation() {}, preventDefault() {}, ...evt };
      for (const fn of listeners.get(type) || []) fn(event);
    },
    click(evt = {}) {
      this.dispatch("click", evt);
    },
    focus() {},
    select() {},
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 400, height: 600 };
    },
    closest(selector) {
      const parts = String(selector || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      let cur = node;
      while (cur) {
        if (parts.some((p) => matchSingleToken(cur, p))) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    insertBefore(child, refNode) {
      if (!child) return child;
      child.parentNode = this;
      const idx = this.children.indexOf(refNode);
      if (idx === -1) this.children.push(child);
      else this.children.splice(idx, 0, child);
      return child;
    },
    appendChild(child) {
      if (!child) return child;
      if (child.nodeType === 11) {
        for (const c of child.children) this.appendChild(c);
        child.children = [];
        return child;
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    append(...items) {
      for (const it of items) {
        if (typeof it === "string") this.appendChild({ nodeType: 3, textContent: it });
        else if (it) this.appendChild(it);
      }
    },
    replaceChildren(...items) {
      this.children = [];
      for (const it of items) this.appendChild(it);
    },
    remove() {
      if (!this.parentNode) return;
      this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      this.parentNode = null;
    },
    contains(target) {
      if (target === this) return true;
      return this.children.some((c) => typeof c.contains === "function" && c.contains(target));
    },
    querySelectorAll(sel) {
      return queryAll(this, sel);
    },
    querySelector(sel) {
      return queryAll(this, sel)[0] || null;
    },
    closest(sel) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (matchSingleToken(cur, sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
  };

  return node;
}

export function collectText(node) {
  if (!node) return "";
  if (node.nodeType === 3) return node.textContent;
  return [node.textContent || "", ...(node.children || []).map(collectText)]
    .filter(Boolean)
    .join(" ");
}

export function installFakeDom({ mockBlobUrls = false, blobPrefix = "blob:test-" } = {}) {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevCreateObj = URL.createObjectURL;
  const prevRevokeObj = URL.revokeObjectURL;

  const docListeners = new Map();
  const winListeners = new Map();
  const createdBlobs = [];
  const revokedBlobs = [];
  let blobSeq = 0;

  const fakeDoc = {
    head: createFakeElement("head"),
    body: createFakeElement("body"),
    querySelector(sel) {
      return this.body.querySelector(sel);
    },
    querySelectorAll(sel) {
      return this.body.querySelectorAll(sel);
    },
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    createElement: createFakeElement,
    createElementNS: (_ns, tag) => createFakeElement(tag),
    createDocumentFragment: () => ({
      nodeType: 11,
      children: [],
      appendChild(c) {
        this.children.push(c);
        return c;
      },
      append(...items) {
        for (const c of items) {
          if (c) this.children.push(c);
        }
      },
    }),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatch(type, evt = {}) {
      for (const fn of docListeners.get(type) || []) fn(evt);
    },
  };

  const fakeWin = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    open() {
      return null;
    },
  };

  globalThis.document = /** @type {any} */ (fakeDoc);
  globalThis.window = /** @type {any} */ (fakeWin);

  if (mockBlobUrls) {
    URL.createObjectURL = () => {
      blobSeq += 1;
      const url = `${blobPrefix}${blobSeq}`;
      createdBlobs.push(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      revokedBlobs.push(url);
    };
  }

  return {
    fakeDoc,
    fakeWin,
    docListeners,
    winListeners,
    createdBlobs,
    revokedBlobs,
    dispatchDoc(type, evt = {}) {
      fakeDoc.dispatch(type, evt);
    },
    restore() {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
      if (mockBlobUrls) {
        URL.createObjectURL = prevCreateObj;
        URL.revokeObjectURL = prevRevokeObj;
      }
    },
  };
}
