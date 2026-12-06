/**
 * Opt-in Vite dev-server plugin for the 0SFS DJI 360° development interface.
 *
 * Disabled in production builds and default `npm run dev`. Enabled strictly
 * when `OSFS_DRONE_SIM_BRIDGE=1` is set in the environment, binding the dev
 * server to 127.0.0.1 and exposing:
 * - WS  /__dev/drone-sim           (controller peers, and `?role=sim` for the page)
 * - GET /__dev/drone-sim/stills/<sessionId>/<requestId>
 */
import { createDroneSimBroker } from "./drone-sim/broker.mjs";
import { acceptWebSocket } from "./drone-sim/websocket.mjs";

export const BRIDGE_PATH = "/__dev/drone-sim";
export const STILLS_PREFIX = "/__dev/drone-sim/stills/";

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function isLoopbackAddress(address) {
  return typeof address === "string" && LOOPBACK_ADDRESSES.has(address);
}

export function isAllowedOrigin(origin) {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && LOOPBACK_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Wires the broker onto a Node HTTP server and connect-style middleware stack
 * (or returns a standalone request handler for unit tests).
 *
 * @param {import("node:http").Server} httpServer
 * @param {{ broker?: ReturnType<typeof createDroneSimBroker> }} [options]
 */
export function attachDroneSimHttp(httpServer, options = {}) {
  const broker = options.broker ?? createDroneSimBroker();

  const onUpgrade = (req, socket, head) => {
    const rawUrl = req.url ?? "/";
    let parsed;
    try { parsed = new URL(rawUrl, "http://127.0.0.1"); } catch { return; }
    if (parsed.pathname !== BRIDGE_PATH) return;

    if (!isLoopbackAddress(req.socket?.remoteAddress) || !isAllowedOrigin(req.headers.origin)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }

    const ws = acceptWebSocket(req, socket, head);
    if (!ws) return;
    const role = parsed.searchParams.get("role");
    const handlers = role === "sim" ? broker.attachSim(ws) : broker.attachController(ws);
    ws.on("text", handlers.onText);
    ws.on("binary", handlers.onBinary);
    ws.on("close", handlers.onClose);
  };

  httpServer.on("upgrade", onUpgrade);

  /**
   * Connect-style middleware handling `GET /__dev/drone-sim/stills/<sessionId>/<requestId>`.
   */
  const middleware = (req, res, next) => {
    const rawUrl = req.url ?? "/";
    let parsed;
    try { parsed = new URL(rawUrl, "http://127.0.0.1"); } catch { next(); return; }
    if (!parsed.pathname.startsWith(STILLS_PREFIX)) { next(); return; }

    if (!isLoopbackAddress(req.socket?.remoteAddress)) {
      res.statusCode = 403;
      res.end("Loopback only.");
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.statusCode = 405;
      res.setHeader("allow", "GET, HEAD");
      res.end("Method not allowed.");
      return;
    }
    const rest = parsed.pathname.slice(STILLS_PREFIX.length);
    const parts = rest.split("/");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      res.statusCode = 404;
      res.end("Not found.");
      return;
    }
    let sessionId;
    let requestId;
    try {
      sessionId = decodeURIComponent(parts[0]);
      requestId = decodeURIComponent(parts[1]);
    } catch {
      res.statusCode = 400;
      res.end("Malformed still path.");
      return;
    }
    const still = broker.getStill(sessionId, requestId);
    if (!still) {
      res.statusCode = 404;
      res.end("Still not found.");
      return;
    }
    res.statusCode = 200;
    res.setHeader("content-type", "image/jpeg");
    res.setHeader("content-length", String(still.byteLength));
    res.setHeader("x-shot-sha256", still.sha256);
    res.setHeader("x-shot-width", String(still.width));
    res.setHeader("x-shot-height", String(still.height));
    res.setHeader("x-shot-scale", String(still.scale));
    res.setHeader("cache-control", "no-store");
    if (req.method === "HEAD") { res.end(); return; }
    res.end(still.jpeg);
  };

  return {
    broker,
    middleware,
    detach() {
      httpServer.off("upgrade", onUpgrade);
    },
  };
}

/**
 * Vite plugin for `fly/vite.config.ts`. Completely inactive unless
 * `OSFS_DRONE_SIM_BRIDGE=1` is set.
 *
 * @param {{ env?: Record<string, string | undefined> }} [options]
 */
export function droneSimBridge(options = {}) {
  const env = options.env ?? process.env;
  const enabled = env.OSFS_DRONE_SIM_BRIDGE === "1";

  return {
    name: "osfs-drone-sim-bridge",
    apply: "serve",
    enforce: "pre",
    config() {
      if (!enabled) return undefined;
      return { server: { host: "127.0.0.1" } };
    },
    configureServer(server) {
      if (!enabled || !server.httpServer) return;
      const attached = attachDroneSimHttp(server.httpServer);
      server.middlewares.use(attached.middleware);
      server.httpServer.once("close", () => attached.detach());
    },
    transformIndexHtml() {
      if (!enabled) return undefined;
      return [{
        tag: "script",
        injectTo: "head-prepend",
        children: `window.__OSFS_DRONE_SIM_BRIDGE__=${JSON.stringify(BRIDGE_PATH)}`,
      }];
    },
  };
}
