// Unit tests for ui/print-host.js (full-tab print host for HTML clinical documents).
// Verifies strict same-origin blob enforcement, expired/corrupt payload handling,
// manual reprint & keyboard shortcut, download & pagehide cleanup, and print fallback paths.
// 100% synthetic data — ZERO PHI.
import test from "node:test";
import assert from "node:assert/strict";
import {
  initPrintHost,
  parsePrintHash,
  isSameOriginBlobUrl,
} from "../ui/print-host.js";
import { createFakeElement, installFakeDom } from "./helpers/fake-dom.mjs";

const EXT_ORIGIN = "chrome-extension://test-eloisa-ext";
const VALID_SRC = `blob:${EXT_ORIGIN}/doc-print-test-1`;

function createPrintHostHarness({
  hash = `#src=${encodeURIComponent(VALID_SRC)}&title=${encodeURIComponent("Orden de laboratorio")}&file=${encodeURIComponent("Orden_Lab_Prueba.html")}`,
  origin = EXT_ORIGIN,
  omitFrame = false,
  minimalDom = false,
  frameContentWindow = undefined,
  winPrint = undefined,
  winFocus = undefined,
  winClose = undefined,
  revokeThrows = false,
  createThrows = false,
} = {}) {
  const printTitle = createFakeElement("span");
  printTitle.id = "printTitle";
  const printStatus = createFakeElement("div");
  printStatus.id = "printStatus";
  const printFrame = createFakeElement("iframe");
  printFrame.id = "printFrame";
  printFrame.classList.add("hidden");

  const calls = {
    frameFocus: 0,
    framePrint: 0,
    winFocus: 0,
    winPrint: 0,
    winClose: 0,
    created: [],
    revoked: [],
    downloads: [],
  };

  if (frameContentWindow !== undefined) {
    printFrame.contentWindow = frameContentWindow;
  } else {
    printFrame.contentWindow = {
      focus() {
        calls.frameFocus += 1;
      },
      print() {
        calls.framePrint += 1;
      },
    };
  }

  const btnHostPrint = createFakeElement("button");
  btnHostPrint.id = "btnHostPrint";
  btnHostPrint.disabled = true;

  const btnHostDownload = createFakeElement("button");
  btnHostDownload.id = "btnHostDownload";
  btnHostDownload.disabled = true;

  const btnHostClose = createFakeElement("button");
  btnHostClose.id = "btnHostClose";

  const byId = minimalDom
    ? { printFrame: omitFrame ? null : printFrame }
    : {
        printTitle,
        printStatus,
        printFrame: omitFrame ? null : printFrame,
        btnHostPrint,
        btnHostDownload,
        btnHostClose,
      };

  const body = createFakeElement("body");
  const doc = {
    title: "",
    body,
    getElementById(id) {
      return byId[id] || null;
    },
    createElement(tag) {
      const node = createFakeElement(tag);
      if (tag === "a") {
        const origClick = node.click.bind(node);
        node.click = (evt) => {
          calls.downloads.push({ href: node.href, download: node.download });
          origClick(evt);
        };
      }
      return node;
    },
  };

  const winListeners = new Map();
  const win = {
    location: origin === null ? null : { origin, hash },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    dispatch(type, evt = {}) {
      let defaultPrevented = false;
      const event = {
        preventDefault() {
          defaultPrevented = true;
        },
        ...evt,
      };
      for (const fn of winListeners.get(type) || []) fn(event);
      return { defaultPrevented };
    },
    close: winClose === null ? undefined : winClose || (() => { calls.winClose += 1; }),
    focus: winFocus === null ? undefined : winFocus || (() => { calls.winFocus += 1; }),
    print: winPrint === null ? undefined : winPrint || (() => { calls.winPrint += 1; }),
  };

  let seq = 0;
  const urlApi = {
    createObjectURL(_blob) {
      if (createThrows) throw new Error("blob allocation failed");
      seq += 1;
      const url = `blob:${EXT_ORIGIN}/local-${seq}`;
      calls.created.push(url);
      return url;
    },
    revokeObjectURL(url) {
      calls.revoked.push(url);
      if (revokeThrows) throw new Error("already revoked");
    },
  };

  const okFetch = async () => ({
    ok: true,
    blob: async () => new Blob(["<!doctype html><html><body>OK</body></html>"], { type: "text/html" }),
  });

  return {
    doc,
    win,
    urlApi,
    okFetch,
    calls,
    els: { printTitle, printStatus, printFrame, btnHostPrint, btnHostDownload, btnHostClose },
  };
}

test("parsePrintHash and isSameOriginBlobUrl parse hash params and enforce strict same-origin blob policy", () => {
  assert.deepEqual(parsePrintHash(""), { src: "", title: "", fileName: "" });
  assert.deepEqual(parsePrintHash(/** @type {string} */ (/** @type {unknown} */ (null))), {
    src: "",
    title: "",
    fileName: "",
  });

  assert.deepEqual(
    parsePrintHash(`#src=${encodeURIComponent(` ${VALID_SRC} `)}&title=Orden%20Lab%20&file=%20lab.html%20`),
    { src: VALID_SRC, title: "Orden Lab", fileName: "lab.html" }
  );
  assert.deepEqual(
    parsePrintHash(`src=${encodeURIComponent(VALID_SRC)}&title=Ficha`),
    { src: VALID_SRC, title: "Ficha", fileName: "" }
  );

  assert.equal(isSameOriginBlobUrl(VALID_SRC, EXT_ORIGIN), true);
  assert.equal(isSameOriginBlobUrl("", EXT_ORIGIN), false);
  assert.equal(isSameOriginBlobUrl(VALID_SRC, ""), false);
  assert.equal(isSameOriginBlobUrl("blob:chrome-extension://other-ext/123", EXT_ORIGIN), false);
  assert.equal(isSameOriginBlobUrl("https://evil.example/doc.html", EXT_ORIGIN), false);
  assert.equal(isSameOriginBlobUrl("javascript:alert(1)", EXT_ORIGIN), false);
  assert.equal(isSameOriginBlobUrl("data:text/html,<h1>x</h1>", EXT_ORIGIN), false);
});

test("initPrintHost fails closed on missing DOM, invalid/missing/cross-origin source, or unavailable print environment", async () => {
  assert.deepEqual(await initPrintHost(), { ok: false, reason: "no_dom" });
  assert.deepEqual(await initPrintHost({ doc: null, win: null }), { ok: false, reason: "no_dom" });

  // Missing hash/src -> defaults title and rejects with invalid_source
  const missingHash = createPrintHostHarness({ hash: "" });
  let fetchCalled = false;
  const resMissing = await initPrintHost({
    doc: /** @type {Document} */ (/** @type {unknown} */ (missingHash.doc)),
    win: /** @type {Window} */ (/** @type {unknown} */ (missingHash.win)),
    fetchImpl: /** @type {typeof fetch} */ (async () => {
      fetchCalled = true;
      return /** @type {Response} */ ({ ok: true });
    }),
    urlApi: missingHash.urlApi,
  });
  assert.deepEqual(resMissing, { ok: false, reason: "invalid_source" });
  assert.equal(fetchCalled, false);
  assert.equal(missingHash.doc.title, "Documento clínico — Imprimir");
  assert.equal(missingHash.els.printTitle.textContent, "Documento clínico");
  assert.equal(missingHash.els.printStatus.classList.contains("is-error"), true);
  assert.equal(missingHash.els.printStatus.classList.contains("hidden"), false);

  // Close button still closes the tab even when source is invalid
  missingHash.els.btnHostClose.click();
  assert.equal(missingHash.calls.winClose, 1);

  // Missing location/origin and missing win.close fail closed without throwing
  const noOrigin = createPrintHostHarness({ origin: null, winClose: null });
  const resNoOrigin = await initPrintHost({
    doc: /** @type {Document} */ (/** @type {unknown} */ (noOrigin.doc)),
    win: /** @type {Window} */ (/** @type {unknown} */ (noOrigin.win)),
    fetchImpl: /** @type {typeof fetch} */ (/** @type {unknown} */ (noOrigin.okFetch)),
    urlApi: noOrigin.urlApi,
  });
  assert.deepEqual(resNoOrigin, { ok: false, reason: "invalid_source" });
  assert.doesNotThrow(() => noOrigin.els.btnHostClose.click());

  // Cross-origin blob URL rejected before fetch
  const crossOrigin = createPrintHostHarness({
    hash: `#src=${encodeURIComponent("blob:chrome-extension://foreign-ext/doc-1")}`,
  });
  const resCross = await initPrintHost({
    doc: /** @type {Document} */ (/** @type {unknown} */ (crossOrigin.doc)),
    win: /** @type {Window} */ (/** @type {unknown} */ (crossOrigin.win)),
    fetchImpl: /** @type {typeof fetch} */ (/** @type {unknown} */ (crossOrigin.okFetch)),
    urlApi: crossOrigin.urlApi,
  });
  assert.deepEqual(resCross, { ok: false, reason: "invalid_source" });

  // Unavailable environment: missing fetchImpl, urlApi, or printFrame
  for (const [label, opts] of [
    ["missing fetchImpl", { fetchImpl: null }],
    ["missing urlApi", { urlApi: null }],
    ["missing printFrame", { omitFrame: true }],
  ]) {
    const h = createPrintHostHarness({ omitFrame: Boolean(opts.omitFrame) });
    const res = await initPrintHost({
      doc: /** @type {Document} */ (/** @type {unknown} */ (h.doc)),
      win: /** @type {Window} */ (/** @type {unknown} */ (h.win)),
      fetchImpl:
        "fetchImpl" in opts
          ? opts.fetchImpl
          : /** @type {typeof fetch} */ (/** @type {unknown} */ (h.okFetch)),
      urlApi: "urlApi" in opts ? opts.urlApi : h.urlApi,
    });
    assert.deepEqual(res, { ok: false, reason: "unavailable" }, label);
    assert.equal(h.els.printStatus.classList.contains("is-error"), true, label);
    assert.ok(h.els.printStatus.textContent.includes("Entorno de impresión no disponible"), label);
  }
});

test("initPrintHost reports expired blob fetch failures and read/allocation exceptions cleanly", async () => {
  // 1. Expired temporary blob (!res.ok)
  const expired = createPrintHostHarness();
  const resExpired = await initPrintHost({
    doc: /** @type {Document} */ (/** @type {unknown} */ (expired.doc)),
    win: /** @type {Window} */ (/** @type {unknown} */ (expired.win)),
    fetchImpl: /** @type {typeof fetch} */ (/** @type {unknown} */ (async () => ({ ok: false }))),
    urlApi: expired.urlApi,
  });
  assert.deepEqual(resExpired, { ok: false, reason: "fetch_failed" });
  assert.equal(expired.els.printStatus.classList.contains("is-error"), true);
  assert.ok(expired.els.printStatus.textContent.includes("expiró"));
  assert.equal(expired.els.btnHostPrint.disabled, true);
  assert.equal(expired.els.btnHostDownload.disabled, true);

  // 2. Null response from fetchImpl
  const nullResp = createPrintHostHarness();
  const resNull = await initPrintHost({
    doc: /** @type {Document} */ (/** @type {unknown} */ (nullResp.doc)),
    win: /** @type {Window} */ (/** @type {unknown} */ (nullResp.win)),
    fetchImpl: /** @type {typeof fetch} */ (/** @type {unknown} */ (async () => null)),
    urlApi: nullResp.urlApi,
  });
  assert.deepEqual(resNull, { ok: false, reason: "fetch_failed" });

  // 3. Network/storage read rejection -> exception
  const rejected = createPrintHostHarness();
  const resRejected = await initPrintHost({
    doc: /** @type {Document} */ (/** @type {unknown} */ (rejected.doc)),
    win: /** @type {Window} */ (/** @type {unknown} */ (rejected.win)),
    fetchImpl: /** @type {typeof fetch} */ (async () => {
      throw new Error("Blob revoked or storage read error");
    }),
    urlApi: rejected.urlApi,
  });
  assert.deepEqual(resRejected, { ok: false, reason: "exception" });
  assert.equal(rejected.els.printStatus.classList.contains("is-error"), true);
  assert.ok(rejected.els.printStatus.textContent.includes("No se pudo preparar"));

  // 4. Corrupt blob read / createObjectURL failure -> exception
  const allocFail = createPrintHostHarness({ createThrows: true });
  const resAllocFail = await initPrintHost({
    doc: /** @type {Document} */ (/** @type {unknown} */ (allocFail.doc)),
    win: /** @type {Window} */ (/** @type {unknown} */ (allocFail.win)),
    fetchImpl: /** @type {typeof fetch} */ (/** @type {unknown} */ (allocFail.okFetch)),
    urlApi: allocFail.urlApi,
  });
  assert.deepEqual(resAllocFail, { ok: false, reason: "exception" });
  assert.equal(allocFail.els.printStatus.classList.contains("is-error"), true);
});

test("initPrintHost supports delayed auto-print, manual reprint, Cmd/Ctrl+P, download, and pagehide cleanup", async () => {
  const env = installFakeDom();
  try {
    const h = createPrintHostHarness();
    const res = await initPrintHost({
      doc: /** @type {Document} */ (/** @type {unknown} */ (h.doc)),
      win: /** @type {Window} */ (/** @type {unknown} */ (h.win)),
      fetchImpl: /** @type {typeof fetch} */ (/** @type {unknown} */ (h.okFetch)),
      urlApi: h.urlApi,
      printDelayMs: 5,
    });

    assert.equal(res.ok, true);
    assert.equal(h.els.printFrame.src, res.localBlobUrl);
    assert.equal(h.els.btnHostPrint.disabled, false);
    assert.equal(h.els.btnHostDownload.disabled, false);

    // Frame load reveals iframe, clears status, and fires delayed auto-print
    h.els.printFrame.dispatch("load", {});
    assert.equal(h.els.printStatus.classList.contains("hidden"), true);
    assert.equal(h.els.printFrame.classList.contains("hidden"), false);
    assert.equal(h.calls.framePrint, 0);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(h.calls.framePrint, 1);
    assert.equal(h.calls.frameFocus, 1);

    // Manual reprint button
    h.els.btnHostPrint.click();
    assert.equal(h.calls.framePrint, 2);

    // Keyboard shortcut: Ctrl+P and Cmd+P intercept & print; Alt+Ctrl+P or other keys ignored
    assert.equal(h.win.dispatch("keydown", { ctrlKey: true, key: "p" }).defaultPrevented, true);
    assert.equal(h.calls.framePrint, 3);
    assert.equal(h.win.dispatch("keydown", { metaKey: true, key: "P" }).defaultPrevented, true);
    assert.equal(h.calls.framePrint, 4);
    assert.equal(h.win.dispatch("keydown", { ctrlKey: true, altKey: true, key: "p" }).defaultPrevented, false);
    assert.equal(h.win.dispatch("keydown", { ctrlKey: true, key: "s" }).defaultPrevented, false);
    assert.equal(h.win.dispatch("keydown", { key: "p" }).defaultPrevented, false);
    assert.equal(h.calls.framePrint, 4);

    // Download button creates ephemeral <a download>, clicks it, and removes it
    h.els.btnHostDownload.click();
    assert.deepEqual(h.calls.downloads, [
      { href: res.localBlobUrl, download: "Orden_Lab_Prueba.html" },
    ]);
    assert.equal(h.doc.body.children.length, 0);

    // pagehide revokes localBlobUrl exactly once; subsequent pagehide or download is a safe no-op
    h.win.dispatch("pagehide");
    assert.deepEqual(h.calls.revoked, [res.localBlobUrl]);
    h.win.dispatch("pagehide");
    assert.deepEqual(h.calls.revoked, [res.localBlobUrl]);
    h.els.btnHostDownload.click();
    assert.equal(h.calls.downloads.length, 1);

    // Default download filename when `file` query param is omitted + revokeObjectURL error tolerance
    const defaultDl = createPrintHostHarness({
      hash: `#src=${encodeURIComponent(VALID_SRC)}`,
      revokeThrows: true,
    });
    const resDefault = await initPrintHost({
      doc: /** @type {Document} */ (/** @type {unknown} */ (defaultDl.doc)),
      win: /** @type {Window} */ (/** @type {unknown} */ (defaultDl.win)),
      fetchImpl: /** @type {typeof fetch} */ (/** @type {unknown} */ (defaultDl.okFetch)),
      urlApi: defaultDl.urlApi,
      printDelayMs: 0,
    });
    assert.equal(resDefault.ok, true);
    defaultDl.els.btnHostDownload.click();
    assert.equal(defaultDl.calls.downloads[0].download, "documento_eloisa.html");
    assert.doesNotThrow(() => defaultDl.win.dispatch("pagehide"));
  } finally {
    env.restore();
  }
});

test("initPrintHost triggerPrint falls back to host window print and returns false when all targets fail", async () => {
  // 1. Iframe contentWindow.print() throws -> falls back to hostWin.print()
  const fallbackThrow = createPrintHostHarness({
    frameContentWindow: {
      focus() {},
      print() {
        throw new Error("cross-origin iframe print blocked");
      },
    },
  });
  const resThrow = await initPrintHost({
    doc: /** @type {Document} */ (/** @type {unknown} */ (fallbackThrow.doc)),
    win: /** @type {Window} */ (/** @type {unknown} */ (fallbackThrow.win)),
    fetchImpl: /** @type {typeof fetch} */ (/** @type {unknown} */ (fallbackThrow.okFetch)),
    urlApi: fallbackThrow.urlApi,
    printDelayMs: 0,
  });
  assert.equal(resThrow.ok, true);
  assert.equal(resThrow.triggerPrint?.(), true);
  assert.equal(fallbackThrow.calls.winFocus, 1);
  assert.equal(fallbackThrow.calls.winPrint, 1);

  // 2. Iframe contentWindow missing + minimal DOM (no toolbar/status elements) -> falls back cleanly
  const noContentWin = createPrintHostHarness({
    frameContentWindow: null,
    minimalDom: true,
    winFocus: null,
  });
  const resNoCw = await initPrintHost({
    doc: /** @type {Document} */ (/** @type {unknown} */ (noContentWin.doc)),
    win: /** @type {Window} */ (/** @type {unknown} */ (noContentWin.win)),
    fetchImpl: /** @type {typeof fetch} */ (/** @type {unknown} */ (noContentWin.okFetch)),
    urlApi: noContentWin.urlApi,
    printDelayMs: 0,
  });
  assert.equal(resNoCw.ok, true);
  noContentWin.els.printFrame.dispatch("load", {});
  assert.equal(noContentWin.calls.winPrint, 1);

  // 3. Both iframe and host window print() throw -> returns false without uncaught error
  const bothThrow = createPrintHostHarness({
    frameContentWindow: {
      print() {
        throw new Error("frame print cancelled");
      },
    },
    winPrint: () => {
      throw new Error("host print cancelled");
    },
  });
  const resBothThrow = await initPrintHost({
    doc: /** @type {Document} */ (/** @type {unknown} */ (bothThrow.doc)),
    win: /** @type {Window} */ (/** @type {unknown} */ (bothThrow.win)),
    fetchImpl: /** @type {typeof fetch} */ (/** @type {unknown} */ (bothThrow.okFetch)),
    urlApi: bothThrow.urlApi,
    printDelayMs: 0,
  });
  assert.equal(resBothThrow.ok, true);
  assert.equal(resBothThrow.triggerPrint?.(), false);

  // 4. Neither iframe nor host window exposes print() -> returns false
  const noPrintApi = createPrintHostHarness({
    frameContentWindow: {},
    winPrint: null,
  });
  const resNoApi = await initPrintHost({
    doc: /** @type {Document} */ (/** @type {unknown} */ (noPrintApi.doc)),
    win: /** @type {Window} */ (/** @type {unknown} */ (noPrintApi.win)),
    fetchImpl: /** @type {typeof fetch} */ (/** @type {unknown} */ (noPrintApi.okFetch)),
    urlApi: noPrintApi.urlApi,
    printDelayMs: 0,
  });
  assert.equal(resNoApi.ok, true);
  assert.equal(resNoApi.triggerPrint?.(), false);
});
