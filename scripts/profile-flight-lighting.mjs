#!/usr/bin/env node
/**
 * Short warmed alternating A/B frame-budget profile for flight lighting
 * (legacy vs candidate exposure vs candidate + aerial perspective haze)
 * in the real Fly app over Minneapolis (credential-free OSM/elevation).
 *
 * Reuses the same built dist + Fetch interception as scripts/profile-flight.mjs
 * so no dev server is left running and runs stay short on laptop hardware.
 *
 * Usage:
 *   node scripts/profile-flight-lighting.mjs [--out=build/flight-lighting/fly-ab] [--seconds=5] [--settle=3] [--no-build]
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { evaluate, openChrome, waitForExpression } from "./headless-chrome.mjs";
import { assertFlightProfilePath, flightGoogleKey, redactFlightProfile } from "./profile-flight-options.mjs";
import { resolvePagesDistFile } from "./pagesDistFile.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const arg = (name, fallback) => process.argv.find(v => v.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const seconds = Number(arg("seconds", "5"));
const settleSeconds = Number(arg("settle", "3"));
const noBuild = process.argv.includes("--no-build");
const outDir = path.resolve(root, arg("out", "build/flight-lighting/fly-ab"));
await assertFlightProfilePath(root, outDir);
await mkdir(outDir, { recursive: true });

const dist = path.join(outDir, "dist");
await assertFlightProfilePath(root, dist);
if (!noBuild) {
  console.log("Building Fly app for alternating lighting profile...");
  await build({ root, logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
}

const googleKey = await flightGoogleKey();
const googleKeyAvailable = Boolean(googleKey);
const safe = value => redactFlightProfile(value, [googleKey]);

const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm",
  ".css": "text/css", ".json": "application/json", ".xml": "text/xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".glb": "model/gltf-binary",
  ".webmanifest": "application/manifest+json",
};
const ORIGIN = "https://0sfs.test";

// Minneapolis low-Sun pose (~1000 m AGL looking WNW toward low Sun) for matched visual + budget A/B.
const COMMON_PARAMS = [
  "flightPerf=1",
  "set.osfs.renderer.attitudeIndicator=canvas2d",
  "set.osfs.start.resume=false",
  "set.osfs.start.latitude=44.977753",
  "set.osfs.start.longitude=-93.265011",
  "set.osfs.start.heightAboveGround=1000",
  "set.osfs.start.heading=315",
  "set.sky.time.mode=fixed",
  "set.sky.time.date=2026-04-21",
  "set.sky.time.utcHours=0.75",
];

const VARIANT_PARAMS = {
  legacy: ["set.sky.exposure.meterPolicy=viewpoint", "set.sky.atmosphere.aerialPerspective=off", "set.renderer.dynamicResolution=false", "set.renderer.resolutionScale=1"],
  candidate: ["set.sky.exposure.meterPolicy=terrestrial", "set.sky.atmosphere.aerialPerspective=off", "set.renderer.dynamicResolution=false", "set.renderer.resolutionScale=1"],
  haze: ["set.sky.exposure.meterPolicy=terrestrial", "set.sky.atmosphere.aerialPerspective=on", "set.renderer.dynamicResolution=false", "set.renderer.resolutionScale=1"],
  "haze-dynamic": ["set.sky.exposure.meterPolicy=terrestrial", "set.sky.atmosphere.aerialPerspective=on", "set.renderer.dynamicResolution=true"],
};

const PLAN = [
  { id: "webgpu-legacy-1", globe: "webgpu", variant: "legacy", shot: true },
  { id: "webgpu-candidate-1", globe: "webgpu", variant: "candidate", shot: true },
  { id: "webgpu-haze-1", globe: "webgpu", variant: "haze", shot: true },
  { id: "webgpu-legacy-2", globe: "webgpu", variant: "legacy", shot: false },
  { id: "webgpu-haze-2", globe: "webgpu", variant: "haze", shot: false },
  { id: "webgpu-candidate-2", globe: "webgpu", variant: "candidate", shot: false },
  { id: "webgpu-haze-dynamic", globe: "webgpu", variant: "haze-dynamic", shot: false },
  { id: "webgl2-legacy-1", globe: "webgl2", variant: "legacy", shot: false },
  { id: "webgl2-candidate-1", globe: "webgl2", variant: "candidate", shot: false },
  { id: "webgl2-haze-1", globe: "webgl2", variant: "haze", shot: true },
  { id: "webgl2-legacy-2", globe: "webgl2", variant: "legacy", shot: false },
  { id: "webgl2-haze-2", globe: "webgl2", variant: "haze", shot: false },
  { id: "webgl2-candidate-2", globe: "webgl2", variant: "candidate", shot: false },
];

const SUMMARY_EXPR = `(() => {
  const summary = window.osfsFrameProfiler.summary();
  const text = selector => document.querySelector(selector)?.textContent?.trim() ?? null;
  const canvas = document.querySelector(".flight-app__canvas");
  return JSON.stringify({
    summary,
    instrument: { ias: text('[data-metric="ias"]'), alt: text('[data-metric="alt"]'), hdg: text('[data-metric="hdg"]'), vs: text('[data-metric="vs"]') },
    gpuTimed: window.osfsFrameProfile?.gpuTimed() ?? null,
    render: {
      widthCss: innerWidth,
      heightCss: innerHeight,
      devicePixelRatio,
      widthPixels: canvas?.width ?? null,
      heightPixels: canvas?.height ?? null,
    },
  });
})()`;

const ADAPTER_EXPR = `(async () => {
  const adapter = await navigator.gpu?.requestAdapter();
  const info = adapter?.info;
  return info ? { vendor: info.vendor, architecture: info.architecture, description: info.description, fallback: Boolean(info.isFallbackAdapter) } : null;
})()`;

const results = {};
const profileDirectories = [];

for (const step of PLAN) {
  const profileDir = path.join(outDir, `chrome-profile-${step.id}-${randomUUID()}`);
  await assertFlightProfilePath(root, profileDir);
  profileDirectories.push(profileDir);
  const chrome = await openChrome(profileDir, undefined, ["--enable-webgpu-developer-features"], { headed: false });
  const exceptions = [];
  const consoleErrors = [];
  let external = 0;

  try {
    chrome.onEvent(message => {
      if (message.method === "Runtime.exceptionThrown") {
        exceptions.push(safe(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text));
      } else if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
        const text = (message.params.args ?? []).map(a => a.value ?? a.description ?? "").join(" ");
        consoleErrors.push(safe(text));
      } else if (message.method === "Fetch.requestPaused") {
        void (async () => {
          const { requestId, request } = message.params;
          const url = new URL(request.url);
          if (url.origin !== ORIGIN) {
            external++;
            await chrome.send("Fetch.continueRequest", { requestId }, message.sessionId);
            return;
          }
          let file = null;
          try { file = await resolvePagesDistFile(dist, url.pathname); } catch { /* 404 */ }
          if (!file) {
            await chrome.send("Fetch.fulfillRequest", { requestId, responseCode: 404, body: "" }, message.sessionId);
            return;
          }
          const bytes = await readFile(file);
          await chrome.send("Fetch.fulfillRequest", {
            requestId,
            responseCode: 200,
            responseHeaders: [{ name: "Content-Type", value: MIME[path.extname(file)] ?? "application/octet-stream" }],
            body: bytes.toString("base64"),
          }, message.sessionId);
        })().catch(error => exceptions.push(safe(`interception: ${error.message}`)));
      }
    });

    const { targetId } = await chrome.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await chrome.send("Target.attachToTarget", { targetId, flatten: true });
    await chrome.send("Runtime.enable", {}, sessionId);
    await chrome.send("Page.enable", {}, sessionId);
    await chrome.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] }, sessionId);
    const deviceScaleFactor = await evaluate(chrome, sessionId, "window.devicePixelRatio");
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor, mobile: false }, sessionId);

    const query = [...COMMON_PARAMS, `renderer=${step.globe}`, ...VARIANT_PARAMS[step.variant]].join("&");
    const tNav = Date.now();
    await chrome.send("Page.navigate", { url: `${ORIGIN}/fly/?${query}` }, sessionId);
    await waitForExpression(chrome, sessionId, "Boolean(window.osfsFrameProfiler) && window.osfsFrameProfiler.summary().frames > 1", 120000);
    const startupFirstFrameMs = Date.now() - tNav;
    await waitForExpression(chrome, sessionId, "window.osfsFrameProfiler.summary().frames > 45", 120000);
    await new Promise(resolve => setTimeout(resolve, settleSeconds * 1000));

    await evaluate(chrome, sessionId, "window.osfsFrameProfiler.enabled = false, window.osfsFrameProfiler.enabled = true");
    await new Promise(resolve => setTimeout(resolve, seconds * 1000));

    const measured = JSON.parse(await evaluate(chrome, sessionId, SUMMARY_EXPR));
    measured.gpuAdapter = await evaluate(chrome, sessionId, ADAPTER_EXPR);

    if (step.shot) {
      const shot = await chrome.send("Page.captureScreenshot", { format: "png" }, sessionId);
      await writeFile(path.join(outDir, `${step.id}.png`), Buffer.from(shot.data, "base64"));
    }

    const gpuSection = measured.summary.sections.find(s => s.section === "gpu" || s.name === "gpu");
    const skySection = measured.summary.sections.find(s => s.section === "sky" || s.name === "sky");
    const renderSection = measured.summary.sections.find(s => s.section === "render" || s.name === "render");

    results[step.id] = safe({
      globe: step.globe,
      variant: step.variant,
      startupFirstFrameMs,
      ...measured,
      externalRequests: external,
      exceptions,
      consoleErrors,
    });

    console.log(
      `${step.id.padEnd(22)} startup=${String(startupFirstFrameMs).padStart(5)}ms`
      + ` frames=${String(measured.summary.frames).padStart(4)}`
      + ` frame.p95=${measured.summary.frame.p95Ms.toFixed(2)}ms`
      + ` render.cpu=${(renderSection?.meanMs ?? 0).toFixed(3)}/${(renderSection?.p95Ms ?? 0).toFixed(3)}ms`
      + ` gpu=${gpuSection ? `${gpuSection.meanMs.toFixed(3)}/${gpuSection.p95Ms.toFixed(3)}ms` : "n/a"}`
      + ` sky.cpu=${(skySection?.meanMs ?? 0).toFixed(3)}/${(skySection?.p95Ms ?? 0).toFixed(3)}ms`
      + ` px=${measured.render.widthPixels}x${measured.render.heightPixels}`
      + ` err=${exceptions.length + consoleErrors.length}`,
    );

    await chrome.send("Target.closeTarget", { targetId });
  } finally {
    await chrome.close().catch(() => {});
    await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }
}

function pairDelta(a, b, sectionName, field) {
  const sa = a.summary.sections.find(s => s.name === sectionName);
  const sb = b.summary.sections.find(s => s.name === sectionName);
  if (!sa || !sb) return null;
  return Number((sb[field] - sa[field]).toFixed(4));
}

function avgSection(runs, sectionName, field) {
  const vals = runs.map(r => r.summary.sections.find(s => s.name === sectionName)?.[field]).filter(v => typeof v === "number");
  if (vals.length === 0) return null;
  return Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(4));
}

const summaryComparison = {};
for (const globe of ["webgpu", "webgl2"]) {
  const l1 = results[`${globe}-legacy-1`], l2 = results[`${globe}-legacy-2`];
  const c1 = results[`${globe}-candidate-1`], c2 = results[`${globe}-candidate-2`];
  const h1 = results[`${globe}-haze-1`], h2 = results[`${globe}-haze-2`];
  summaryComparison[globe] = {
    aaNoiseGpuP95Ms: {
      legacy: pairDelta(l1, l2, "gpu", "p95Ms"),
      candidate: pairDelta(c1, c2, "gpu", "p95Ms"),
      haze: pairDelta(h1, h2, "gpu", "p95Ms"),
    },
    meanOfPairs: {
      legacy: {
        gpuMeanMs: avgSection([l1, l2], "gpu", "meanMs"),
        gpuP95Ms: avgSection([l1, l2], "gpu", "p95Ms"),
        renderCpuP95Ms: avgSection([l1, l2], "render", "p95Ms"),
        skyCpuP95Ms: avgSection([l1, l2], "sky", "p95Ms"),
      },
      candidate: {
        gpuMeanMs: avgSection([c1, c2], "gpu", "meanMs"),
        gpuP95Ms: avgSection([c1, c2], "gpu", "p95Ms"),
        renderCpuP95Ms: avgSection([c1, c2], "render", "p95Ms"),
        skyCpuP95Ms: avgSection([c1, c2], "sky", "p95Ms"),
      },
      haze: {
        gpuMeanMs: avgSection([h1, h2], "gpu", "meanMs"),
        gpuP95Ms: avgSection([h1, h2], "gpu", "p95Ms"),
        renderCpuP95Ms: avgSection([h1, h2], "render", "p95Ms"),
        skyCpuP95Ms: avgSection([h1, h2], "sky", "p95Ms"),
      },
    },
  };
  const m = summaryComparison[globe].meanOfPairs;
  summaryComparison[globe].deltas = {
    candidateMinusLegacyGpuP95Ms: m.candidate.gpuP95Ms !== null && m.legacy.gpuP95Ms !== null ? Number((m.candidate.gpuP95Ms - m.legacy.gpuP95Ms).toFixed(4)) : null,
    hazeMinusCandidateGpuMeanMs: m.haze.gpuMeanMs !== null && m.candidate.gpuMeanMs !== null ? Number((m.haze.gpuMeanMs - m.candidate.gpuMeanMs).toFixed(4)) : null,
    hazeMinusCandidateGpuP95Ms: m.haze.gpuP95Ms !== null && m.candidate.gpuP95Ms !== null ? Number((m.haze.gpuP95Ms - m.candidate.gpuP95Ms).toFixed(4)) : null,
    hazeMinusCandidateSkyCpuP95Ms: m.haze.skyCpuP95Ms !== null && m.candidate.skyCpuP95Ms !== null ? Number((m.haze.skyCpuP95Ms - m.candidate.skyCpuP95Ms).toFixed(4)) : null,
    hazeMinusCandidateRenderCpuP95Ms: m.haze.renderCpuP95Ms !== null && m.candidate.renderCpuP95Ms !== null ? Number((m.haze.renderCpuP95Ms - m.candidate.renderCpuP95Ms).toFixed(4)) : null,
  };
}

const report = {
  generatedAt: new Date().toISOString(),
  seconds,
  settleSeconds,
  googleKeyAvailable,
  googleLaneStatus: googleKeyAvailable ? "key-present-not-run-in-credential-free-suite" : "unavailable-no-api-key",
  pose: {
    location: "Minneapolis (44.977753, -93.265011)",
    heightAboveGroundMeters: 1000,
    headingDeg: 315,
    utc: "2026-04-21 00:45:00 UTC (low Sun)",
  },
  summaryComparison,
  runs: results,
};

await writeFile(path.join(outDir, "report.json"), JSON.stringify(safe(report), null, 2));
console.log("\n=== Alternating A/B Summary ===");
console.log(JSON.stringify(summaryComparison, null, 2));
console.log(`Google 3D Tiles key available: ${googleKeyAvailable}`);
console.log(`Report: ${path.relative(root, path.join(outDir, "report.json"))}`);
