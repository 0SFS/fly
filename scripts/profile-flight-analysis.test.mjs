import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { GL_COUNTS_SOURCE, glCallCounts, slowFrameComposition, timelineKind, timelineSummary } from "./profile-flight-analysis.mjs";

test("the GL wrapper counts calls per context, splits uniform-buffer uploads with bytes, and still calls through", () => {
  const calls = [];
  class WebGL2RenderingContext {
    drawElements() { calls.push("draw"); return "drawn"; }
    uniformMatrix4fv() {}
    bufferSubData() {}
  }
  const frameCallbacks = [];
  const context = { WebGL2RenderingContext, requestAnimationFrame: callback => frameCallbacks.push(callback) };
  context.self = context;
  vm.runInNewContext(GL_COUNTS_SOURCE, context);
  const globe = new WebGL2RenderingContext(), other = new WebGL2RenderingContext();
  globe.canvas = { classList: { contains: name => name === "flight-app__canvas" } };
  other.canvas = { classList: { contains: () => false } };
  assert.equal(globe.drawElements(), "drawn");
  globe.uniformMatrix4fv();
  globe.bufferSubData(0x8A11, 0, new Float32Array(16));
  globe.bufferSubData(0x8A11, 0, new Float32Array(64), 8, 4);
  globe.bufferSubData(0x8892, 0, new Uint8Array(10));
  other.drawElements();
  frameCallbacks.shift()();
  assert.deepEqual(calls, ["draw", "draw"]);
  const counts = glCallCounts(context.__osfsGlCounts.read());
  assert.equal(counts.frames, 1);
  assert.equal(counts.globe.draws, 1);
  assert.equal(counts.globe.uniformCalls, 1);
  assert.equal(counts.globe.uniformBufferUploads, 2);
  assert.equal(counts.globe.uniformBufferBytes, 64 + 16);
  assert.equal(counts.globe.otherBufferBytes, 10);
  assert.equal(counts.otherContexts.draws, 1);
  context.__osfsGlCounts.reset();
  assert.equal(glCallCounts(context.__osfsGlCounts.read()).frames, 0);
});

test("slow-frame composition names the section that makes the slowest frames slow", () => {
  const frames = Array.from({ length: 100 }, (_, index) => ({
    intervalMs: index % 20 === 0 ? 33 : 16.7,
    sections: { render: 2, map: index % 20 === 0 ? 9 : 1, "map/raster tiles": index % 20 === 0 ? 8 : 0.5, "gpu/globe": 50 },
  }));
  const result = slowFrameComposition(frames);
  assert.equal(result.slowFrames, 5);
  assert.equal(result.sections[0].section, "map");
  assert.equal(result.sections[0].slowMeanMs, 9);
  assert.equal(result.slowBusyMeanMs, 11);
  assert.equal(result.busyMeanMs, 3.4);
  assert.equal(result.intervalP95Ms, 33);
});

test("timeline events are sorted into kinds of work", () => {
  assert.equal(timelineKind("MinorGC"), "garbage collection");
  assert.equal(timelineKind("V8.GC_SCAVENGER"), "garbage collection");
  assert.equal(timelineKind("UpdateLayoutTree"), "style");
  assert.equal(timelineKind("Layout"), "layout");
  assert.equal(timelineKind("Commit"), "paint and commit");
  assert.equal(timelineKind("FireAnimationFrame"), "script");
  assert.equal(timelineKind("SomethingNew"), "other");
});

test("the timeline summary gives self time per frame, forced style and layout, and tasks outside frames", () => {
  const thread = { pid: 1, tid: 2 };
  const x = (name, ts, dur) => ({ ...thread, ph: "X", name, ts, dur });
  const events = [
    { ...thread, ph: "M", name: "thread_name", args: { name: "CrRendererMain" } },
    // Frame 1: a 10 ms task; the callback takes 8, of which layout forced by script takes 2.
    x("RunTask", 0, 10_000), x("FireAnimationFrame", 500, 8_000), x("FunctionCall", 600, 7_000), x("Layout", 1_000, 2_000),
    // A worker message between frames, with a minor collection inside it.
    x("RunTask", 12_000, 3_000), x("FunctionCall", 12_100, 2_800), x("MinorGC", 13_000, 1_000),
    // Frame 2: style and paint in the lifecycle, after the callback.
    x("RunTask", 16_000, 6_000), x("FireAnimationFrame", 16_100, 3_000), { ...thread, ph: "B", name: "UpdateLayoutTree", ts: 19_200 },
    { ...thread, ph: "E", name: "UpdateLayoutTree", ts: 20_200 }, x("Paint", 20_300, 1_500),
    // Another thread's work is ignored.
    { pid: 1, tid: 9, ph: "X", name: "Layout", ts: 0, dur: 50_000 },
  ];
  const summary = timelineSummary({ traceEvents: events });
  assert.equal(summary.frames, 2);
  assert.equal(summary.frameTasks, 2);
  assert.equal(summary.otherTasks, 1);
  assert.equal(summary.busyMsPerFrame, 9.5);
  assert.equal(summary.otherTaskMsPerFrame, 1.5);
  assert.equal(summary.selfMsPerFrame.layout, 1);
  assert.equal(summary.selfMsPerFrame.style, 0.5);
  assert.equal(summary.selfMsPerFrame["garbage collection"], 0.5);
  assert.equal(summary.selfMsPerFrame["paint and commit"], 0.75);
  assert.deepEqual(summary.forcedInFrameMsPerFrame, { layout: 1 });
  assert.equal(timelineSummary({ traceEvents: [] }), null);
});
