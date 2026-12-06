/**
 * Development-only browser executor for the 0SFS drone simulator bridge.
 *
 * Loaded lazily from `createFlightSimApp` ONLY when `import.meta.env.DEV` is
 * true and `OSFS_DRONE_SIM_BRIDGE=1` injected `window.__OSFS_DRONE_SIM_BRIDGE__`.
 * Talks to the applied drone feature exclusively through `droneGate` so the
 * lazy drone chunk boundary stays intact.
 */
import { activeAircraftId, droneHooks, loadDroneFeature, type DroneSimPort } from "./droneGate";

export interface DroneSimHoverTarget {
  latDeg: number;
  lonDeg: number;
  altM: number;
  headingDeg: number;
}

export interface DroneSimHost {
  switchAircraft(aircraftId: string): Promise<string | null>;
  placeHover(hover: DroneSimHoverTarget): Promise<boolean>;
  setPaused(paused: boolean): void;
  isPaused(): boolean;
}

export interface DroneSimSocketLike {
  readonly readyState: number;
  send(data: string | Uint8Array | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open" | "close" | "error", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
}

export interface DroneSimClientOptions {
  telemetryIntervalMs?: number;
  reconnectDelayMs?: number;
  createSocket?: (url: string) => DroneSimSocketLike;
  getPort?: () => DroneSimPort | null;
  getActiveAircraftId?: () => string | null;
  ensureFeatureLoaded?: () => Promise<void>;
}

const WS_OPEN = 1;

function errorCode(error: unknown, fallback: string): string {
  if (error && typeof error === "object" && "code" in error && typeof (error as { code?: unknown }).code === "string") {
    return (error as { code: string }).code;
  }
  return fallback;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function buildSocketUrl(bridgePath: string): string {
  if (/^wss?:\/\//i.test(bridgePath)) {
    const u = new URL(bridgePath);
    u.searchParams.set("role", "sim");
    return u.toString();
  }
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const u = new URL(bridgePath, `${protocol}//${window.location.host}`);
  u.searchParams.set("role", "sim");
  return u.toString();
}

export function startDroneSimBridgeClient(
  bridgePath: string,
  host: DroneSimHost,
  options: DroneSimClientOptions = {},
): () => void {
  const telemetryIntervalMs = options.telemetryIntervalMs ?? 50;
  const reconnectDelayMs = options.reconnectDelayMs ?? 1000;
  const createSocket = options.createSocket ?? ((url: string) => new WebSocket(url) as unknown as DroneSimSocketLike);
  const getPort = options.getPort ?? (() => droneHooks()?.simBridge ?? null);
  const getActiveAircraftId = options.getActiveAircraftId ?? activeAircraftId;
  const ensureFeatureLoaded = options.ensureFeatureLoaded ?? loadDroneFeature;

  let stopped = false;
  let socket: DroneSimSocketLike | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let telemetryTimer: ReturnType<typeof setInterval> | null = null;
  let openToken = 0;

  let active: {
    sessionId: string;
    aircraftId: string;
    openedGeneration: number;
    abort: AbortController;
  } | null = null;

  function sendJson(payload: unknown): void {
    if (socket && socket.readyState === WS_OPEN) {
      socket.send(JSON.stringify(payload));
    }
  }

  function clearActive(releaseAuthority = true): void {
    if (telemetryTimer !== null) {
      clearInterval(telemetryTimer);
      telemetryTimer = null;
    }
    if (!active) return;
    const prev = active;
    active = null;
    prev.abort.abort();
    if (releaseAuthority) {
      try { getPort()?.setAuthority(null); } catch { /* ignore during teardown */ }
    }
  }

  function endActive(code: "AIRCRAFT_CHANGED" | "SESSION_CLOSED", reason: string): void {
    if (!active) return;
    const { sessionId } = active;
    clearActive(true);
    sendJson({ type: "sim_session_ended", sessionId, code, reason });
  }

  function startTelemetryLoop(): void {
    if (telemetryTimer !== null) clearInterval(telemetryTimer);
    telemetryTimer = setInterval(() => {
      if (!active) return;
      const port = getPort();
      const currentAircraft = getActiveAircraftId();
      if (!port || currentAircraft !== active.aircraftId || port.profile()?.aircraftId !== active.aircraftId) {
        endActive("AIRCRAFT_CHANGED", "The active aircraft changed.");
        return;
      }
      if (port.generation() !== active.openedGeneration) {
        endActive("SESSION_CLOSED", "The simulator scene or flight state changed.");
        return;
      }
      const telemetry = port.telemetry();
      if (!telemetry) return;
      sendJson({
        type: "sim_telemetry",
        sessionId: active.sessionId,
        simTimeS: telemetry.simTimeS,
        headingDeg: telemetry.headingDeg,
        yawRateDegPerSec: telemetry.yawRateDegPerSec,
        gimbalPitchDeg: telemetry.gimbalPitchDeg,
        gimbalPitchRateDegPerSec: telemetry.gimbalPitchRateDegPerSec,
        cameraOrientation: telemetry.cameraOrientation,
        settled: telemetry.settled,
      });
    }, telemetryIntervalMs);
  }

  async function handleOpen(msg: {
    sessionId: string;
    aircraftId: string;
    hover?: DroneSimHoverTarget;
  }): Promise<void> {
    const token = ++openToken;
    clearActive(true);

    try {
      if (getActiveAircraftId() !== msg.aircraftId) {
        const failure = await host.switchAircraft(msg.aircraftId);
        if (stopped || token !== openToken) return;
        if (failure) {
          sendJson({ type: "sim_open_failed", sessionId: msg.sessionId, code: "AIRCRAFT_CHANGED", message: failure });
          return;
        }
      }
      await ensureFeatureLoaded();
      if (stopped || token !== openToken) return;
      const port = getPort();
      const profile = port?.profile();
      if (!port || !profile || profile.aircraftId !== msg.aircraftId) {
        sendJson({
          type: "sim_open_failed",
          sessionId: msg.sessionId,
          code: "AIRCRAFT_CHANGED",
          message: `Drone "${msg.aircraftId}" is not active.`,
        });
        return;
      }

      if (msg.hover) {
        const placed = await host.placeHover(msg.hover);
        if (stopped || token !== openToken) return;
        if (!placed) {
          sendJson({
            type: "sim_open_failed",
            sessionId: msg.sessionId,
            code: "PLACEMENT_DECLINED",
            message: "Hover placement was declined or cancelled.",
          });
          return;
        }
        port.resetHover();
      }

      const initialYaw = msg.hover?.headingDeg ?? port.telemetry()?.headingDeg ?? 0;
      port.setAuthority({ yawDeg: initialYaw, gimbalPitchDeg: 0 });
      host.setPaused(false);

      active = {
        sessionId: msg.sessionId,
        aircraftId: profile.aircraftId,
        openedGeneration: port.generation(),
        abort: new AbortController(),
      };

      sendJson({
        type: "sim_opened",
        sessionId: msg.sessionId,
        aircraftId: profile.aircraftId,
        nativeWidth: profile.nativeWidth,
        nativeHeight: profile.nativeHeight,
        hfovRad: profile.hfovRad,
        vfovRad: profile.vfovRad,
        gimbalMinDeg: profile.gimbalMinDeg,
        gimbalMaxDeg: profile.gimbalMaxDeg,
        webgpu: port.webgpu(),
        state: "hover",
      });
      startTelemetryLoop();
    } catch (error) {
      if (stopped || token !== openToken) return;
      clearActive(true);
      sendJson({
        type: "sim_open_failed",
        sessionId: msg.sessionId,
        code: errorCode(error, "OPEN_FAILED"),
        message: errorMessage(error),
      });
    }
  }

  function handleMessage(raw: unknown): void {
    if (typeof raw !== "string") return;
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(raw) as Record<string, unknown>; } catch { return; }
    const type = msg.type;
    if (type === "sim_open" && typeof msg.sessionId === "string" && typeof msg.aircraftId === "string") {
      void handleOpen({
        sessionId: msg.sessionId,
        aircraftId: msg.aircraftId,
        hover: msg.hover as DroneSimHoverTarget | undefined,
      });
      return;
    }
    if (type === "sim_set_targets" && typeof msg.sessionId === "string") {
      if (!active || active.sessionId !== msg.sessionId) return;
      const port = getPort();
      if (!port) { endActive("AIRCRAFT_CHANGED", "Drone feature is no longer active."); return; }
      try {
        port.setAuthority({ yawDeg: Number(msg.yawDeg), gimbalPitchDeg: Number(msg.gimbalPitchDeg) });
      } catch (error) {
        endActive(errorCode(error, "SESSION_CLOSED") === "AIRCRAFT_CHANGED" ? "AIRCRAFT_CHANGED" : "SESSION_CLOSED", errorMessage(error));
      }
      return;
    }
    if (type === "sim_capture" && typeof msg.sessionId === "string" && typeof msg.requestId === "string") {
      if (!active || active.sessionId !== msg.sessionId) return;
      const sessionId = msg.sessionId;
      const requestId = msg.requestId;
      const port = getPort();
      if (!port) {
        sendJson({ type: "sim_capture_failed", sessionId, requestId, code: "AIRCRAFT_CHANGED", message: "Drone feature unavailable." });
        return;
      }
      void port.captureStill(active.abort.signal).then(still => {
        if (!active || active.sessionId !== sessionId || !socket || socket.readyState !== WS_OPEN) return;
        sendJson({
          type: "sim_still_header",
          sessionId,
          requestId,
          width: still.width,
          height: still.height,
          scale: still.scale,
          pose: still.pose,
          simTimeS: still.simTimeS,
          byteLength: still.jpeg.byteLength,
          sha256: still.sha256,
        });
        socket.send(still.jpeg);
      }, error => {
        if (!active || active.sessionId !== sessionId) return;
        sendJson({
          type: "sim_capture_failed",
          sessionId,
          requestId,
          code: errorCode(error, "CAPTURE_FAILED"),
          message: errorMessage(error),
        });
      });
      return;
    }
    if (type === "sim_close" && typeof msg.sessionId === "string") {
      if (active && active.sessionId === msg.sessionId) clearActive(true);
      openToken += 1;
    }
  }

  function scheduleReconnect(): void {
    if (stopped || reconnectTimer !== null) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, reconnectDelayMs);
  }

  function connect(): void {
    if (stopped) return;
    const ws = createSocket(buildSocketUrl(bridgePath));
    socket = ws;
    ws.addEventListener("message", event => handleMessage(event.data));
    ws.addEventListener("close", () => {
      if (socket !== ws) return;
      socket = null;
      clearActive(true);
      scheduleReconnect();
    });
    ws.addEventListener("error", () => {
      // `close` handles cleanup and reconnect.
    });
  }

  connect();

  return () => {
    if (stopped) return;
    stopped = true;
    openToken += 1;
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    clearActive(true);
    socket?.close(1000, "App destroyed.");
    socket = null;
  };
}
