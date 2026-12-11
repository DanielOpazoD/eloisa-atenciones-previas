#!/usr/bin/env node
/**
 * Zero-dependency Headless Chromium smoke test for `sidepanel.html`.
 * Boots an ephemeral local HTTP server, launches Chrome/Chromium headless with CDP,
 * loads the real Side Panel ESM module graph + all linked stylesheets at 400x820
 * in light & dark themes, and asserts:
 *  - 0 failed/404 local HTTP asset requests
 *  - 0 uncaught Runtime exceptions or console errors
 *  - All Side Panel stylesheets loaded (`>= 20`)
 *  - 0 horizontal overflow (`scrollWidth <= clientWidth`) at 400px in light & dark
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".pdf": "application/pdf",
};

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  throw new Error("No Chrome/Chromium binary found (set CHROME_PATH if installed elsewhere).");
}

function startStaticServer() {
  /** @type {Array<{ url: string, status: number }>} */
  const failedAssets = [];
  const server = http.createServer((req, res) => {
    const cleanPath = decodeURIComponent(String(req.url || "/").split("?")[0]);
    if (cleanPath === "/favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }
    const rel = cleanPath === "/" ? "sidepanel.html" : cleanPath.replace(/^\/+/, "");
    const abs = path.resolve(ROOT, rel);
    if (!abs.startsWith(ROOT + path.sep) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
      failedAssets.push({ url: cleanPath, status: 404 });
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    const ext = path.extname(abs).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    fs.createReadStream(abs).pipe(res);
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") return reject(new Error("Invalid server address"));
      resolve({ server, port: addr.port, failedAssets });
    });
  });
}

function launchChrome(chromeBin, userDataDir) {
  const proc = spawn(
    chromeBin,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--disable-extensions",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "--window-size=400,820",
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  return new Promise((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error(`Timed out waiting for DevTools WebSocket. stderr:\n${stderr}`));
    }, 15_000);

    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve({ proc, wsBrowserUrl: m[1] });
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}). stderr:\n${stderr}`));
    });
  });
}

async function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve(undefined), { once: true });
    ws.addEventListener("error", (e) => reject(e), { once: true });
  });

  let nextId = 1;
  /** @type {Map<number, { resolve: (v: unknown) => void, reject: (e: Error) => void }>} */
  const pending = new Map();
  /** @type {Array<(method: string, params: Record<string, unknown>) => void>} */
  const eventListeners = [];

  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const h = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) h.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else h.resolve(msg.result);
    } else if (msg.method) {
      for (const fn of eventListeners) fn(msg.method, msg.params || {});
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const onEvent = (fn) => eventListeners.push(fn);
  const close = () => {
    try {
      ws.close();
    } catch {
      /* ignore */
    }
  };
  return { send, onEvent, close };
}

const CHROME_MOCK_SCRIPT = `
(() => {
  const noop = () => {};
  const mem = new Map();
  const makeStorage = () => ({
    get: async (k) => (typeof k === "string" ? { [k]: mem.get(k) } : {}),
    set: async (obj) => { Object.entries(obj || {}).forEach(([k, v]) => mem.set(k, v)); },
    remove: async (k) => { mem.delete(k); },
    clear: async () => { mem.clear(); },
  });
  window.chrome = {
    runtime: {
      id: "smoke-headless-test",
      getURL: (p) => "/" + String(p || "").replace(/^\\/+/, ""),
      getManifest: () => ({ version: "6.28.3" }),
      sendMessage: async (msg) => {
        if (msg && msg.type === "ELOISA_BRIDGE_CALL") {
          return { ok: false, code: "NO_ELOISA_TAB", error: "Smoke test sin pestaña Eloísa" };
        }
        return { ok: false, code: "SMOKE_STUB", error: "Stub" };
      },
      onMessage: { addListener: noop, removeListener: noop },
    },
    storage: {
      local: makeStorage(),
      sync: makeStorage(),
      session: makeStorage(),
      onChanged: { addListener: noop, removeListener: noop },
    },
    permissions: {
      contains: async () => false,
      request: async () => false,
      onAdded: { addListener: noop },
    },
    tabs: { create: async () => ({ id: 1 }) },
  };
})();
`;

async function main() {
  const chromeBin = findChromeBinary();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "eloisa-smoke-"));
  const { server, port, failedAssets } = await startStaticServer();
  let proc = null;
  let cdp = null;

  try {
    const launched = await launchChrome(chromeBin, userDataDir);
    proc = launched.proc;

    const targetsRes = await fetch(`http://127.0.0.1:${new URL(launched.wsBrowserUrl).port}/json/list`);
    const targets = await targetsRes.json();
    const pageTarget = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (!pageTarget) throw new Error("No page target exposed by headless Chrome.");

    cdp = await connectCdp(pageTarget.webSocketDebuggerUrl);
    /** @type {string[]} */
    const runtimeErrors = [];
    /** @type {string[]} */
    const consoleErrors = [];

    cdp.onEvent((method, params) => {
      if (method === "Runtime.exceptionThrown") {
        const det = params.exceptionDetails || {};
        runtimeErrors.push(det.exception?.description || det.text || "Unknown Runtime exception");
      } else if (method === "Runtime.consoleAPICalled" && params.type === "error") {
        const text = (params.args || []).map((a) => a.value ?? a.description ?? "").join(" ");
        consoleErrors.push(text || "console.error");
      }
    });

    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 400,
      height: 820,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: CHROME_MOCK_SCRIPT });

    const loadDone = new Promise((resolve) => {
      cdp.onEvent((method) => {
        if (method === "Page.loadEventFired") resolve(undefined);
      });
    });

    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${port}/sidepanel.html` });
    await Promise.race([
      loadDone,
      new Promise((_, rej) => setTimeout(() => rej(new Error("Page load timed out")), 10_000)),
    ]);
    // Give ESM boot + initial store render a moment to settle
    await new Promise((r) => setTimeout(r, 450));

    const inspectTheme = async (theme) => {
      const evalRes = await cdp.send("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `(() => {
          document.documentElement.dataset.resolvedTheme = ${JSON.stringify(theme)};
          return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => {
            const docEl = document.documentElement;
            r({
              theme: docEl.dataset.resolvedTheme,
              styleSheets: document.styleSheets.length,
              clientWidth: docEl.clientWidth,
              scrollWidth: docEl.scrollWidth,
              hasApp: Boolean(document.getElementById("app")),
              hasList: Boolean(document.getElementById("attentionList")),
              hasDetail: Boolean(document.getElementById("detailPane")),
              hasSearch: Boolean(document.getElementById("searchInput")),
              hasToast: Boolean(document.getElementById("toast")),
              bodyBg: getComputedStyle(document.body).backgroundColor,
            });
          })));
        })()`,
      });
      return evalRes.result?.value;
    };

    const light = await inspectTheme("light");
    const dark = await inspectTheme("dark");

    if (failedAssets.length) {
      throw new Error(`Failed local HTTP asset requests: ${JSON.stringify(failedAssets)}`);
    }
    if (runtimeErrors.length) {
      throw new Error(`Uncaught Runtime exceptions in sidepanel.html:\n${runtimeErrors.join("\n")}`);
    }
    if (consoleErrors.length) {
      throw new Error(`Console errors in sidepanel.html:\n${consoleErrors.join("\n")}`);
    }
    for (const snap of [light, dark]) {
      if (!snap?.hasApp || !snap.hasList || !snap.hasDetail || !snap.hasSearch || !snap.hasToast) {
        throw new Error(`Missing core landmark DOM nodes in ${snap?.theme}: ${JSON.stringify(snap)}`);
      }
      if (snap.styleSheets < 20) {
        throw new Error(`Expected >= 20 loaded stylesheets, got ${snap.styleSheets}`);
      }
      if (snap.scrollWidth > snap.clientWidth) {
        throw new Error(
          `Horizontal overflow at 400px in ${snap.theme} theme: scrollWidth=${snap.scrollWidth} > clientWidth=${snap.clientWidth}`
        );
      }
    }
    if (light.bodyBg === dark.bodyBg) {
      throw new Error(`Dark theme tokens did not change body background (${light.bodyBg})`);
    }

    console.log(
      `PASS headless smoke (400x820): ${light.styleSheets} stylesheets, 0 HTTP errors, 0 JS exceptions, 0 overflow (light=${light.bodyBg}, dark=${dark.bodyBg})`
    );
  } finally {
    if (cdp) cdp.close();
    if (proc) {
      const exited = new Promise((r) => proc.once("exit", () => r(undefined)));
      try {
        proc.kill("SIGKILL");
      } catch {
        /* ignore */
      }
      await Promise.race([exited, new Promise((r) => setTimeout(r, 1000))]);
    }
    server.closeAllConnections?.();
    server.close();
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      /* best-effort temp dir cleanup */
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("FAIL headless smoke:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
