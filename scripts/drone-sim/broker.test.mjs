import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { createDroneSimBroker } from "./broker.mjs";

function makePeer() {
  const sent = [];
  let closed = false;
  return {
    sent,
    peer: {
      get open() { return !closed; },
      sendJson(msg) { sent.push(msg); },
      close() { closed = true; },
    },
    drain() { return sent.splice(0, sent.length); },
  };
}

describe("drone-sim broker protocol", () => {
  it("opens a session, forwards wrapped targets & telemetry, stores stills, and replays idempotent requestIds", () => {
    let seq = 0;
    const broker = createDroneSimBroker({ makeId: id => `sess-${++seq}-${id}` });
    const sim = makePeer();
    const ctrl = makePeer();
    const simH = broker.attachSim(sim.peer);
    const ctrlH = broker.attachController(ctrl.peer);

    ctrlH.onText(JSON.stringify({
      type: "open_session",
      aircraftId: "dji-mini2",
      hover: { latDeg: 45, lonDeg: -93, altM: 300, headingDeg: -10 },
    }));
    expect(sim.drain()).toEqual([{
      type: "sim_open",
      sessionId: "sess-1-dji-mini2",
      aircraftId: "dji-mini2",
      hover: { latDeg: 45, lonDeg: -93, altM: 300, headingDeg: 350 },
    }]);

    simH.onText(JSON.stringify({
      type: "sim_opened",
      sessionId: "sess-1-dji-mini2",
      aircraftId: "dji-mini2",
      nativeWidth: 4000,
      nativeHeight: 3000,
      hfovRad: 1.2,
      vfovRad: 0.9,
      gimbalMinDeg: -90,
      gimbalMaxDeg: 20,
      webgpu: true,
      state: "hover",
    }));
    expect(ctrl.drain()).toEqual([{
      type: "session_opened",
      sessionId: "sess-1-dji-mini2",
      aircraftId: "dji-mini2",
      nativeWidth: 4000,
      nativeHeight: 3000,
      hfovRad: 1.2,
      vfovRad: 0.9,
      gimbalMinDeg: -90,
      gimbalMaxDeg: 20,
      supportedCommands: ["set_targets", "capture_still", "close_session"],
      state: "hover",
    }]);

    // Target wrap across 0/360 and telemetry forwarding.
    ctrlH.onText(JSON.stringify({ type: "set_targets", sessionId: "sess-1-dji-mini2", yawDeg: 725, gimbalPitchDeg: -30, holdPosition: true }));
    expect(sim.drain()).toEqual([{ type: "sim_set_targets", sessionId: "sess-1-dji-mini2", yawDeg: 5, gimbalPitchDeg: -30, holdPosition: true }]);

    simH.onText(JSON.stringify({
      type: "sim_telemetry",
      sessionId: "sess-1-dji-mini2",
      simTimeS: 1.5,
      headingDeg: -0.5,
      yawRateDegPerSec: 0.1,
      gimbalPitchDeg: -30,
      gimbalPitchRateDegPerSec: 0,
      cameraOrientation: { yawDeg: 359.5, pitchDeg: -30, rollDeg: 0 },
      settled: true,
    }));
    expect(ctrl.drain()).toEqual([{
      type: "telemetry",
      sessionId: "sess-1-dji-mini2",
      simTimeS: 1.5,
      headingDeg: 359.5,
      yawRateDegPerSec: 0.1,
      gimbalPitchDeg: -30,
      gimbalPitchRateDegPerSec: 0,
      cameraOrientation: { yawDeg: 359.5, pitchDeg: -30, rollDeg: 0 },
      settled: true,
    }]);

    // Capture still: immediate capture_queued, duplicate in_progress replay, busy refusal for other requestId.
    ctrlH.onText(JSON.stringify({ type: "capture_still", sessionId: "sess-1-dji-mini2", requestId: "shot_0001" }));
    expect(ctrl.drain()).toEqual([{ type: "capture_queued", sessionId: "sess-1-dji-mini2", requestId: "shot_0001", state: "in_progress" }]);
    expect(sim.drain()).toEqual([{ type: "sim_capture", sessionId: "sess-1-dji-mini2", requestId: "shot_0001" }]);

    // Replaying same requestId while in progress returns in_progress without re-sending sim_capture.
    ctrlH.onText(JSON.stringify({ type: "capture_still", sessionId: "sess-1-dji-mini2", requestId: "shot_0001" }));
    expect(ctrl.drain()).toEqual([{ type: "capture_queued", sessionId: "sess-1-dji-mini2", requestId: "shot_0001", state: "in_progress" }]);
    expect(sim.drain()).toEqual([]);

    // Different requestId while active gets CAMERA_BUSY.
    ctrlH.onText(JSON.stringify({ type: "capture_still", sessionId: "sess-1-dji-mini2", requestId: "shot_0002" }));
    expect(ctrl.drain()).toMatchObject([{ type: "capture_failed", requestId: "shot_0002", code: "CAMERA_BUSY" }]);
    expect(sim.drain()).toEqual([]);

    // Sim uploads still header + JPEG binary frame.
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    const expectedSha = createHash("sha256").update(jpeg).digest("hex");
    simH.onText(JSON.stringify({
      type: "sim_still_header",
      sessionId: "sess-1-dji-mini2",
      requestId: "shot_0001",
      width: 4000,
      height: 3000,
      scale: 1,
      pose: { headingDeg: 5, gimbalPitchDeg: -30 },
      simTimeS: 1.75,
      byteLength: jpeg.length,
    }));
    simH.onBinary(jpeg);
    const storedMsg = ctrl.drain();
    expect(storedMsg).toEqual([{
      type: "capture_stored",
      sessionId: "sess-1-dji-mini2",
      requestId: "shot_0001",
      byteLength: jpeg.length,
      sha256: expectedSha,
      width: 4000,
      height: 3000,
      scale: 1,
      pose: { headingDeg: 5, gimbalPitchDeg: -30 },
      simTimeS: 1.75,
      stillUrl: "/__dev/drone-sim/stills/sess-1-dji-mini2/shot_0001",
    }]);

    // Replaying stored requestId returns exact stored result without re-shooting.
    ctrlH.onText(JSON.stringify({ type: "capture_still", sessionId: "sess-1-dji-mini2", requestId: "shot_0001" }));
    expect(ctrl.drain()).toEqual(storedMsg);
    expect(sim.drain()).toEqual([]);

    // Close session retains stored stills and rejects stale commands with SESSION_CLOSED.
    ctrlH.onText(JSON.stringify({ type: "close_session", sessionId: "sess-1-dji-mini2" }));
    expect(ctrl.drain()).toMatchObject([{ type: "session_closed", sessionId: "sess-1-dji-mini2", code: "SESSION_CLOSED" }]);
    expect(sim.drain()).toEqual([{ type: "sim_close", sessionId: "sess-1-dji-mini2" }]);
    expect(broker.getStill("sess-1-dji-mini2", "shot_0001")).toMatchObject({ sha256: expectedSha, width: 4000, height: 3000, scale: 1 });

    ctrlH.onText(JSON.stringify({ type: "set_targets", sessionId: "sess-1-dji-mini2", yawDeg: 0, gimbalPitchDeg: 0, holdPosition: true }));
    expect(ctrl.drain()).toMatchObject([{ type: "error", code: "SESSION_CLOSED", request: "set_targets" }]);
    ctrlH.onText(JSON.stringify({ type: "capture_still", sessionId: "sess-1-dji-mini2", requestId: "shot_0003" }));
    expect(ctrl.drain()).toMatchObject([{ type: "capture_failed", code: "SESSION_CLOSED", requestId: "shot_0003" }]);
  });

  it("handles WEBGPU_UNAVAILABLE, NATIVE_SCALE_REQUIRED, close during capture, and AIRCRAFT_CHANGED", () => {
    let seq = 0;
    const broker = createDroneSimBroker({ makeId: id => `s-${++seq}-${id}` });
    const sim = makePeer();
    const ctrl = makePeer();
    const simH = broker.attachSim(sim.peer);
    const ctrlH = broker.attachController(ctrl.peer);

    // Non-WebGPU session omits capture_still and rejects captures with WEBGPU_UNAVAILABLE.
    ctrlH.onText(JSON.stringify({ type: "open_session", aircraftId: "dji-air2s" }));
    sim.drain();
    simH.onText(JSON.stringify({
      type: "sim_opened", sessionId: "s-1-dji-air2s", aircraftId: "dji-air2s",
      nativeWidth: 5472, nativeHeight: 3648, hfovRad: 1.3, vfovRad: 0.9, gimbalMinDeg: -90, gimbalMaxDeg: 24, webgpu: false,
    }));
    expect(ctrl.drain()[0].supportedCommands).toEqual(["set_targets", "close_session"]);
    ctrlH.onText(JSON.stringify({ type: "capture_still", sessionId: "s-1-dji-air2s", requestId: "r1" }));
    expect(ctrl.drain()).toMatchObject([{ type: "capture_failed", code: "WEBGPU_UNAVAILABLE", requestId: "r1" }]);

    // Supersede with WebGPU session, test NATIVE_SCALE_REQUIRED from sim and close_session during active capture.
    ctrlH.onText(JSON.stringify({ type: "open_session", aircraftId: "dji-mini2" }));
    expect(ctrl.drain()).toMatchObject([{ type: "session_closed", sessionId: "s-1-dji-air2s", code: "SESSION_CLOSED" }]);
    sim.drain();
    simH.onText(JSON.stringify({
      type: "sim_opened", sessionId: "s-2-dji-mini2", aircraftId: "dji-mini2",
      nativeWidth: 4000, nativeHeight: 3000, hfovRad: 1.2, vfovRad: 0.9, gimbalMinDeg: -90, gimbalMaxDeg: 20, webgpu: true,
    }));
    ctrl.drain();

    ctrlH.onText(JSON.stringify({ type: "capture_still", sessionId: "s-2-dji-mini2", requestId: "r-scale" }));
    ctrl.drain(); sim.drain();
    simH.onText(JSON.stringify({
      type: "sim_capture_failed", sessionId: "s-2-dji-mini2", requestId: "r-scale",
      code: "NATIVE_SCALE_REQUIRED", message: "GPU limit exceeded.",
    }));
    expect(ctrl.drain()).toMatchObject([{ type: "capture_failed", code: "NATIVE_SCALE_REQUIRED", requestId: "r-scale" }]);

    // Aircraft change during outstanding capture fails capture & closes session with AIRCRAFT_CHANGED.
    ctrlH.onText(JSON.stringify({ type: "capture_still", sessionId: "s-2-dji-mini2", requestId: "r-active" }));
    ctrl.drain(); sim.drain();
    simH.onText(JSON.stringify({
      type: "sim_session_ended", sessionId: "s-2-dji-mini2",
      code: "AIRCRAFT_CHANGED", reason: "Aircraft switched away.",
    }));
    expect(ctrl.drain()).toMatchObject([
      { type: "capture_failed", sessionId: "s-2-dji-mini2", requestId: "r-active", code: "AIRCRAFT_CHANGED" },
      { type: "session_closed", sessionId: "s-2-dji-mini2", code: "AIRCRAFT_CHANGED" },
    ]);
  });
});
