import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { flightProfileHtml, flightProfileReport, mapMeasurements, sessionMeasurements } from "./profile-flight-report.mjs";

const summary = {
  frames: 100, frame: { meanMs: 16, p50Ms: 15, p95Ms: 25, p99Ms: 44, maxMs: 66 },
  sections: [{ section: "flight/render", activeFrames: 80, meanMs: 4 }, { section: "<script>private</script>" }],
};

test("serialized browser probe restricts route bins, weights rates and adds owners before ranking peaks", () => {
  const channel = {
    ends: Float64Array.of(100, 200, 500, 600), lengths: Float64Array.of(100, 100, 300, 100),
    layers: [
      { owner: "physics", values: [999, 80, 0, 999] },
      { owner: "render", values: [999, 0, 40, 999] },
    ], notes: [],
  };
  const streams = {
    stream: kind => ({
      cpu: channel, gpu: { ...channel, unavailable: "private" },
      network: { ...channel, notes: ["private"] }, ram: { ...channel, layers: [] },
    })[kind],
    problem: () => null,
  };
  const page = {
    osfsFrameProfile: { session: { streams } },
    performance: { timeOrigin: 1000, getEntriesByName: () => [{ startTime: 123 }] },
    osfsLoadingDiagnostics: () => ({ outcome: "ready", elapsedMs: 111, context: "private" }),
  };
  const route = { startedAtEpochMs: 1100, completedAtEpochMs: 1550 };
  const probe = vm.runInNewContext(`(${sessionMeasurements})`);
  const data = probe(page, route, null, 900);
  assert.equal(data.durationMs, 450);
  assert.equal(data.loadingMs, 111);
  assert.equal(data.contentMs, 123);
  const { cpu, gpu, ram, network } = data.resources;
  assert.equal(cpu.coveredMs, 400);
  assert.equal(cpu.samples, 2);
  assert.equal(cpu.mean, 50);
  assert.equal(cpu.peak, 80);
  assert.equal(cpu.p95, 80);
  assert.equal(cpu.owners[0].owner, "render");
  assert.equal(gpu.status, "unavailable");
  assert.equal(gpu.mean, undefined);
  assert.equal(ram.status, "no recorded owners");
  assert.equal(network.status, "partial");
  assert.doesNotMatch(JSON.stringify(data), /private/);
  assert.equal(probe(page, null, 110, 210).resources.cpu.status, "no complete samples");
  assert.equal(probe(page, { startedAtEpochMs: null }, null, 900).durationMs, null);
});

test("the optional map sample distinguishes terrain buffers and model queues and excludes arbitrary details", () => {
  const probe = vm.runInNewContext(`(${mapMeasurements})`);
  assert.equal(probe({}), null);
  const sample = probe({ resources: { adoptedTiles: 42, encodedDemBytes: 1048576, decodedDemTiles: 20, redecodedDemTiles: 14,
    reusedDemGrids: 7, textureBytes: -1, source: "private" }, modelQueues: {
    cachedTiles: 32, cachedBytes: 32, waitingToParse: 4, peakWaitingToParse: 88, samples: 99, url: "private",
  } });
  const profile = flightProfileReport({ mapDetails: true, runs: { test: { summary, map: sample } } });
  const { resources, modelQueues } = profile.runs.test.map;
  assert.equal(resources.textureBytes, null);
  assert.equal(resources.decodedDemTiles, 20);
  assert.equal(resources.redecodedDemTiles, 14);
  assert.equal(modelQueues.peakWaitingToParse, 88);
  assert.equal(modelQueues.cachedBytes, undefined);
  assert.equal(profile.attributionOnly, true);
  assert.deepEqual(flightProfileReport(profile), profile);
  const html = flightProfileHtml(profile);
  assert.doesNotMatch(JSON.stringify(profile) + html, /private/);
  assert.match(html, /Peak waiting to parse<\/td><td>88/);
  assert.match(html, /1 MiB/);
  assert.match(html, /Decoded grids reused<\/td><td>7/);
});

test("offline CLI produces matching JSON and HTML from legacy reports with no page data", async () => {
  const cwd = path.resolve(import.meta.dirname, "..");
  await mkdir(path.join(cwd, "build"), { recursive: true });
  const out = await mkdtemp(path.join(cwd, "build", "profile-test-"));
  try {
    const source = path.join(out, "report.json");
    await writeFile(source, JSON.stringify({ settings: { url: "https://private" }, runs: { test: { summary, exceptions: ["private"] } } }));
    const stdout = execFileSync(process.execPath, ["scripts/profile-flight.mjs", "--json", "--read=" + source, "--out=" + out],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const profile = JSON.parse(stdout);
    assert.deepEqual(profile, JSON.parse(await readFile(path.join(out, "profile.json"), "utf8")));
    assert.deepEqual(flightProfileReport(profile), profile);
    assert.equal(profile.runs.test.resources.vram.status, "not captured");
    assert.equal(profile.runs.test.resources.vram.mean, null);
    assert.equal(profile.runs.test.summary.frame.p99Ms, 44);
    const html = await readFile(path.join(out, "profile.html"), "utf8");
    assert.match(html, /<td>44<\/td>/);
    assert.match(html, /flight\/render/);
    assert.match(html, /not captured/);
    assert.doesNotMatch(stdout + html, /private|<script|https?:/);
  } finally { await rm(out, { recursive: true, force: true }); }
});

test("HTML formats resources, exposes unavailable status, escapes text and stays offline", () => {
  const profile = flightProfileReport({ route: "<route>", runs: { "<run>": {
    summary, resources: {
      ram: { status: "recorded", samples: 3, coveredMs: 100, mean: 2_621_440, p95: 1_048_576, peak: 3_145_728,
        owners: [{ owner: "<owner>", mean: 1024, p95: 2048, peak: 4096 }] },
      gpu: { status: "unavailable", samples: null, coveredMs: null },
      network: { status: "recorded", samples: 2, coveredMs: 50, mean: 2048, p95: 1024, peak: 4096 },
    },
  } } });
  profile.route = "<route>";
  profile.runs["<run>"] = profile.runs.other;
  delete profile.runs.other;
  profile.runs["<run>"].resources.ram.owners[0].owner = "<owner>";
  const html = flightProfileHtml(profile);
  assert.match(html, /2\.5 MiB/);
  assert.match(html, /1 MiB/);
  assert.match(html, /2 KiB\/s/);
  assert.match(html, /status-off[^>]*>unavailable/);
  assert.match(html, /<td>—<\/td>/);
  assert.match(html, /&lt;route&gt;/);
  assert.match(html, /&lt;run&gt;/);
  assert.match(html, /&lt;owner&gt;/);
  assert.match(html, /role="region" tabindex="0"/);
  assert.match(html, /color-scheme:light dark/);
  assert.match(html, /default-src 'none'; style-src 'unsafe-inline'/);
  assert.doesNotMatch(html, /<script|<route>|<owner>/);
});
