import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import path from "node:path";
import { assertFlightProfilePath, flightGoogleKey, flightProfileOptions, redactFlightProfile } from "./profile-flight-options.mjs";

test("routes default to headed 180s; ordinary profiles keep existing defaults", () => {
  const attribution = { cpuThrottle: 1, traceFrames: 0, glCounts: false, timeline: false, settings: {} };
  assert.deepEqual(flightProfileOptions([]), { route: null, headed: false, seconds: 10, settleSeconds: 5, timeoutSeconds: 600, ...attribution });
  assert.deepEqual(flightProfileOptions(["--route=low"]), { route: "low", headed: true, seconds: 180, settleSeconds: 0, timeoutSeconds: 600, ...attribution });
  assert.deepEqual(flightProfileOptions(["--route=coastal"]), { route: "coastal", headed: true, seconds: 180, settleSeconds: 0, timeoutSeconds: 600, ...attribution });
  assert.equal(flightProfileOptions(["--route=cruise", "--headless"]).headed, false);
  assert.deepEqual(flightProfileOptions(["--build-only"]), flightProfileOptions([]));
  for (const args of [["--route=bad"], ["--seconds=NaN"], ["--timeout=0"], ["--headed", "--headless"], ["--route=low", "--seconds=10"], ["--build-only", "--no-build"]]) {
    assert.throws(() => flightProfileOptions(args));
  }
});

test("attribution options: throttle, per-frame trace, GL call counts and a DevTools timeline", () => {
  assert.deepEqual(flightProfileOptions(["--cpu-throttle=4", "--trace-frames=1200", "--gl-counts", "--timeline"]),
    { route: null, headed: false, seconds: 10, settleSeconds: 5, timeoutSeconds: 600, cpuThrottle: 4, traceFrames: 1200, glCounts: true, timeline: true, settings: {} });
  assert.equal(flightProfileOptions(["--route=low", "--trace-frames=600"]).traceFrames, 600);
  for (const args of [["--cpu-throttle=0.5"], ["--cpu-throttle=NaN"], ["--trace-frames=-1"], ["--trace-frames=1.5"],
    ["--route=low", "--gl-counts"], ["--route=cruise", "--timeline"]]) {
    assert.throws(() => flightProfileOptions(args));
  }
});

test("--set passes visit settings for comparisons, never credentials or run-owned choices", () => {
  assert.deepEqual(flightProfileOptions(["--route=coastal", "--set=sky.atmosphere.aerialPerspective=off", "--set=map.ocean=flat"]).settings,
    { "sky.atmosphere.aerialPerspective": "off", "map.ocean": "flat" });
  assert.deepEqual(flightProfileOptions(["--set=map.ocean.coastBufferMeters=5000"]).settings, { "map.ocean.coastBufferMeters": "5000" });
  for (const args of [["--set=map.ocean"], ["--set==flat"], ["--set=ocean=flat"], ["--set=map.ocean="], ["--set=map..ocean=flat"],
    ["--set=map.source.googleKey=abc"], ["--set=osfs.renderer.attitudeIndicator=webgpu"], ["--set=map.ocean=flat", "--set=map.ocean=off"],
    [`--set=map.ocean=${"x".repeat(201)}`], ["--set=map.ocean=a\nb"]]) {
    assert.throws(() => flightProfileOptions(args));
  }
  // An invalid --set never echoes its value, which might be a key.
  assert.throws(() => flightProfileOptions(["--set=bad id=secret-value"]), error => !error.message.includes("secret-value"));
});

test("key lookup reads only the named variable, preferring environment then agreed files", async () => {
  assert.equal(await flightGoogleKey({ env: { GOOGLE_3D_TILES_KEY: " canonical-key ", FOSS_EARTH_GOOGLE_KEY: "legacy-key" }, read: () => assert.fail("should not read") }), "canonical-key");
  assert.equal(await flightGoogleKey({ env: { GOOGLE_3D_TILES_KEY: " ", FOSS_EARTH_GOOGLE_KEY: "env-key" }, read: () => assert.fail("should not read") }), "env-key");
  const seen = [];
  const key = await flightGoogleKey({ env: { GOOGLE_MAPS_API_KEY: "ignored" }, files: ["first", "second"], read: async file => {
    seen.push(file);
    return file === "first" ? "ANOTHER_KEY=ignored\n" : 'export FOSS_EARTH_GOOGLE_KEY="named-key" # local\n';
  } });
  assert.equal(key, "named-key");
  assert.deepEqual(seen, ["first", "second"]);
});

test("canonical keys in agreed files take precedence over earlier legacy values", async () => {
  const files = ["first", "second"];
  const read = async file => file === "first"
    ? 'GOOGLE_3D_TILES_KEY=" "\nFOSS_EARTH_GOOGLE_KEY=legacy-key\n'
    : 'export GOOGLE_3D_TILES_KEY="canonical-key" # local\nFOSS_EARTH_GOOGLE_KEY=other-legacy-key\n';
  assert.equal(await flightGoogleKey({ env: {}, files, read }), "canonical-key");
  assert.equal(await flightGoogleKey({ env: { FOSS_EARTH_GOOGLE_KEY: "legacy-env" }, files, read }), "legacy-env");
  assert.equal(await flightGoogleKey({ env: {}, files: ["first"], read }), "legacy-key");
  assert.equal(await flightGoogleKey({ env: {}, files: ["first"], read: async () => "GOOGLE_3D_TILES_KEY=\nFOSS_EARTH_GOOGLE_KEY=legacy-key\n" }), "legacy-key");
});

test("report redaction covers nested URLs and exact key occurrences", () => {
  const safe = redactFlightProfile({ exceptions: ["https://tiles.test/?key=secret&session=token"], nested: { googleKey: "secret", text: "secret was omitted" } }, ["secret"]);
  assert.deepEqual(safe, { exceptions: ["https://tiles.test/?key=[redacted]&session=[redacted]"], nested: { googleKey: "[redacted]", text: "[redacted] was omitted" } });
});

test("report redaction removes gkey from nested URLs and objects without known secrets", () => {
  const safe = redactFlightProfile({ urls: ["https://app.test/?gkey=private-url&key=legacy-private", "https://app.test/?GKEY=upper-private"], nested: { gkey: "private-object" } });
  assert.deepEqual(safe, { urls: ["https://app.test/?gkey=[redacted]&key=[redacted]", "https://app.test/?GKEY=[redacted]"], nested: { gkey: "[redacted]" } });
});

test("profile output rejects paths outside build, ignored-state failures and symlink ancestors", async () => {
  const build = path.join(await realpath(process.cwd()), "build");
  await mkdir(build, { recursive: true });
  const root = await mkdtemp(path.join(build, "profile-output-test-"));
  const options = { ignored: async () => true };
  try {
    await mkdir(path.join(root, "build"));
    assert.equal(await assertFlightProfilePath(root, path.join(root, "build", "safe", "profile"), options), path.join(root, "build", "safe", "profile"));
    await assert.rejects(assertFlightProfilePath(root, path.join(root, "outside"), options), /inside/);
    await assert.rejects(assertFlightProfilePath(root, path.join(root, "build", "safe"), { ignored: async () => false }), /gitignored/);
    await symlink(root, path.join(root, "build", "linked"));
    await assert.rejects(assertFlightProfilePath(root, path.join(root, "build", "linked", "profile"), options), /symbolic links/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
