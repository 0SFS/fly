// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { startDroneSimBridgeClient, type DroneSimSocketLike } from "./droneSimBridgeClient";
import type { DroneSimPort, DroneStill } from "./droneGate";

function makeFakeSocket() {
  const sent: Array<string | Uint8Array | ArrayBuffer> = [];
  const handlers: Record<string, Array<(arg?: unknown) => void>> = { open: [], close: [], error: [], message: [] };
  const socket: DroneSimSocketLike = {
    readyState: 1,
    send(data) { sent.push(data); },
    close() { for (const fn of handlers.close) fn(); },
    addEventListener(type: string, listener: (arg?: unknown) => void) { handlers[type]!.push(listener); },
  };
  return {
    socket,
    sent,
    receive(obj: unknown) {
      const data = JSON.stringify(obj);
      for (const fn of handlers.message) fn({ data });
    },
  };
}

describe("droneSimBridgeClient", () => {
  it("opens a session with hover placement, streams telemetry, uploads stills, and auto-closes on aircraft change", async () => {
    let activeId = "cessna-172";
    const generation = 1;
    const fakeWs = makeFakeSocket();
    const setAuthority = vi.fn();
    const resetHover = vi.fn();
    const fakeStill: DroneStill = {
      jpeg: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
      width: 4000,
      height: 3000,
      scale: 1,
      sha256: "a".repeat(64),
      pose: {
        headingDeg: 90, pitchDeg: 0, rollDeg: 0, gimbalPitchDeg: -45, gimbalYawDeg: 90, gimbalRollDeg: 0,
        latDeg: 45, lonDeg: -93, altM: 300, aglM: 100, timestampIso: "2026-11-27T18:00:00.000Z",
      },
      simTimeS: 2.5,
    };
    const port: DroneSimPort = {
      profile: () => activeId === "dji-mini2" ? {
        aircraftId: "dji-mini2", nativeWidth: 4000, nativeHeight: 3000, hfovRad: 1.2, vfovRad: 0.9, gimbalMinDeg: -90, gimbalMaxDeg: 20,
      } : null,
      webgpu: () => true,
      setAuthority,
      resetHover,
      telemetry: () => ({
        simTimeS: 1.2, headingDeg: 90, yawRateDegPerSec: 0, gimbalPitchDeg: -45, gimbalPitchRateDegPerSec: 0,
        cameraOrientation: { yawDeg: 90, pitchDeg: -45, rollDeg: 0 }, settled: true, onGround: false, armed: true,
        latDeg: 45, lonDeg: -93, altM: 300, aglM: 100,
      }),
      generation: () => generation,
      captureStill: vi.fn(async () => fakeStill),
    };
    const host = {
      switchAircraft: vi.fn(async (id: string) => { activeId = id; return null; }),
      placeHover: vi.fn(async () => true),
      setPaused: vi.fn(),
      isPaused: () => false,
    };

    const stop = startDroneSimBridgeClient("ws://127.0.0.1:7470/__dev/drone-sim", host, {
      telemetryIntervalMs: 10,
      createSocket: () => fakeWs.socket,
      getPort: () => port,
      getActiveAircraftId: () => activeId,
      ensureFeatureLoaded: async () => {},
    });

    try {
      fakeWs.receive({
        type: "sim_open",
        sessionId: "sess-1",
        aircraftId: "dji-mini2",
        hover: { latDeg: 45, lonDeg: -93, altM: 300, headingDeg: 90 },
      });
      await vi.waitFor(() => expect(fakeWs.sent.length).toBeGreaterThanOrEqual(1));
      expect(host.switchAircraft).toHaveBeenCalledWith("dji-mini2");
      expect(host.placeHover).toHaveBeenCalledWith({ latDeg: 45, lonDeg: -93, altM: 300, headingDeg: 90 });
      expect(resetHover).toHaveBeenCalledOnce();
      expect(setAuthority).toHaveBeenCalledWith({ yawDeg: 90, gimbalPitchDeg: 0 });
      expect(host.setPaused).toHaveBeenCalledWith(false);
      expect(JSON.parse(fakeWs.sent[0] as string)).toMatchObject({
        type: "sim_opened", sessionId: "sess-1", aircraftId: "dji-mini2", nativeWidth: 4000, nativeHeight: 3000, webgpu: true,
      });

      // Capture still sends header JSON then JPEG bytes.
      const beforeCapture = fakeWs.sent.length;
      fakeWs.receive({ type: "sim_capture", sessionId: "sess-1", requestId: "shot_0001" });
      await vi.waitFor(() => expect(fakeWs.sent.some(item => item instanceof Uint8Array)).toBe(true));
      const binIndex = fakeWs.sent.findIndex((item, idx) => idx >= beforeCapture && item instanceof Uint8Array);
      const header = JSON.parse(fakeWs.sent[binIndex - 1] as string);
      expect(header).toMatchObject({ type: "sim_still_header", sessionId: "sess-1", requestId: "shot_0001", width: 4000, height: 3000, scale: 1 });
      expect([...(fakeWs.sent[binIndex] as Uint8Array)]).toEqual([0xff, 0xd8, 0xff, 0xd9]);

      // Aircraft change triggers sim_session_ended with AIRCRAFT_CHANGED.
      activeId = "cessna-172";
      await vi.waitFor(() => expect(
        fakeWs.sent.some(item => typeof item === "string" && JSON.parse(item).type === "sim_session_ended"),
      ).toBe(true));
      const ended = fakeWs.sent
        .filter((item): item is string => typeof item === "string")
        .map(s => JSON.parse(s))
        .find(m => m.type === "sim_session_ended");
      expect(ended).toMatchObject({ sessionId: "sess-1", code: "AIRCRAFT_CHANGED" });
    } finally {
      stop();
    }
  });

  it("reports PLACEMENT_DECLINED when hover consent is rejected", async () => {
    const fakeWs = makeFakeSocket();
    const port: DroneSimPort = {
      profile: () => ({ aircraftId: "dji-mini2", nativeWidth: 4000, nativeHeight: 3000, hfovRad: 1.2, vfovRad: 0.9, gimbalMinDeg: -90, gimbalMaxDeg: 20 }),
      webgpu: () => true,
      setAuthority: vi.fn(),
      resetHover: vi.fn(),
      telemetry: () => null,
      generation: () => 0,
      captureStill: vi.fn(),
    };
    const host = {
      switchAircraft: vi.fn(async () => null),
      placeHover: vi.fn(async () => false),
      setPaused: vi.fn(),
      isPaused: () => true,
    };
    const stop = startDroneSimBridgeClient("ws://127.0.0.1:7470/__dev/drone-sim", host, {
      createSocket: () => fakeWs.socket,
      getPort: () => port,
      getActiveAircraftId: () => "dji-mini2",
      ensureFeatureLoaded: async () => {},
    });
    try {
      fakeWs.receive({
        type: "sim_open",
        sessionId: "sess-2",
        aircraftId: "dji-mini2",
        hover: { latDeg: 45, lonDeg: -93, altM: 300, headingDeg: 0 },
      });
      await vi.waitFor(() => expect(fakeWs.sent).toHaveLength(1));
      expect(JSON.parse(fakeWs.sent[0] as string)).toMatchObject({
        type: "sim_open_failed", sessionId: "sess-2", code: "PLACEMENT_DECLINED",
      });
    } finally {
      stop();
    }
  });
});
