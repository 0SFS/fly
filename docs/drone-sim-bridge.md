# 0SFS Drone Simulator Development Bridge

The drone simulator development bridge lets an external Virtual Aircraft Service or test harness fly the simulated DJI Mini 2 (`dji-mini2`) and DJI Air 2S (`dji-air2s`) and pull native-resolution WebGPU stills from `fly`'s dev server.

## Enablement & Isolation

The bridge is **disabled** in production builds and default `npm run dev`. Enable it explicitly with:

```sh
cd ~/gh/0sfs/fly && OSFS_DRONE_SIM_BRIDGE=1 npm run dev
```

When `OSFS_DRONE_SIM_BRIDGE=1` is set:
- The Vite dev server binds strictly to `127.0.0.1` over HTTP (`http://127.0.0.1:7470`, a secure context for WebGPU and Web Crypto).
- Non-loopback remote addresses and non-loopback `Origin` headers are rejected with `403 Forbidden`.
- `index.html` receives `window.__OSFS_DRONE_SIM_BRIDGE__ = "/__dev/drone-sim"` so `createFlightSimApp` lazily loads `src/flight/drone/droneSimBridgeClient.ts` only in dev mode.

## Endpoints

- **Control & telemetry WebSocket:** `ws://127.0.0.1:7470/__dev/drone-sim`
  - Controller clients connect without query parameters.
  - The simulator browser page connects with `?role=sim`.
- **Binary still retrieval:** `GET http://127.0.0.1:7470/__dev/drone-sim/stills/<sessionId>/<requestId>`
  - Response headers: `Content-Type: image/jpeg`, `X-Shot-Sha256`, `X-Shot-Width`, `X-Shot-Height`, `X-Shot-Scale`, `Cache-Control: no-store`.
  - JPEG bytes are never embedded in JSON messages.

## Units & Coordinate Conventions

- Headings (`yawDeg`, `headingDeg`): degrees in `[0, 360)` clockwise from North.
- Gimbal pitch (`gimbalPitchDeg`): degrees negative-down in `[-90, +gimbalMaxDeg]` (`+20°` Mini 2, `+24°` Air 2S).
- Conversion to DJI MSDK V4 `[-180, +180]` occurs exclusively at the DJI `SdkAdapter` boundary.

## Wire Operations

### `open_session`
Request:
```json
{
  "type": "open_session",
  "aircraftId": "dji-mini2",
  "hover": { "latDeg": 45.0, "lonDeg": -93.0, "altM": 300.0, "headingDeg": 0.0 }
}
```
Response (`session_opened`):
```json
{
  "type": "session_opened",
  "sessionId": "20261127T180000Z-dji-mini2-a1b2c3d4",
  "aircraftId": "dji-mini2",
  "nativeWidth": 4000,
  "nativeHeight": 3000,
  "hfovRad": 1.213,
  "vfovRad": 0.961,
  "gimbalMinDeg": -90,
  "gimbalMaxDeg": 20,
  "supportedCommands": ["set_targets", "capture_still", "close_session"],
  "state": "hover"
}
```
If `hover` is supplied, placement goes through the simulator's placement consent card; declining yields `PLACEMENT_DECLINED`. While a session is active, it holds command authority over the desktop Camera panel and `/rc/`, and the built-in 360° capture sequence is suppressed.

### `set_targets`
Request:
```json
{
  "type": "set_targets",
  "sessionId": "<sessionId>",
  "yawDeg": 359.5,
  "gimbalPitchDeg": -45.0,
  "holdPosition": true
}
```
The bridge pushes `telemetry` frames at ~20 Hz (≥ 10 Hz):
```json
{
  "type": "telemetry",
  "sessionId": "<sessionId>",
  "simTimeS": 12.5,
  "headingDeg": 359.4,
  "yawRateDegPerSec": 0.05,
  "gimbalPitchDeg": -45.0,
  "gimbalPitchRateDegPerSec": 0.0,
  "cameraOrientation": { "yawDeg": 359.4, "pitchDeg": -45.0, "rollDeg": 0.0 },
  "settled": true
}
```

### `capture_still`
Request:
```json
{ "type": "capture_still", "sessionId": "<sessionId>", "requestId": "shot_0001" }
```
- Accepts one active `requestId` at a time; a different `requestId` while busy fails with `CAMERA_BUSY`.
- Immediately replies `{ "type": "capture_queued", "sessionId": "...", "requestId": "shot_0001", "state": "in_progress" }`.
- Replaying the same `requestId` while in progress or after storage returns `capture_queued` or the exact `capture_stored` message without re-shooting.
- Captures at native scale (`scale === 1`, refusing downscaling with `NATIVE_SCALE_REQUIRED`) and replies:
```json
{
  "type": "capture_stored",
  "sessionId": "<sessionId>",
  "requestId": "shot_0001",
  "byteLength": 2481920,
  "sha256": "<lowercase-hex>",
  "width": 4000,
  "height": 3000,
  "scale": 1,
  "pose": { "...": "..." },
  "simTimeS": 12.75,
  "stillUrl": "/__dev/drone-sim/stills/<sessionId>/shot_0001"
}
```

### `close_session`
Request:
```json
{ "type": "close_session", "sessionId": "<sessionId>" }
```
Releases simulator command authority, terminates any pending capture with `SESSION_CLOSED`, emits `session_closed`, and retains stored stills for HTTP retrieval until overwritten or server exit. Sessions also auto-close on aircraft change (`AIRCRAFT_CHANGED`) or external scene/flight resets (`SESSION_CLOSED`).

## Mandatory Refusal Codes

- `WEBGPU_UNAVAILABLE`
- `NATIVE_SCALE_REQUIRED`
- `CAMERA_BUSY`
- `AIRCRAFT_CHANGED`
- `SESSION_CLOSED`
