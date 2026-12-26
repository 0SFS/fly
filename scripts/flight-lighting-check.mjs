#!/usr/bin/env node
/**
 * Real-browser flight-lighting verification & baseline harness (no server, no credentials).
 * Bundles scripts/validation/flightLightingFixture.ts from local source checkouts and runs
 * WebGPU / WebGL2 / WebGL1 in headless Chrome via CDP request interception.
 *
 * Usage:
 *   node scripts/flight-lighting-check.mjs [--label=baseline] [--backends=webgpu,webgl2] [--variants=legacy,fixed] [--no-shots] [--no-timings]
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, defaultClientConditions } from "vite";
import { localSource } from "foss-earth/vite";
import { evaluate, openHeadlessChrome, waitForExpression } from "./headless-chrome.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const fossEarth = path.resolve(root, "../../foss-earth");
const arg = (name, fallback) => process.argv.find(v => v.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const label = arg("label", "run");
const backends = arg("backends", "webgpu,webgl2").split(",").filter(Boolean);
const variants = arg("variants", "legacy,fixed,candidate,haze").split(",").filter(Boolean);
const captureShots = !process.argv.includes("--no-shots");
const runTimings = !process.argv.includes("--no-timings");

const out = path.join(root, "build/flight-lighting", label);
const bundleDir = path.join(out, "bundle");
await mkdir(out, { recursive: true });

await build({
  configFile: false,
  root,
  logLevel: "warn",
  publicDir: false,
  resolve: {
    alias: [
      { find: "@foss-earth/sky/babylon", replacement: path.join(fossEarth, "sky/src/babylon/index.ts") },
      { find: "@foss-earth/sky/settings", replacement: path.join(fossEarth, "sky/src/settings.ts") },
      { find: "@foss-earth/sky", replacement: path.join(fossEarth, "sky/src/index.ts") },
      { find: "@foss-earth/engine/babylon", replacement: path.join(fossEarth, "engine/src/babylon/index.ts") },
      { find: "@foss-earth/engine/settings", replacement: path.join(fossEarth, "engine/src/settings/index.ts") },
      { find: "@foss-earth/engine", replacement: path.join(fossEarth, "engine/src/index.ts") },
    ],
    dedupe: ["@babylonjs/core", "@g-ai/tabs-ui"],
    conditions: ["source", ...defaultClientConditions],
    preserveSymlinks: true,
  },
  plugins: [localSource()],
  build: {
    outDir: bundleDir,
    emptyOutDir: true,
    lib: {
      entry: path.join(root, "scripts/validation/flightLightingFixture.ts"),
      formats: ["es"],
      fileName: () => "fixture.js",
    },
  },
});

const configJson = JSON.stringify({ backends, variants, captureShots, runTimings });
const html = Buffer.from(
  `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#111"><script>window.flightLightingConfig=${configJson};</script><script type="module" src="/fixture.js"></script>`,
);

const chrome = await openHeadlessChrome(path.join(out, "chrome-profile"), undefined, [
  "--enable-unsafe-webgpu",
  "--enable-webgpu-developer-features",
  "--enable-gpu",
  "--disable-software-rasterizer",
  ...(process.platform === "darwin" ? ["--use-angle=metal"] : []),
]);

let results = [];
let browser = "";
const errors = [];
try {
  browser = (await chrome.send("Browser.getVersion")).product;
  const { targetId } = await chrome.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await chrome.send("Target.attachToTarget", { targetId, flatten: true });
  const send = (method, params = {}) => chrome.send(method, params, sessionId);

  chrome.onEvent(message => {
    if (message.sessionId !== sessionId) return;
    if (message.method === "Runtime.exceptionThrown") {
      const msg = message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text;
      errors.push(msg);
      console.error("[chrome exception]", msg);
    }
    if (message.method === "Runtime.consoleAPICalled" && (message.params.type === "error" || message.params.type === "warning")) {
      const msg = message.params.args.map(a => a.value ?? a.description ?? "").join(" ");
      if (message.params.type === "error") errors.push(msg);
      if (msg.includes("WGSL") || msg.includes("WebGPU") || msg.includes("Shader") || msg.includes("compile") || message.params.type === "error") {
        console.error(`[chrome ${message.params.type}]`, msg.slice(0, 500));
      }
    }
    if (message.method !== "Fetch.requestPaused") return;
    void (async () => {
      const url = new URL(message.params.request.url);
      if (url.origin !== "https://flight-lighting.test") {
        errors.push(`Blocked external request: ${url.origin}${url.pathname}`);
        await send("Fetch.failRequest", { requestId: message.params.requestId, errorReason: "BlockedByClient" });
        return;
      }
      if (url.pathname === "/" || url.pathname === "/index.html") {
        await send("Fetch.fulfillRequest", {
          requestId: message.params.requestId,
          responseCode: 200,
          responseHeaders: [{ name: "Content-Type", value: "text/html" }],
          body: html.toString("base64"),
        });
        return;
      }
      const filePath = path.resolve(bundleDir, url.pathname.replace(/^\/+/, ""));
      if (!filePath.startsWith(bundleDir + path.sep)) {
        await send("Fetch.fulfillRequest", { requestId: message.params.requestId, responseCode: 404, body: "" });
        return;
      }
      let bytes;
      try { bytes = await readFile(filePath); } catch {
        await send("Fetch.fulfillRequest", { requestId: message.params.requestId, responseCode: 404, body: "" });
        return;
      }
      const contentType = filePath.endsWith(".wasm") ? "application/wasm" : "text/javascript";
      await send("Fetch.fulfillRequest", {
        requestId: message.params.requestId,
        responseCode: 200,
        responseHeaders: [{ name: "Content-Type", value: contentType }],
        body: bytes.toString("base64"),
      });
    })().catch(err => errors.push(String(err)));
  });

  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  await send("Page.navigate", { url: "https://flight-lighting.test/" });
  await waitForExpression(chrome, sessionId, "window.flightLightingCheck?.done === true", 120_000);

  const checkError = await evaluate(chrome, sessionId, "window.flightLightingCheck.error ?? null");
  if (checkError) errors.push(checkError);
  results = await evaluate(
    chrome,
    sessionId,
    "window.flightLightingCheck.results.map(r => ({ ...r, shots: Object.keys(r.shots) }))",
  );
  if (captureShots) {
    const shotsDir = path.join(out, "shots");
    await mkdir(shotsDir, { recursive: true });
    for (const [idx, r] of results.entries()) {
      for (const name of r.shots) {
        const dataUrl = await evaluate(chrome, sessionId, `window.flightLightingCheck.results[${idx}].shots[${JSON.stringify(name)}]`);
        const file = path.join(shotsDir, `${r.backend}-${name}.png`);
        await writeFile(file, Buffer.from(dataUrl.split(",")[1], "base64"));
      }
    }
  }
} catch (err) {
  errors.push(String(err instanceof Error ? err.stack ?? err.message : err));
} finally {
  await writeFile(
    path.join(out, "report.json"),
    `${JSON.stringify({ label, generatedAt: new Date().toISOString(), browser, backends, variants, errors, results }, null, 2)}\n`,
  );
  await chrome.close();
}

// Print concise summary table
console.log(`\nFlight lighting check [${label}] — ${browser}`);
if (errors.length) {
  console.log("ERRORS:", errors);
  process.exitCode = 1;
}
for (const r of results) {
  console.log(`\n=== ${r.backend}: ${r.renderer} (${r.resolution.join("x")}) ===`);
  if (r.errors.length) console.log("  Backend errors:", r.errors);
  const byGroup = new Map();
  for (const m of r.measurements) {
    const key = `${m.timeId} | ${m.variant}`;
    if (!byGroup.has(key)) byGroup.set(key, []);
    byGroup.get(key).push(m);
  }
  for (const [key, list] of byGroup) {
    const base = list.find(m => m.altitudeMeters === 250) ?? list[0];
    console.log(`  [${key}] (250m EV=${base.ev100.toFixed(3)}, groundLux=${base.groundLux.toFixed(1)}, obsMeterLux=${base.observerMeteredLux.toFixed(1)})`);
    for (const m of list) {
      const dEv = m.ev100 - base.ev100;
      const dR = ((m.patches.raster.luminance - base.patches.raster.luminance) / Math.max(1e-6, base.patches.raster.luminance)) * 100;
      const dU = ((m.patches.unlitPbr.luminance - base.patches.unlitPbr.luminance) / Math.max(1e-6, base.patches.unlitPbr.luminance)) * 100;
      const dL = ((m.patches.litPbr.luminance - base.patches.litPbr.luminance) / Math.max(1e-6, base.patches.litPbr.luminance)) * 100;
      console.log(
        `    ${String(m.altitudeMeters).padStart(5)}m: EV=${m.ev100.toFixed(3)} (${dEv >= 0 ? "+" : ""}${dEv.toFixed(3)}) | surfFac=${(m.surfaceFactorLux ?? 0).toFixed(4)} | raster=${m.patches.raster.luminance.toFixed(4)} (${dR >= 0 ? "+" : ""}${dR.toFixed(2)}%) | unlitPBR=${m.patches.unlitPbr.luminance.toFixed(4)} (${dU >= 0 ? "+" : ""}${dU.toFixed(2)}%) | litPBR=${m.patches.litPbr.luminance.toFixed(4)} (${dL >= 0 ? "+" : ""}${dL.toFixed(2)}%)`,
      );
    }
  }
  if (r.timings.length) {
    console.log("  Timings (warmed 90f):");
    for (const t of r.timings) {
      console.log(`    ${t.label.padEnd(12)}: cpu p50=${t.cpuMs.p50.toFixed(3)}ms p95=${t.cpuMs.p95.toFixed(3)}ms p99=${t.cpuMs.p99.toFixed(3)}ms draws=${t.drawCalls} skyComp=${t.skyComputationsDelta}`);
    }
  }
}
console.log(`\nReport written to ${path.join(out, "report.json")}`);
