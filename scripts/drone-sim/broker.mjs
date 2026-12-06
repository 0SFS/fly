/**
 * Pure protocol broker for the development-only 0SFS drone simulator bridge.
 *
 * Owns session lifecycle, single-shot idempotency, refusal codes, and the
 * in-memory still store. Transport adapters (the Vite dev plugin in `fly` or
 * unit test fakes) only pass peer connections and messages into this module.
 */
import { createHash, randomBytes } from "node:crypto";

export const ALLOWED_AIRCRAFT = new Set(["dji-mini2", "dji-air2s"]);
const VALID_ID = /^[A-Za-z0-9._-]{1,128}$/;

function wrap360(degrees) {
  const wrapped = ((degrees % 360) + 360) % 360;
  return wrapped >= 360 - 1e-12 ? 0 : wrapped;
}

function makeSessionId(aircraftId) {
  const stamp = new Date().toISOString().replace(/[-:.]/g, "").slice(0, 15) + "Z";
  return `${stamp}-${aircraftId}-${randomBytes(4).toString("hex")}`;
}

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function stillPath(sessionId, requestId) {
  return `/__dev/drone-sim/stills/${encodeURIComponent(sessionId)}/${encodeURIComponent(requestId)}`;
}

function sendJson(peer, payload) {
  if (peer?.open) peer.sendJson(payload);
}

/**
 * @typedef {{
 *   open: boolean;
 *   sendJson(payload: unknown): void;
 *   close?(code?: number, reason?: string): void;
 * }} BrokerPeer
 */

export function createDroneSimBroker({ makeId = makeSessionId } = {}) {
  /** @type {BrokerPeer | null} */
  let simPeer = null;
  /** @type {{ sessionId: string; owner: BrokerPeer; aircraftId: string } | null} */
  let pendingOpen = null;
  /**
   * @type {{
   *   sessionId: string;
   *   owner: BrokerPeer;
   *   aircraftId: string;
   *   webgpu: boolean;
   *   activeCapture: { requestId: string } | null;
   *   storedCaptures: Map<string, Record<string, unknown>>;
   * } | null}
   */
  let activeSession = null;
  /** @type {{ sessionId: string; requestId: string; width: number; height: number; scale: number; pose: unknown; simTimeS: number; byteLength: number } | null} */
  let pendingUpload = null;
  /** @type {Map<string, { jpeg: Buffer; sha256: string; width: number; height: number; scale: number; byteLength: number }>} */
  const stills = new Map();

  function closePendingOpen(code, message) {
    if (!pendingOpen) return;
    const opening = pendingOpen;
    pendingOpen = null;
    sendJson(opening.owner, { type: "error", code, message, request: "open_session", sessionId: opening.sessionId });
  }

  function closeActiveSession(code, reason, { notifySim = true } = {}) {
    if (!activeSession) return;
    const closing = activeSession;
    activeSession = null;
    pendingUpload = null;
    if (closing.activeCapture) {
      const { requestId } = closing.activeCapture;
      closing.activeCapture = null;
      sendJson(closing.owner, { type: "capture_failed", sessionId: closing.sessionId, requestId, code, message: reason });
    }
    sendJson(closing.owner, { type: "session_closed", sessionId: closing.sessionId, code, reason });
    if (notifySim) sendJson(simPeer, { type: "sim_close", sessionId: closing.sessionId });
  }

  function handleControllerMessage(peer, rawText) {
    let msg;
    try { msg = JSON.parse(rawText); } catch {
      sendJson(peer, { type: "error", code: "INVALID_MESSAGE", message: "Message must be valid JSON." });
      return;
    }
    if (!msg || typeof msg !== "object" || typeof msg.type !== "string") {
      sendJson(peer, { type: "error", code: "INVALID_MESSAGE", message: "Message requires a string type." });
      return;
    }

    switch (msg.type) {
      case "open_session": {
        const aircraftId = msg.aircraftId;
        if (typeof aircraftId !== "string" || !ALLOWED_AIRCRAFT.has(aircraftId)) {
          sendJson(peer, {
            type: "error", code: "INVALID_AIRCRAFT", request: "open_session",
            message: `Unsupported aircraftId "${String(aircraftId)}". Expected dji-mini2 or dji-air2s.`,
          });
          return;
        }
        if (msg.hover !== undefined) {
          const h = msg.hover;
          if (!h || typeof h !== "object"
            || !Number.isFinite(h.latDeg) || !Number.isFinite(h.lonDeg)
            || !Number.isFinite(h.altM) || !Number.isFinite(h.headingDeg)) {
            sendJson(peer, {
              type: "error", code: "INVALID_REQUEST", request: "open_session",
              message: "hover requires finite latDeg, lonDeg, altM, and headingDeg.",
            });
            return;
          }
        }
        if (!simPeer || !simPeer.open) {
          sendJson(peer, {
            type: "error", code: "SIMULATOR_UNAVAILABLE", request: "open_session",
            message: "No simulator browser page is connected to /__dev/drone-sim.",
          });
          return;
        }
        // Supersede any open or opening session so only one controller holds authority.
        closePendingOpen("SESSION_CLOSED", "Superseded by a new open_session.");
        closeActiveSession("SESSION_CLOSED", "Superseded by a new open_session.");
        const sessionId = makeId(aircraftId);
        pendingOpen = { sessionId, owner: peer, aircraftId };
        const hover = msg.hover ? {
          latDeg: msg.hover.latDeg,
          lonDeg: msg.hover.lonDeg,
          altM: msg.hover.altM,
          headingDeg: wrap360(msg.hover.headingDeg),
        } : undefined;
        sendJson(simPeer, { type: "sim_open", sessionId, aircraftId, ...(hover ? { hover } : {}) });
        return;
      }

      case "set_targets": {
        const { sessionId, yawDeg, gimbalPitchDeg, holdPosition } = msg;
        if (!activeSession || activeSession.sessionId !== sessionId) {
          sendJson(peer, {
            type: "error", code: "SESSION_CLOSED", request: "set_targets", sessionId,
            message: "Session is closed or unknown.",
          });
          return;
        }
        if (!Number.isFinite(yawDeg) || !Number.isFinite(gimbalPitchDeg) || holdPosition !== true) {
          sendJson(peer, {
            type: "error", code: "INVALID_REQUEST", request: "set_targets", sessionId,
            message: "set_targets requires finite yawDeg, gimbalPitchDeg, and holdPosition: true.",
          });
          return;
        }
        sendJson(simPeer, {
          type: "sim_set_targets",
          sessionId,
          yawDeg: wrap360(yawDeg),
          gimbalPitchDeg,
          holdPosition: true,
        });
        return;
      }

      case "capture_still": {
        const { sessionId, requestId } = msg;
        if (typeof requestId !== "string" || !VALID_ID.test(requestId)) {
          sendJson(peer, {
            type: "error", code: "INVALID_REQUEST", request: "capture_still", sessionId,
            message: "requestId must be 1–128 URL-safe characters.",
          });
          return;
        }
        if (!activeSession || activeSession.sessionId !== sessionId) {
          sendJson(peer, {
            type: "capture_failed", sessionId, requestId, code: "SESSION_CLOSED",
            message: "Session is closed or unknown.",
          });
          return;
        }
        // Idempotent replay: return stored metadata or in_progress without re-shooting.
        const stored = activeSession.storedCaptures.get(requestId);
        if (stored) {
          sendJson(peer, stored);
          return;
        }
        if (activeSession.activeCapture?.requestId === requestId) {
          sendJson(peer, { type: "capture_queued", sessionId, requestId, state: "in_progress" });
          return;
        }
        if (!activeSession.webgpu) {
          sendJson(peer, {
            type: "capture_failed", sessionId, requestId, code: "WEBGPU_UNAVAILABLE",
            message: "360° capture requires WebGPU.",
          });
          return;
        }
        if (activeSession.activeCapture) {
          sendJson(peer, {
            type: "capture_failed", sessionId, requestId, code: "CAMERA_BUSY",
            message: `Camera is busy with requestId "${activeSession.activeCapture.requestId}".`,
          });
          return;
        }
        activeSession.activeCapture = { requestId };
        sendJson(peer, { type: "capture_queued", sessionId, requestId, state: "in_progress" });
        sendJson(simPeer, { type: "sim_capture", sessionId, requestId });
        return;
      }

      case "close_session": {
        const { sessionId } = msg;
        if (pendingOpen && pendingOpen.sessionId === sessionId) {
          closePendingOpen("SESSION_CLOSED", "Closed by controller.");
          sendJson(simPeer, { type: "sim_close", sessionId });
          return;
        }
        if (!activeSession || activeSession.sessionId !== sessionId) {
          sendJson(peer, {
            type: "error", code: "SESSION_CLOSED", request: "close_session", sessionId,
            message: "Session is already closed or unknown.",
          });
          return;
        }
        closeActiveSession("SESSION_CLOSED", "Closed by controller.");
        return;
      }

      default:
        sendJson(peer, { type: "error", code: "UNKNOWN_COMMAND", message: `Unknown command "${msg.type}".` });
    }
  }

  function handleSimMessage(peer, rawText) {
    if (peer !== simPeer) return;
    let msg;
    try { msg = JSON.parse(rawText); } catch { return; }
    if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return;

    switch (msg.type) {
      case "sim_opened": {
        if (!pendingOpen || pendingOpen.sessionId !== msg.sessionId) return;
        const opening = pendingOpen;
        pendingOpen = null;
        const webgpu = Boolean(msg.webgpu);
        const supportedCommands = webgpu
          ? ["set_targets", "capture_still", "close_session"]
          : ["set_targets", "close_session"];
        activeSession = {
          sessionId: opening.sessionId,
          owner: opening.owner,
          aircraftId: msg.aircraftId ?? opening.aircraftId,
          webgpu,
          activeCapture: null,
          storedCaptures: new Map(),
        };
        sendJson(opening.owner, {
          type: "session_opened",
          sessionId: activeSession.sessionId,
          aircraftId: activeSession.aircraftId,
          nativeWidth: msg.nativeWidth,
          nativeHeight: msg.nativeHeight,
          hfovRad: msg.hfovRad,
          vfovRad: msg.vfovRad,
          gimbalMinDeg: msg.gimbalMinDeg,
          gimbalMaxDeg: msg.gimbalMaxDeg,
          supportedCommands,
          state: msg.state ?? "hover",
        });
        return;
      }

      case "sim_open_failed": {
        if (!pendingOpen || pendingOpen.sessionId !== msg.sessionId) return;
        closePendingOpen(msg.code || "OPEN_FAILED", msg.message || "Failed to open simulator session.");
        return;
      }

      case "sim_telemetry": {
        if (!activeSession || activeSession.sessionId !== msg.sessionId) return;
        sendJson(activeSession.owner, {
          type: "telemetry",
          sessionId: msg.sessionId,
          simTimeS: msg.simTimeS,
          headingDeg: wrap360(msg.headingDeg),
          yawRateDegPerSec: msg.yawRateDegPerSec,
          gimbalPitchDeg: msg.gimbalPitchDeg,
          gimbalPitchRateDegPerSec: msg.gimbalPitchRateDegPerSec,
          cameraOrientation: msg.cameraOrientation,
          settled: Boolean(msg.settled),
        });
        return;
      }

      case "sim_still_header": {
        if (!activeSession || activeSession.sessionId !== msg.sessionId) return;
        if (activeSession.activeCapture?.requestId !== msg.requestId) return;
        pendingUpload = {
          sessionId: msg.sessionId,
          requestId: msg.requestId,
          width: msg.width,
          height: msg.height,
          scale: msg.scale,
          pose: msg.pose,
          simTimeS: msg.simTimeS,
          byteLength: msg.byteLength,
        };
        return;
      }

      case "sim_capture_failed": {
        if (!activeSession || activeSession.sessionId !== msg.sessionId) return;
        if (activeSession.activeCapture?.requestId !== msg.requestId) return;
        activeSession.activeCapture = null;
        pendingUpload = null;
        sendJson(activeSession.owner, {
          type: "capture_failed",
          sessionId: msg.sessionId,
          requestId: msg.requestId,
          code: msg.code || "CAPTURE_FAILED",
          message: msg.message || "Still capture failed.",
        });
        return;
      }

      case "sim_session_ended": {
        if (pendingOpen && pendingOpen.sessionId === msg.sessionId) {
          closePendingOpen(msg.code || "SESSION_CLOSED", msg.reason || "Session ended by simulator.");
          return;
        }
        if (!activeSession || activeSession.sessionId !== msg.sessionId) return;
        closeActiveSession(
          msg.code || "SESSION_CLOSED",
          msg.reason || "Session ended by simulator.",
          { notifySim: false },
        );
        return;
      }

      default:
        return;
    }
  }

  function handleSimBinary(peer, payload) {
    if (peer !== simPeer || !pendingUpload) return;
    const upload = pendingUpload;
    pendingUpload = null;
    if (!activeSession || activeSession.sessionId !== upload.sessionId) return;
    if (activeSession.activeCapture?.requestId !== upload.requestId) return;
    activeSession.activeCapture = null;

    if (upload.scale !== 1) {
      sendJson(activeSession.owner, {
        type: "capture_failed",
        sessionId: upload.sessionId,
        requestId: upload.requestId,
        code: "NATIVE_SCALE_REQUIRED",
        message: `Refused non-native scale ${upload.scale}.`,
      });
      return;
    }

    const jpeg = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
    const sha256 = sha256Hex(jpeg);
    const key = `${upload.sessionId}/${upload.requestId}`;
    stills.set(key, {
      jpeg,
      sha256,
      width: upload.width,
      height: upload.height,
      scale: upload.scale,
      byteLength: jpeg.length,
    });
    const storedMsg = {
      type: "capture_stored",
      sessionId: upload.sessionId,
      requestId: upload.requestId,
      byteLength: jpeg.length,
      sha256,
      width: upload.width,
      height: upload.height,
      scale: upload.scale,
      pose: upload.pose,
      simTimeS: upload.simTimeS,
      stillUrl: stillPath(upload.sessionId, upload.requestId),
    };
    activeSession.storedCaptures.set(upload.requestId, storedMsg);
    sendJson(activeSession.owner, storedMsg);
  }

  return {
    attachSim(peer) {
      if (simPeer && simPeer !== peer) {
        closePendingOpen("SESSION_CLOSED", "Simulator page reconnected.");
        closeActiveSession("SESSION_CLOSED", "Simulator page reconnected.", { notifySim: false });
        simPeer.close?.(1000, "Replaced by a newer simulator page.");
      }
      simPeer = peer;
      pendingUpload = null;
      return {
        onText: text => handleSimMessage(peer, text),
        onBinary: data => handleSimBinary(peer, data),
        onClose: () => {
          if (simPeer !== peer) return;
          simPeer = null;
          pendingUpload = null;
          closePendingOpen("SESSION_CLOSED", "Simulator page disconnected.");
          closeActiveSession("SESSION_CLOSED", "Simulator page disconnected.", { notifySim: false });
        },
      };
    },

    attachController(peer) {
      return {
        onText: text => handleControllerMessage(peer, text),
        onBinary: () => {
          sendJson(peer, { type: "error", code: "INVALID_MESSAGE", message: "Controller commands must be JSON text frames." });
        },
        onClose: () => {
          if (pendingOpen?.owner === peer) {
            const { sessionId } = pendingOpen;
            pendingOpen = null;
            sendJson(simPeer, { type: "sim_close", sessionId });
          }
          if (activeSession?.owner === peer) {
            closeActiveSession("SESSION_CLOSED", "Controller disconnected.");
          }
        },
      };
    },

    getStill(sessionId, requestId) {
      return stills.get(`${sessionId}/${requestId}`) ?? null;
    },

    hasSim: () => Boolean(simPeer?.open),
    activeSessionId: () => activeSession?.sessionId ?? null,
  };
}
