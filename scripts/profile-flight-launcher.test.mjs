import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { flightProfileForm } from "./profile-flight-form.mjs";
import { chooseFlightProfile, flightProfileArguments } from "./profile-flight-launcher.mjs";
import { flightProfileOptions } from "./profile-flight-options.mjs";

const root = path.resolve(import.meta.dirname, "..");
const defaults = { run: "webgpu-webgpu", seconds: 10, settle: 5, terrain: "default", reuse: 0, headed: false };

test("form previews and CLI use the same constrained arguments and visit-only settings", () => {
  const html = flightProfileForm(flightProfileArguments);
  const source = html.match(/<script>([\s\S]+?)<\/script>/)[1];
  const fields = {};
  const window = {};
  const document = { querySelector: id => fields[id.slice(1)] ??= { addEventListener(kind, fn) { this[kind] = fn; } } };
  for (const [key, value] of Object.entries(defaults)) {
    const element = document.querySelector("#" + key);
    Object.assign(element, { value, checked: value, valueAsNumber: value });
  }
  vm.runInNewContext(source, { window, document });
  const form = fields["profile-form"];
  const preview = args => assert.equal(fields.preview.textContent, "node scripts/profile-flight.mjs " + args.join(" "));
  preview(flightProfileArguments(defaults));
  assert.equal(fields.reuse.disabled, true);
  fields.terrain.value = "aws";
  fields.reuse.valueAsNumber = 512;
  fields.headed.checked = true;
  fields.mapDetails.checked = true;
  form.change();
  assert.equal(fields.reuse.disabled, false);
  form.submit({ preventDefault() {} });
  const args = flightProfileArguments(window.flightProfileChoice);
  preview(args);
  const parsed = flightProfileOptions(args);
  assert.ok(args.includes("--map-details"));
  assert.equal(parsed.headed, true);
  assert.deepEqual(parsed.settings, { "map.source.basemap": "usgs-imagery", "map.source.elevation": "aws-terrarium", "map.loader.reuseEntries": "512" });
  fields.cancel.click();
  assert.equal(window.flightProfileChoice, false);
  fields.settle.valueAsNumber = NaN;
  form.submit({ preventDefault() {} });
  assert.equal(window.flightProfileChoice, false);
  assert.match(fields.error.textContent, /settle/);
});

test("the launcher accepts typed choices only and cannot supply a path, token or arbitrary argument", () => {
  for (const overrides of [{ run: "webgpu-webgpu --json" }, { terrain: "google" }, { headed: 1 }, { reuse: -1 },
    { seconds: Infinity }, { seconds: 181 }, { settle: 0.1 }, { reuse: "20" }, { run: "__proto__" }]) {
    assert.throws(() => flightProfileArguments({ ...defaults, ...overrides }));
  }
  const args = flightProfileArguments({ ...defaults, run: "all", terrain: "mapterhorn", out: "/tmp", token: "ignore", extra: "--json" });
  assert.equal(args[0].slice("--runs=".length).split(",").length, 4);
  assert.equal(flightProfileOptions(args).settings["map.source.elevation"], "mapterhorn");
  assert.doesNotMatch(args.join(" "), /ignore|--out|--json|tmp/);
});

test("the setup browser and its private profile retire before the CLI receives a run or cancellation", async () => {
  for (const choice of [defaults, false]) {
    let closed = false, directory;
    const args = await chooseFlightProfile(root, async folder => {
      directory = folder;
      let event;
      return {
        onEvent(listener) { event = listener; },
        async close() { closed = true; },
        async send(method, params) {
          switch (method) {
            case "Target.getTargets": return { targetInfos: [{ targetId: "page", type: "page", url: "about:blank" }] };
            case "Target.attachToTarget": return { sessionId: "ui" };
            case "Runtime.enable": return event({ method: "Runtime.executionContextCreated", sessionId: "ui",
              params: { context: { uniqueId: "isolated", auxData: { isDefault: true } } } });
            case "Page.getFrameTree": return { frameTree: { frame: { id: "frame", url: "about:blank" } } };
            case "Runtime.evaluate":
              assert.equal(params.uniqueContextId, "isolated");
              return { result: { value: choice } };
            case "Page.setDocumentContent": return assert.match(params.html, /flightProfileChoice/);
            case "Page.enable": return {};
            default: throw new Error("Unexpected browser operation");
          }
        },
      };
    });
    assert.equal(closed, true);
    await assert.rejects(access(directory), { code: "ENOENT" });
    assert.deepEqual(args, choice ? flightProfileArguments(choice) : null);
  }
});
