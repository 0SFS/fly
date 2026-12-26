#!/usr/bin/env node
/**
 * Where the flight's frame time goes, measured in the real app.
 *
 * Builds the app, serves it to Chrome through request interception
 * (no HTTP server), and flies it with the frame profiler on: once per
 * configuration, so the attitude indicator's WebGPU and Canvas 2D renderers,
 * and the globe's WebGPU and WebGL renderers, can be held against each other
 * on the same machine and GPU. Map and elevation tiles come from the network,
 * as they do for a pilot; everything of the app's own is served from the build.
 *
 * Each run waits for the flight to start, lets streaming settle, then measures
 * a fresh window of frames. It reports the profiler's summary: every
 * instrumented section's mean, p95 and share of the frame, and GPU time where
 * the device can time it. Chrome runs with WebGPU developer features on, so
 * GPU timestamps are not rounded to 0.1 ms.
 *
 * Usage: node scripts/profile-flight.mjs [--out=dir] [--seconds=10] [--settle=5] [--runs=a,b,c] [--no-build] [--headed]
 * W0: node scripts/profile-flight.mjs --route=cruise|low|coastal [--timeout=600]
 * --set=id=value sets one setting for every run's visit (repeatable), such as
 *   --set=sky.atmosphere.aerialPerspective=off or --set=map.ocean=flat. Credentials are refused.
 * --build-only prepares dist without starting Chrome; use the same --out with --no-build to measure later.
 * Routes are headed by default, at 1280x720 CSS px and the display's pixel ratio.
 * --headless is an explicitly labelled diagnostic override. See docs/benchmark-routes.html.
 *   runs: webgpu-webgpu, webgpu-canvas2d, webgl2-canvas2d (globe renderer, then attitude indicator renderer)
 *   A run ending in -ubo, such as webgl2-webgl2-ubo, draws WebGL2 with uniform buffers on, as phones do. Babylon
 *   turns them off for every Mac Chrome user agent, so that run hides "Mac OS" in the user agent from the page.
 * Attribution (see profile-flight-analysis.mjs):
 *   --cpu-throttle=N  slows the page's main thread N times once the flight has started (not workers or the GPU process).
 *   --trace-frames=N  keeps N frames whole and reports which sections make the slowest 5% slow.
 *   --gl-counts       counts every WebGL2 call a frame. It slows the frame: do not time a run that uses it.
 *   --timeline        records a DevTools trace of the window: main-thread time by kind, outside the sections too.
 *                     It slows the frame: do not time a run that uses it.
 * Output: build/profile-flight/<timestamp>/report.json, profile.json, profile.html and a screenshot per run.
 * --read=file renders a saved report offline. --json writes the shared profile to stdout.
 */
import { readFile, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flightProfileHtml, flightProfileReport, mapMeasurements, sessionMeasurements } from "./profile-flight-report.mjs";
import { evaluate, openChrome, waitForExpression } from "./headless-chrome.mjs";
import { assertFlightProfilePath, flightGoogleKey, flightProfileOptions, prepareFlightProfileOutput, redactFlightProfile, writeFlightProfileArtifact } from "./profile-flight-options.mjs";
import { GL_COUNTS_SOURCE, glCallCounts, slowFrameComposition, timelineSummary } from "./profile-flight-analysis.mjs";
import { resolvePagesDistFile } from "./pagesDistFile.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
let argv = process.argv.slice(2);
if (argv.includes("--help")) {
  console.log(`node scripts/profile-flight.mjs [--runs=webgpu-webgpu] [--seconds=10] [--settle=5] [--headed]
  [--route=cruise|low|coastal] [--timeout=600] [--headless] [--set=id=value]
  [--cpu-throttle=N] [--trace-frames=N] [--gl-counts] [--timeline] [--no-build|--build-only]
  [--out=build/directory] [--json] [--map-details]
  --map-details adds terrain memory, reuse and 3D queue diagnostics. Use separate runs for timing.
node scripts/profile-flight.mjs --gui
  Set up a run in Chrome. The launcher closes before measuring the flight.
node scripts/profile-flight.mjs --read=report.json [--out=build/directory] [--json]
  --read loads report.json or profile.json offline without building or launching Chrome.
  Open the generated profile.html locally. --json prints profile.json to stdout.`);
  process.exit(0);
}
if (argv.includes("--gui")) {
  if (argv.length !== 1) throw new Error("Use --gui by itself to choose a flight profile.");
  const { chooseFlightProfile } = await import("./profile-flight-launcher.mjs");
  argv = await chooseFlightProfile(root);
  if (!argv) process.exit(0);
  console.log("node scripts/profile-flight.mjs " + argv.join(" "));
}
const arg = (name, fallback) => argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const json = argv.includes("--json");
const mapDetails = argv.includes("--map-details");
const offline = argv.some(a => a === "--read" || a.startsWith("--read="));
if (offline && (!arg("read") || argv.some(a => !/^--(read=.+|out=.+|json)$/.test(a)))) {
  throw new Error("Use --read=file with optional --out=build/directory and --json.");
}
if (json && argv.includes("--build-only")) throw new Error("--json needs a measurement or --read=file.");
if (json) console.log = console.error;
const { route, headed, seconds, settleSeconds, timeoutSeconds, cpuThrottle, traceFrames, glCounts, timeline, settings } = flightProfileOptions(argv);
const buildOnly = argv.includes("--build-only");
const out = await prepareFlightProfileOutput(root, arg("out"));
const writeArtifact = (name, contents) => writeFlightProfileArtifact(root, path.join(out, name), contents);
async function publish(input) {
  const profile = flightProfileReport(input);
  const text = JSON.stringify(profile, null, 2);
  await writeArtifact("profile.json", text);
  await writeArtifact("profile.html", flightProfileHtml(profile));
  if (json) process.stdout.write(text + "\n");
  console.log(`Open ${path.relative(process.cwd(), path.join(out, "profile.html"))}`);
}
if (offline) {
  await publish(JSON.parse(await readFile(arg("read"), "utf8")));
} else {
  await capture();
}

async function capture() {
const RUNS = {
  "webgpu-webgpu": { globe: "webgpu", attitude: "webgpu" },
  "webgpu-canvas2d": { globe: "webgpu", attitude: "canvas2d" },
  "webgl2-canvas2d": { globe: "webgl2", attitude: "canvas2d" },
  "webgl2-webgl2": { globe: "webgl2", attitude: "webgl2" },
  "webgl2-canvas2d-ubo": { globe: "webgl2", attitude: "canvas2d", uniformBuffers: true },
  "webgl2-webgl2-ubo": { globe: "webgl2", attitude: "webgl2", uniformBuffers: true },
};
const runNames = arg("runs", "webgpu-webgpu,webgpu-canvas2d,webgl2-canvas2d").split(",");
for (const name of runNames) if (!Object.hasOwn(RUNS, name)) throw new Error(`Unknown run ${name}; choose from ${Object.keys(RUNS).join(", ")}`);
if (new Set(runNames).size !== runNames.length) throw new Error("Run configurations must be unique.");
const googleKey = route && !buildOnly ? await flightGoogleKey() : null;
if (route && !buildOnly && !googleKey) throw new Error("A W0 route needs GOOGLE_3D_TILES_KEY in the environment or an agreed .env.local file (legacy FOSS_EARTH_GOOGLE_KEY is accepted; see docs/benchmark-routes.html).");
const safe = value => redactFlightProfile(value, [googleKey]);

const dist = path.join(out, "dist");
await assertFlightProfilePath(root, dist);
if (!argv.includes("--no-build")) {
  console.log("Building the app…");
  const { build } = await import("vite");
  await build({ root, logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
}
if (buildOnly) {
  console.log(`Build ready: ${dist}`);
} else {

const mime = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm",
  ".css": "text/css", ".json": "application/json", ".xml": "text/xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".glb": "model/gltf-binary",
  ".webmanifest": "application/manifest+json",
};
const ORIGIN = "https://0sfs.test";
let chrome = null;
const profileDirectories = [];
const sessions = new Map();
function listenChrome(chrome) { chrome.onEvent(message => {
  const current = sessions.get(message.sessionId);
  if (!current) return;
  if (message.method === "Runtime.exceptionThrown") {
    current.exceptions.push(safe(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text));
  }
  if (message.method !== "Fetch.requestPaused") return;
  void (async () => {
    const { requestId, request } = message.params;
    const url = new URL(request.url);
    if (url.origin !== ORIGIN) {
      // Map and elevation tiles: the network, as a pilot's browser would.
      current.external++;
      await chrome.send("Fetch.continueRequest", { requestId }, message.sessionId);
      return;
    }
    let file = null;
    try { file = await resolvePagesDistFile(dist, url.pathname); } catch { /* 404 below */ }
    if (!file) {
      await chrome.send("Fetch.fulfillRequest", { requestId, responseCode: 404, body: "" }, message.sessionId);
      return;
    }
    const bytes = await readFile(file);
    await chrome.send("Fetch.fulfillRequest", {
      requestId, responseCode: 200,
      responseHeaders: [{ name: "Content-Type", value: mime[path.extname(file)] ?? "application/octet-stream" }],
      body: bytes.toString("base64"),
    }, message.sessionId);
  })().catch(error => current.exceptions.push(safe(`interception: ${error.message}`)));
}); }

const SUMMARY = startMs => `(() => {
  const endMs = performance.now();
  const route = window.osfsFlightRoute?.snapshot() ?? null;
  const summary = window.osfsFrameProfiler.summary();
  const text = selector => document.querySelector(selector)?.textContent?.trim() ?? null;
  return JSON.stringify({
    summary,
    instrument: { ias: text('[data-metric="ias"]'), alt: text('[data-metric="alt"]'), hdg: text('[data-metric="hdg"]'), vs: text('[data-metric="vs"]') },
    attitudeCanvas: Boolean(document.querySelector('.flight-hud__attitude canvas')),
    attitudeBackend: document.querySelector('.flight-hud__attitude canvas')?.dataset.attitudeBackend ?? null,
    gpuTimed: window.osfsFrameProfile?.gpuTimed() ?? null,
    route,
    ...(${sessionMeasurements})(window, route, ${JSON.stringify(startMs)}, endMs),
    map: ${mapDetails ? `(${mapMeasurements})(window.fossTerrainPerformance?.snapshot())` : "null"},
    flightPerformance: window.osfsFlightPerformance?.snapshot() ?? null,
    render: { widthCss: innerWidth, heightCss: innerHeight, devicePixelRatio,
      widthPixels: document.querySelector('.flight-app__canvas')?.width ?? null,
      heightPixels: document.querySelector('.flight-app__canvas')?.height ?? null },
  });
})()`;

// Which GPU the numbers are from: a software adapter would make them meaningless.
const ADAPTER = `(async () => {
  const adapter = await navigator.gpu?.requestAdapter();
  const info = adapter?.info;
  return info ? { vendor: info.vendor, architecture: info.architecture, description: info.description, fallback: Boolean(info.isFallbackAdapter) } : null;
})()`;

// After the window, for three frames: whether the globe binds uniform buffers, so a -ubo run proves it took effect.
const UNIFORM_BUFFER_PROBE = `(async () => {
  if (typeof WebGL2RenderingContext === "undefined") return null;
  const proto = WebGL2RenderingContext.prototype, original = proto.bindBufferBase;
  let binds = 0;
  proto.bindBufferBase = function (target) {
    if (target === 0x8A11 && this.canvas?.classList?.contains("flight-app__canvas")) binds++;
    return original.apply(this, arguments);
  };
  try { await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
  finally { proto.bindBufferBase = original; }
  return binds;
})()`;

/** Collects a DevTools trace that Tracing.end hands back as a stream. */
async function stopTimeline(chrome, sessionId) {
  const complete = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { off(); reject(new Error("The DevTools trace never completed.")); }, 60000);
    const off = chrome.onEvent(message => {
      if (message.sessionId !== sessionId || message.method !== "Tracing.tracingComplete") return;
      clearTimeout(timer); off(); resolve(message.params.stream);
    });
  });
  await chrome.send("Tracing.end", {}, sessionId);
  const handle = await complete;
  let text = "";
  for (;;) {
    const chunk = await chrome.send("IO.read", { handle, size: 4 << 20 }, sessionId);
    text += chunk.base64Encoded ? Buffer.from(chunk.data, "base64").toString("utf8") : chunk.data;
    if (chunk.eof) break;
  }
  await chrome.send("IO.close", { handle }, sessionId);
  return text;
}

const report = { generatedAt: new Date().toISOString(), seconds, settleSeconds, route, headed, cpuThrottle, traceFrames, glCounts, timeline, mapDetails, settings,
  displayCompositing: headed, durationClock: route ? "accepted-physics-steps" : "wall-clock",
  baselineStatus: route ? "unverified-route-coverage" : "diagnostic", runs: {} };
let interrupted = false;
const stop = () => {
  interrupted = true;
  if (chrome) void chrome.close().catch(() => { /* The main finally still owns profile cleanup. */ });
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
try {
  for (const name of runNames) {
    if (interrupted) throw new Error("Flight profile interrupted.");
    const profileDirectory = path.join(out, `chrome-profile-${name}-${randomUUID()}`);
    await assertFlightProfilePath(root, profileDirectory);
    profileDirectories.push(profileDirectory);
    chrome = await openChrome(profileDirectory, undefined, ["--enable-webgpu-developer-features"], { headed });
    if (interrupted) throw new Error("Flight profile interrupted.");
    listenChrome(chrome);
    const run = RUNS[name];
    console.log(`\n== ${name}: globe ${run.globe}, attitude indicator ${run.attitude}`);
    const current = { exceptions: [], external: 0, routeWaitError: null };
    const { targetId } = await chrome.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await chrome.send("Target.attachToTarget", { targetId, flatten: true });
    sessions.set(sessionId, current);
    await chrome.send("Runtime.enable", {}, sessionId);
    await chrome.send("Page.enable", {}, sessionId);
    await chrome.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] }, sessionId);
    const deviceScaleFactor = await evaluate(chrome, sessionId, "window.devicePixelRatio");
    if (glCounts) await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: GL_COUNTS_SOURCE }, sessionId);
    if (run.uniformBuffers) {
      // Babylon's ExceptionList turns uniform buffers off for /Mac OS.+Chrome/; nothing else in the app reads "Mac OS".
      const userAgent = await evaluate(chrome, sessionId, "navigator.userAgent");
      if (!userAgent.includes("Mac OS")) throw new Error(`${name}: not a Mac user agent, so uniform buffers are already on; run ${name.replace(/-ubo$/, "")} instead.`);
      await chrome.send("Emulation.setUserAgentOverride", { userAgent: userAgent.replaceAll("Mac OS", "MacOS") }, sessionId);
    }
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor, mobile: false }, sessionId);
    if (googleKey) await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source:
      `if (location.origin === ${JSON.stringify(ORIGIN)}) localStorage.setItem('foss-earth.settings.v1', ${JSON.stringify(JSON.stringify({ version: 1, values: { "map.source.googleKey": googleKey, "map.source.basemap": "google" } }))});`,
    }, sessionId);
    // Both renderers, and any --set values, apply to this visit only, so the runs do not depend on what an earlier one saved.
    const query = new URLSearchParams({ flightPerf: "1", ...(mapDetails ? { terrainCapture: "1" } : {}), ...(route ? { dev: "1", route } : {}), renderer: run.globe,
      "set.osfs.renderer.attitudeIndicator": run.attitude, ...Object.fromEntries(Object.entries(settings).map(([id, value]) => [`set.${id}`, value])) });
    await chrome.send("Page.navigate", { url: `${ORIGIN}/fly/?${query}` }, sessionId);
    try {
      await waitForExpression(chrome, sessionId, "Boolean(window.osfsFrameProfiler) && window.osfsFrameProfiler.summary().frames > 60",
        arg("timeout") === undefined ? 180000 : timeoutSeconds * 1000);
    } catch (error) {
      const shot = await chrome.send("Page.captureScreenshot", { format: "png" }, sessionId);
      await writeArtifact(`${name}-stuck.png`, Buffer.from(shot.data, "base64"));
      throw new Error(`${name}: the flight never started (${error.message}). Exceptions: ${current.exceptions.join(" | ")}`);
    }
    // Throttled only once flying, so loading does not take N times as long.
    if (cpuThrottle > 1) await chrome.send("Emulation.setCPUThrottlingRate", { rate: cpuThrottle }, sessionId);
    if (traceFrames) await evaluate(chrome, sessionId, `window.osfsFrameProfiler.configure({ traceFrames: ${traceFrames} })`);
    let startMs = null;
    if (route) {
      // The app resets the larger profiler window when the route actually
      // starts. Do not discard its first seconds while streaming settles.
      try {
        await waitForExpression(chrome, sessionId, "Boolean(window.osfsFlightRoute) && window.osfsFlightRoute.status !== 'running'", timeoutSeconds * 1000);
      } catch (error) { current.routeWaitError = safe(error.message); }
    } else {
      await new Promise(resolve => setTimeout(resolve, settleSeconds * 1000));
      // A fresh window, after the spawn's streaming has settled.
      if (timeline) await chrome.send("Tracing.start", { transferMode: "ReturnAsStream", traceConfig: { recordMode: "recordAsMuchAsPossible",
        includedCategories: ["toplevel", "devtools.timeline", "disabled-by-default-devtools.timeline", "v8.execute", "disabled-by-default-v8.gc"] } }, sessionId);
      startMs = await evaluate(chrome, sessionId, `window.osfsFrameProfiler.enabled = false, window.osfsFrameProfiler.enabled = true${glCounts ? ", window.__osfsGlCounts.reset()" : ""}, performance.now()`);
      await new Promise(resolve => setTimeout(resolve, seconds * 1000));
    }
    const measured = JSON.parse(await evaluate(chrome, sessionId, SUMMARY(startMs)));
    if (timeline && !route) {
      const text = await stopTimeline(chrome, sessionId);
      await writeArtifact(`${name}-timeline.json`, text);
      measured.timeline = timelineSummary(JSON.parse(text));
      measured.timelineFile = `${name}-timeline.json`;
    }
    if (glCounts) measured.glCalls = glCallCounts(await evaluate(chrome, sessionId, "window.__osfsGlCounts.read()"));
    if (traceFrames) {
      const trace = await evaluate(chrome, sessionId, "JSON.stringify(window.osfsFrameProfiler.trace().frames)");
      await writeArtifact(`${name}-frames.json`, trace);
      measured.slowFrames = slowFrameComposition(JSON.parse(trace));
      measured.framesFile = `${name}-frames.json`;
    }
    if (run.globe === "webgl2") measured.uniformBufferBindsIn3Frames = await evaluate(chrome, sessionId, UNIFORM_BUFFER_PROBE);
    if (run.uniformBuffers && !measured.uniformBufferBindsIn3Frames) throw new Error(`${name}: the globe bound no uniform buffers, so the run is not on the phones' path.`);
    measured.gpuAdapter = await evaluate(chrome, sessionId, ADAPTER);
    const shot = await chrome.send("Page.captureScreenshot", { format: "png" }, sessionId);
    await writeArtifact(`${name}.png`, Buffer.from(shot.data, "base64"));
    if (route) {
      const trace = await evaluate(chrome, sessionId, "window.osfsFlightPerformance.exportTrace()");
      await writeArtifact(`${name}-flight-trace.json`, JSON.stringify(safe(trace)));
      measured.flightTraceFile = `${name}-flight-trace.json`;
      measured.trackingLimits = { altitudeMeters: 20, headingDeg: 5 };
      measured.withinTrackingLimits = measured.route?.maxAltitudeErrorMeters <= 20 && measured.route?.maxHeadingErrorDeg <= 5;
    }
    report.runs[name] = safe({ ...run, ...measured, externalRequests: current.external, exceptions: current.exceptions, routeWaitError: current.routeWaitError });
    if (route && measured.route?.status !== "complete") throw new Error(`${name}: route failed (${measured.route?.failure ?? current.routeWaitError ?? "missing route metadata"}).`);
    if (route && !measured.withinTrackingLimits) throw new Error(`${name}: route exceeded its 20m altitude or 5 degree heading tracking limit; controller tuning and a new run are required.`);

    const { summary } = measured;
    const fps = summary.frame.meanMs > 0 ? 1000 / summary.frame.meanMs : 0;
    console.log(`${summary.frames} frames, ${summary.frame.meanMs.toFixed(2)} ms apart (${fps.toFixed(0)} fps), p95 ${summary.frame.p95Ms.toFixed(2)} ms;`
      + ` measured ${summary.measuredMeanMs.toFixed(2)} ms. Aircraft: IAS ${measured.instrument.ias} kt, ALT ${measured.instrument.alt} ft, VS ${measured.instrument.vs} fpm.`
      + ` Globe GPU timing ${measured.gpuTimed ? "available" : "unavailable"}.`
      + ` GPU: ${measured.gpuAdapter ? `${measured.gpuAdapter.vendor} ${measured.gpuAdapter.architecture}${measured.gpuAdapter.fallback ? " (software fallback)" : ""}` : "no WebGPU adapter"}.`);
    for (const section of summary.sections) {
      const label = `${"  ".repeat(section.depth)}${section.name}`;
      console.log(`  ${label.padEnd(30)} mean ${section.meanMs.toFixed(3).padStart(7)} ms  p95 ${section.p95Ms.toFixed(3).padStart(7)} ms  ${(section.shareOfFrame * 100).toFixed(1).padStart(5)}% of frame`);
    }
    if (run.globe === "webgl2") console.log(`  uniform buffers: ${measured.uniformBufferBindsIn3Frames ? `on (${measured.uniformBufferBindsIn3Frames} binds in 3 frames)` : "off"}`);
    if (measured.glCalls?.frames) {
      const g = measured.glCalls.globe;
      console.log(`  GL a frame: ${g.calls} calls, ${g.draws} draws, ${g.uniformCalls} uniform*, ${g.uniformBufferUploads} uniform-buffer uploads (${g.uniformBufferBytes} B), ${g.uniformBufferBinds} buffer binds, ${g.programs} programs`);
    }
    if (measured.slowFrames) {
      const s = measured.slowFrames;
      console.log(`  slowest ${s.slowFrames} of ${s.frames} frames: ${s.slowBusyMeanMs} ms in sections against ${s.busyMeanMs} ms; added by ${s.sections.slice(0, 4).map(row => `${row.section} +${row.addedMs}`).join(", ")}`);
    }
    if (measured.timeline) console.log(`  timeline a frame: busy ${measured.timeline.busyMsPerFrame} ms; ${Object.entries(measured.timeline.selfMsPerFrame).map(([kind, ms]) => `${kind} ${ms}`).join(", ")}; forced in frame ${JSON.stringify(measured.timeline.forcedInFrameMsPerFrame)}`);
    if (current.exceptions.length) console.log(`  exceptions: ${current.exceptions.join(" | ")}`);
    await chrome.send("Target.closeTarget", { targetId });
    sessions.delete(sessionId);
    await chrome.close();
    chrome = null;
    await rm(profileDirectory, { recursive: true, force: true });
  }
} catch (error) {
  report.error = safe(error.message);
  process.exitCode = 1;
} finally {
  try { await chrome?.close(); }
  finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    report.interrupted = interrupted;
    for (const directory of profileDirectories) await rm(directory, { recursive: true, force: true });
    const saved = safe(report);
    await writeArtifact("report.json", JSON.stringify(saved, null, 2));
    await publish(saved);
  }
}
if (report.error) console.error(report.error);
console.log(`\nReport: ${path.relative(root, path.join(out, "report.json"))}`);
}
}
