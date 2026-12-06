import { describe, expect, it } from "vitest";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { attachDroneSimHttp, BRIDGE_PATH, droneSimBridge, isAllowedOrigin, isLoopbackAddress } from "./drone-sim-bridge.mjs";

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    const queue = [];
    const waiters = [];
    ws.addEventListener("message", event => {
      const value = typeof event.data === "string" ? JSON.parse(event.data) : new Uint8Array(event.data);
      const next = waiters.shift();
      if (next) next(value);
      else queue.push(value);
    });
    ws.addEventListener("open", () => {
      resolve({
        ws,
        sendJson(obj) { ws.send(JSON.stringify(obj)); },
        sendBinary(bytes) { ws.send(bytes); },
        nextMessage() {
          if (queue.length) return Promise.resolve(queue.shift());
          return new Promise(r => waiters.push(r));
        },
        close() {
          return new Promise(r => {
            if (ws.readyState === WebSocket.CLOSED) { r(); return; }
            ws.addEventListener("close", () => r(), { once: true });
            ws.close();
          });
        },
      });
    }, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
}

describe("drone-sim-bridge Vite plugin", () => {
  it("stays strictly opt-in behind OSFS_DRONE_SIM_BRIDGE=1", () => {
    const disabled = droneSimBridge({ env: {} });
    expect(disabled.config()).toBeUndefined();
    expect(disabled.transformIndexHtml()).toBeUndefined();

    const enabled = droneSimBridge({ env: { OSFS_DRONE_SIM_BRIDGE: "1" } });
    expect(enabled.config()).toEqual({ server: { host: "127.0.0.1" } });
    expect(enabled.transformIndexHtml()).toEqual([{
      tag: "script",
      injectTo: "head-prepend",
      children: `window.__OSFS_DRONE_SIM_BRIDGE__=${JSON.stringify(BRIDGE_PATH)}`,
    }]);
  });

  it("enforces loopback remote address and Origin checks", () => {
    expect(isLoopbackAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("::1")).toBe(true);
    expect(isLoopbackAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("192.168.1.50")).toBe(false);

    expect(isAllowedOrigin(undefined)).toBe(true);
    expect(isAllowedOrigin("http://127.0.0.1:7470")).toBe(true);
    expect(isAllowedOrigin("http://localhost:7470")).toBe(true);
    expect(isAllowedOrigin("https://evil.example")).toBe(false);
  });

  it("integrates WS control/telemetry with GET /__dev/drone-sim/stills/<sessionId>/<requestId>", async () => {
    let middleware;
    const server = createServer((req, res) => {
      middleware(req, res, () => {
        res.statusCode = 404;
        res.end("unhandled");
      });
    });
    const attached = attachDroneSimHttp(server);
    middleware = attached.middleware;

    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const baseWs = `ws://127.0.0.1:${port}${BRIDGE_PATH}`;
    const baseHttp = `http://127.0.0.1:${port}`;

    let sim;
    let ctrl;
    try {
      sim = await connectWs(`${baseWs}?role=sim`);
      ctrl = await connectWs(baseWs);

      // Open session
      ctrl.sendJson({ type: "open_session", aircraftId: "dji-mini2" });
      const simOpen = await sim.nextMessage();
      expect(simOpen.type).toBe("sim_open");
      const { sessionId } = simOpen;

      sim.sendJson({
        type: "sim_opened",
        sessionId,
        aircraftId: "dji-mini2",
        nativeWidth: 4000,
        nativeHeight: 3000,
        hfovRad: 1.2,
        vfovRad: 0.9,
        gimbalMinDeg: -90,
        gimbalMaxDeg: 20,
        webgpu: true,
        state: "hover",
      });
      const opened = await ctrl.nextMessage();
      expect(opened).toMatchObject({ type: "session_opened", sessionId, nativeWidth: 4000, nativeHeight: 3000 });

      // Capture still
      ctrl.sendJson({ type: "capture_still", sessionId, requestId: "shot_0001" });
      expect(await ctrl.nextMessage()).toEqual({ type: "capture_queued", sessionId, requestId: "shot_0001", state: "in_progress" });
      expect(await sim.nextMessage()).toEqual({ type: "sim_capture", sessionId, requestId: "shot_0001" });

      const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x08, 0x45, 0x78, 0x69, 0x66, 0xff, 0xd9]);
      const expectedSha = createHash("sha256").update(jpeg).digest("hex");
      sim.sendJson({
        type: "sim_still_header",
        sessionId,
        requestId: "shot_0001",
        width: 4000,
        height: 3000,
        scale: 1,
        pose: { headingDeg: 180, gimbalPitchDeg: -90 },
        simTimeS: 2.5,
        byteLength: jpeg.length,
      });
      sim.sendBinary(jpeg);

      const stored = await ctrl.nextMessage();
      expect(stored).toMatchObject({
        type: "capture_stored",
        sessionId,
        requestId: "shot_0001",
        sha256: expectedSha,
        width: 4000,
        height: 3000,
        scale: 1,
        byteLength: jpeg.length,
      });

      // Close session before downloading still: stored stills must remain available.
      ctrl.sendJson({ type: "close_session", sessionId });
      expect(await ctrl.nextMessage()).toMatchObject({ type: "session_closed", sessionId, code: "SESSION_CLOSED" });

      const response = await fetch(`${baseHttp}${stored.stillUrl}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/jpeg");
      expect(response.headers.get("x-shot-sha256")).toBe(expectedSha);
      expect(response.headers.get("x-shot-width")).toBe("4000");
      expect(response.headers.get("x-shot-height")).toBe("3000");
      expect(response.headers.get("x-shot-scale")).toBe("1");
      const downloaded = Buffer.from(await response.arrayBuffer());
      expect(downloaded.equals(jpeg)).toBe(true);
    } finally {
      await ctrl?.close();
      await sim?.close();
      attached.detach();
      await new Promise(resolve => server.close(resolve));
    }
  });
});
