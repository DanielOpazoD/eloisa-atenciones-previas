// Boots the real Side Panel (sidepanel.html + sidepanel.js, the composition root no unit test
// loads) in a headless Chrome with a fake extension API and synthetic data, and checks that it
// connects, paints the list and the header, and logs no error. Skipped when no Chrome is found.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const STUB = fileURLToPath(new URL("./helpers/panel-stub.js", import.meta.url));
const CHROME = [
  process.env.CHROME_BIN,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].find((p) => p && fs.existsSync(p));

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json" };

/** Serves the checkout read-only, plus /panel.html = sidepanel.html with the stub first. */
function startServer() {
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url || "/", "http://localhost");
    if (pathname === "/panel.html") {
      const html = fs.readFileSync(path.join(ROOT, "sidepanel.html"), "utf8").replace("<head>", '<head><script src="/__panel-stub.js"></script>');
      res.writeHead(200, { "content-type": "text/html" });
      return res.end(html);
    }
    const file = pathname === "/__panel-stub.js" ? STUB : path.join(ROOT, path.normalize(decodeURIComponent(pathname)));
    if (!file.startsWith(ROOT) && file !== STUB) {
      res.writeHead(403);
      return res.end();
    }
    fs.readFile(file, (err, buf) => {
      if (err) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
      res.end(buf);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

/** Runs Chrome on its own throwaway profile and returns the final DOM and the console log. */
function dumpDom(url) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "panel-boot-"));
  const args = [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    `--user-data-dir=${profile}`,
    "--enable-logging=stderr",
    "--v=0",
    "--window-size=400,800",
    "--virtual-time-budget=12000",
    "--dump-dom",
    url,
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(/** @type {string} */ (CHROME), args, { stdio: ["ignore", "pipe", "pipe"] });
    let dom = "";
    let log = "";
    child.stdout.on("data", (d) => (dom += d));
    child.stderr.on("data", (d) => (log += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), 45000);
    child.on("error", reject);
    child.on("close", () => {
      clearTimeout(timer);
      fs.rmSync(profile, { recursive: true, force: true });
      resolve({ dom, log });
    });
  });
}

test("the real Side Panel boots, connects and paints the list with no console error", { skip: !CHROME && "no Chrome/Chromium found" }, async () => {
  const server = await startServer();
  try {
    const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
    const { dom, log } = await dumpDom(`http://127.0.0.1:${port}/panel.html?search=12.345.678-5`);

    const consoleLines = log.split("\n").filter((l) => /CONSOLE/.test(l));
    const errors = consoleLines.filter((l) => /PANEL-BOOT-ERROR|Uncaught/.test(l));
    assert.deepEqual(errors, [], "no page error or unhandled rejection");

    const text = dom.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.match(text, /Profesional Prueba/, "session line painted by the header bar");
    assert.match(text, /En Eloísa: Paciente Sintetico Activo/, "active-patient banner");
    assert.match(text, /Paciente Sintetico Prueba/, "list row of the matching patient");
    assert.doesNotMatch(text, /Paciente Sintetico Dos/, "the RUN typed filters the list");
    assert.match(text, /Buscar RUN 12\.345\.678-5 en todo Eloísa/, "RUN lookup offer from the search bar");
  } finally {
    server.close();
  }
});

test("400-row Side Panel benchmark caps initial DOM via progressive rendering and keeps filters/theme responsive", { skip: !CHROME && "no Chrome/Chromium found" }, async (t) => {
  const server = await startServer();
  try {
    const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
    const { dom, log } = await dumpDom(`http://127.0.0.1:${port}/panel.html?bench=400`);

    const consoleLines = log.split("\n").filter((l) => /CONSOLE/.test(l));
    const errors = consoleLines.filter((l) => /PANEL-BOOT-ERROR|Uncaught/.test(l));
    assert.deepEqual(errors, [], "no page error or unhandled rejection under 400-row load");

    const domMatch = dom.match(/<script id="panelBenchResult" type="application\/json">([\s\S]*?)<\/script>/);
    const benchLine = consoleLines.find((l) => l.includes("PANEL-BENCH-RESULT "));
    const jsonText = domMatch
      ? domMatch[1].trim()
      : benchLine
        ? benchLine.slice(benchLine.indexOf("PANEL-BENCH-RESULT ") + "PANEL-BENCH-RESULT ".length).replace(/", source:.*$/, "").replace(/\\"/g, '"')
        : "";
    const countMatch = dom.match(/id="resultCount"[^>]*>([^<]*)</);
    assert.ok(
      jsonText,
      `expected PANEL-BENCH-RESULT telemetry from 400-row benchmark (resultCount=${countMatch ? countMatch[1] : "missing"}, console=${consoleLines.slice(0, 5).join(" | ")})`
    );
    const metrics = JSON.parse(jsonText);

    t.diagnostic(
      `400-row Chrome check: domRows=${metrics.initialDomRows}/400 groupRows=${metrics.groupDomRows} openRows=${metrics.openDomRows} darkBg=${metrics.darkBg}`
    );

    assert.equal(metrics.benchCount, 400);
    assert.equal(metrics.initialDomRows, 80, "progressive slice must cap initial painted DOM rows to 80");
    assert.ok(metrics.groupDomRows > 0 && metrics.groupDomRows <= 200, "patient grouping must paint grouped rows");
    assert.match(metrics.openFilteredText, /^40 atenciones/, "status filter must isolate the 40 open rows");
    assert.equal(metrics.openDomRows, 40, "all 40 open rows fit inside the first progressive slice");
    assert.match(metrics.searchFilteredText, /^100 atenciones/, "search filter must match all 100 diabetes rows");
    assert.match(metrics.restoredText, /^400 atenciones/, "clearing search must restore all 400 attentions");
    assert.notEqual(metrics.darkBg, "rgb(255, 255, 255)", "dark theme must switch away from white background");
  } finally {
    server.close();
  }
});
