import {
  Color3,
  Engine,
  FreeCamera,
  Matrix,
  Mesh,
  PBRMaterial,
  RawTexture,
  Scene,
  StandardMaterial,
  Texture,
  Vector3,
  VertexBuffer,
  Viewport,
  WebGPUEngine,
  type AbstractEngine,
} from "@babylonjs/core";
import { DEG_TO_RAD, ecefToGeodetic, geodeticToEcef } from "@foss-earth/engine";
import { createTerrainLightingAdapter, DISPLAY_GAMMA } from "@foss-earth/engine/babylon";
import { MAP_LOADING_PARAMETERS } from "@foss-earth/engine/settings";
import {
  GROUND_LIGHT_LEAST_SINE,
  GROUND_LIGHT_SAMPLES,
  GROUND_LIGHT_TABLE,
  groundLightAt,
  luminance,
  MERCATOR_MAX_LAT_DEG,
  NIGHT_RADIANCE_UNITS,
} from "@foss-earth/sky";
import { createSkyRuntime, type SkyRuntime } from "@foss-earth/sky/babylon";
import { SKY_PARAMETERS } from "@foss-earth/sky/settings";
import { createSettingsRegistry } from "@g-ai/tabs-ui/settings";

export type BackendKind = "webgpu" | "webgl2" | "webgl1";
export type VariantKind = "legacy" | "fixed" | "candidate" | "haze";

interface PatchSample {
  px: number;
  py: number;
  inBounds: boolean;
  srgb: [number, number, number];
  linear: [number, number, number];
  luminance: number;
}

interface PoseMeasurement {
  caseId: string;
  timeId: string;
  variant: VariantKind;
  altitudeMeters: number;
  ev100: number;
  meteredEv100: number;
  adaptedEv100: number;
  meterGroundShare: number;
  whiteLuminance: number;
  observerSunLux: number;
  observerSkyLux: number;
  observerMeteredLux: number;
  groundLux: number;
  surfaceFactorLux: number | null;
  sunElevationDeg: number;
  patches: {
    raster: PatchSample;
    unlitPbr: PatchSample;
    litPbr: PatchSample;
    distant: PatchSample;
    sky: PatchSample;
    runwayWhite: PatchSample;
    runwayDark: PatchSample;
  };
  runwayContrast: number;
  aerialStatus?: { mode: string; status: string; reason: string | null; gpuBytes: number; buildMs: number };
  shot?: string;
}

interface TimingRun {
  label: string;
  variant: VariantKind;
  frames: number;
  cpuMs: { p50: number; p95: number; p99: number; mean: number };
  gpuMs: { p50: number; p95: number; p99: number; mean: number } | null;
  gpuTimerAvailable: boolean;
  drawCalls: number;
  skyComputationsDelta: number;
}

export interface BackendReport {
  backend: BackendKind;
  renderer: string;
  resolution: [number, number];
  measurements: PoseMeasurement[];
  timings: TimingRun[];
  errors: string[];
  shots: Record<string, string>;
}

const WIDTH = 640;
const HEIGHT = 360;
const MINNEAPOLIS = { latDeg: 44.977753, lonDeg: -93.265011 };
const ALBEDO_BYTE = 188;
const ALBEDO_LINEAR = (ALBEDO_BYTE / 255) ** DISPLAY_GAMMA;
const RUNWAY_WHITE_BYTE = 232;
const RUNWAY_DARK_BYTE = 72;

const TIMES = [
  {
    id: "afternoon",
    label: "2026-04-20 22:31:52 UTC",
    settings: { "sky.time.mode": "fixed", "sky.time.date": "2026-04-20", "sky.time.utcHours": (22 * 3600 + 31 * 60 + 52) / 3600 },
  },
  {
    id: "low-sun",
    label: "2026-04-21 00:45:00 UTC",
    settings: { "sky.time.mode": "fixed", "sky.time.date": "2026-04-21", "sky.time.utcHours": 0.75 },
  },
  {
    id: "night",
    label: "2026-04-21 06:00:00 UTC",
    settings: { "sky.time.mode": "fixed", "sky.time.date": "2026-04-21", "sky.time.utcHours": 6.0 },
  },
] as const;

const ALTITUDES = [250, 550, 1250, 19000] as const;

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

function summarize(values: number[]): { p50: number; p95: number; p99: number; mean: number } {
  const sorted = [...values].sort((a, b) => a - b);
  const mean = values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);
  return {
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    mean,
  };
}

function decodeSrgbChannel(byte: number): number {
  return (byte / 255) ** DISPLAY_GAMMA;
}

function samplePatch(image: ImageData, px: number, py: number, radius = 2): PatchSample {
  const cx = Math.round(px);
  const cy = Math.round(py);
  const inBounds = cx >= radius && cy >= radius && cx < image.width - radius && cy < image.height - radius;
  const x0 = Math.max(0, Math.min(image.width - 1, cx - radius));
  const x1 = Math.max(0, Math.min(image.width - 1, cx + radius));
  const y0 = Math.max(0, Math.min(image.height - 1, cy - radius));
  const y1 = Math.max(0, Math.min(image.height - 1, cy + radius));
  let sr = 0, sg = 0, sb = 0, count = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = (y * image.width + x) * 4;
      sr += image.data[i]!;
      sg += image.data[i + 1]!;
      sb += image.data[i + 2]!;
      count++;
    }
  }
  const r = sr / Math.max(1, count);
  const g = sg / Math.max(1, count);
  const b = sb / Math.max(1, count);
  const lr = decodeSrgbChannel(r);
  const lg = decodeSrgbChannel(g);
  const lb = decodeSrgbChannel(b);
  return {
    px: cx,
    py: cy,
    inBounds,
    srgb: [Number(r.toFixed(2)), Number(g.toFixed(2)), Number(b.toFixed(2))],
    linear: [Number(lr.toFixed(5)), Number(lg.toFixed(5)), Number(lb.toFixed(5))],
    luminance: Number(luminance([lr, lg, lb]).toFixed(6)),
  };
}

async function openBackend(canvas: HTMLCanvasElement, backend: BackendKind): Promise<{ engine: AbstractEngine; scene: Scene; renderer: string; errors: string[] } | null> {
  let engine: AbstractEngine;
  let renderer = "";
  const errors: string[] = [];
  if (backend === "webgpu") {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return null;
    const gpu = new WebGPUEngine(canvas, { antialias: false, adaptToDeviceRatio: false, useLargeWorldRendering: true });
    await gpu.initAsync();
    engine = gpu;
    renderer = `${adapter.info.vendor} ${adapter.info.architecture} ${adapter.info.description}`.trim() || "WebGPU";
  } else {
    const gl = new Engine(canvas, false, {
      disableWebGL2Support: backend === "webgl1",
      preserveDrawingBuffer: true,
      stencil: true,
      useLargeWorldRendering: true,
    }, false);
    engine = gl;
    renderer = `WebGL ${gl.webGLVersion}: ${gl.getGlInfo().renderer}`;
    if (gl.webGLVersion !== (backend === "webgl1" ? 1 : 2)) {
      errors.push(`Requested ${backend} but got WebGL ${gl.webGLVersion}`);
    }
  }
  engine.useReverseDepthBuffer = true;
  const scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  scene.skipPointerMovePicking = true;
  return { engine, scene, renderer, errors };
}

function createUniformTexture(scene: Scene, byte: number): RawTexture {
  return RawTexture.CreateRGBATexture(new Uint8Array([byte, byte, byte, 255]), 1, 1, scene, false, false, Texture.NEAREST_SAMPLINGMODE);
}

function buildQuad(name: string, scene: Scene, corners: [Vector3, Vector3, Vector3, Vector3], normal: Vector3): Mesh {
  const mesh = new Mesh(name, scene);
  mesh.setVerticesData(VertexBuffer.PositionKind, corners.flatMap(c => [c.x, c.y, c.z]));
  mesh.setVerticesData(VertexBuffer.NormalKind, [
    normal.x, normal.y, normal.z,
    normal.x, normal.y, normal.z,
    normal.x, normal.y, normal.z,
    normal.x, normal.y, normal.z,
  ]);
  mesh.setVerticesData(VertexBuffer.UVKind, [0, 0, 1, 0, 1, 1, 0, 1]);
  mesh.setIndices([0, 1, 2, 0, 2, 3]);
  mesh.alwaysSelectAsActiveMesh = true;
  return mesh;
}

export async function runBackend(
  backend: BackendKind,
  requestedVariants: VariantKind[],
  options: { captureShots?: boolean; runTimings?: boolean } = {},
): Promise<BackendReport> {
  const report: BackendReport = {
    backend,
    renderer: "",
    resolution: [WIDTH, HEIGHT],
    measurements: [],
    timings: [],
    errors: [],
    shots: {},
  };
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  canvas.style.cssText = `width:${WIDTH}px;height:${HEIGHT}px`;
  document.body.append(canvas);

  const opened = await openBackend(canvas, backend).catch(error => {
    report.errors.push(String(error));
    return null;
  });
  if (!opened) {
    canvas.remove();
    if (report.errors.length === 0) report.errors.push(`${backend} unavailable`);
    return report;
  }
  const { engine, scene } = opened;
  report.renderer = opened.renderer;
  report.errors.push(...opened.errors);

  const copy = document.createElement("canvas");
  copy.width = WIDTH;
  copy.height = HEIGHT;
  const ctx2d = copy.getContext("2d", { willReadFrequently: true })!;

  const terrainLighting = createTerrainLightingAdapter({
    GROUND_LIGHT_TABLE,
    GROUND_LIGHT_SAMPLES,
    GROUND_LIGHT_LEAST_SINE,
    MERCATOR_MAX_LAT_DEG,
    NIGHT_RADIANCE_UNITS,
    groundLightAt,
  });

  let sky: SkyRuntime | null = null;
  try {
    const lat = MINNEAPOLIS.latDeg * DEG_TO_RAD;
    const lon = MINNEAPOLIS.lonDeg * DEG_TO_RAD;
    const ground = geodeticToEcef(lat, lon, 0);
    const world = Matrix.Translation(-ground.x, -ground.y, -ground.z);
    const up = new Vector3(Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat));
    const east = new Vector3(-Math.sin(lon), Math.cos(lon), 0);
    const north = new Vector3(-Math.sin(lat) * Math.cos(lon), -Math.sin(lat) * Math.sin(lon), Math.cos(lat));
    const local = (e: number, n: number, u: number): Vector3 => east.scale(e).add(north.scale(n)).add(up.scale(u));

    const greyTex = createUniformTexture(scene, ALBEDO_BYTE);
    const whiteTex = createUniformTexture(scene, RUNWAY_WHITE_BYTE);
    const darkTex = createUniformTexture(scene, RUNWAY_DARK_BYTE);

    const makeRasterMat = (name: string, tex: RawTexture): StandardMaterial => {
      const m = new StandardMaterial(name, scene);
      m.specularColor = Color3.Black();
      m.emissiveColor = Color3.White();
      m.disableLighting = true;
      m.backFaceCulling = false;
      m.diffuseTexture = tex;
      new terrainLighting.MaterialPlugin(m);
      return m;
    };

    const distantPatch = buildQuad("distant-ground", scene, [
      local(-60000, -5000, -1),
      local(60000, -5000, -1),
      local(60000, 80000, -1),
      local(-60000, 80000, -1),
    ], up);
    distantPatch.material = makeRasterMat("distant-raster", greyTex);

    const rasterPatch = buildQuad("patch-raster", scene, [
      local(-1400, -600, 0), local(-500, -600, 0), local(-500, 600, 0), local(-1400, 600, 0),
    ], up);
    rasterPatch.material = makeRasterMat("patch-raster-mat", greyTex);

    const unlitPatch = buildQuad("patch-unlit-pbr", scene, [
      local(-450, -600, 0), local(450, -600, 0), local(450, 600, 0), local(-450, 600, 0),
    ], up);
    const unlitMat = new PBRMaterial("patch-unlit-pbr-mat", scene);
    unlitMat.unlit = true;
    unlitMat.albedoColor = new Color3(ALBEDO_LINEAR, ALBEDO_LINEAR, ALBEDO_LINEAR);
    unlitMat.backFaceCulling = false;
    terrainLighting.followTerrainLight(unlitMat);
    unlitPatch.material = unlitMat;

    const litPatch = buildQuad("patch-lit-pbr", scene, [
      local(500, -600, 0), local(1400, -600, 0), local(1400, 600, 0), local(500, 600, 0),
    ], up);
    const litMat = new PBRMaterial("patch-lit-pbr-mat", scene);
    litMat.unlit = false;
    litMat.metallic = 0;
    litMat.roughness = 1;
    litMat.albedoColor = new Color3(ALBEDO_LINEAR, ALBEDO_LINEAR, ALBEDO_LINEAR);
    litMat.backFaceCulling = false;
    terrainLighting.followTerrainLight(litMat);
    litPatch.material = litMat;

    const runwayDark = buildQuad("runway-dark", scene, [
      local(-220, -250, 0.2), local(220, -250, 0.2), local(220, 250, 0.2), local(-220, 250, 0.2),
    ], up);
    runwayDark.material = makeRasterMat("runway-dark-mat", darkTex);

    const runwayWhite = buildQuad("runway-white", scene, [
      local(-60, -180, 0.4), local(60, -180, 0.4), local(60, 180, 0.4), local(-60, 180, 0.4),
    ], up);
    runwayWhite.material = makeRasterMat("runway-white-mat", whiteTex);

    const camera = new FreeCamera("cam", local(0, -1200, 250), scene);
    camera.upVector = up.clone();
    camera.fov = 0.85;
    camera.minZ = 1;
    camera.maxZ = 2e7;
    scene.activeCamera = camera;

    const settings = createSettingsRegistry({ storage: null });
    settings.register([...SKY_PARAMETERS, ...MAP_LOADING_PARAMETERS]);
    settings.setMany({
      "sky.model": "dome",
      "sky.dome.zenithSamples": 24,
      "sky.dome.azimuthSamples": 20,
      "sky.groundLight.mode": "uniform",
      "sky.surface.lighting": "daylight",
      "sky.nightLights.mode": "off",
      "sky.stars.mode": "off",
    });

    const hasMeterPolicy = settings.has("sky.exposure.meterPolicy");
    const hasAerialPerspective = settings.has("sky.atmosphere.aerialPerspective");

    sky = createSkyRuntime({
      scene,
      settings,
      getWorldMatrix: () => world,
      requestRender: () => {},
      onLightingChange: () => {},
      ecefToGeodetic,
      now: () => Date.now(),
      clock: () => performance.now(),
      timers: { set: (cb, ms) => window.setTimeout(cb, ms), clear: id => window.clearTimeout(id) },
      isHidden: () => false,
      terrain: {
        setLighting: value => terrainLighting.setTerrainLighting(scene, value),
        setLocalLights: value => { terrainLighting.setTerrainLocalLights(scene, value); },
      },
      nightTilePorts: {
        fetchTile: async () => { throw new Error("unexpected night tile fetch"); },
        measureResponse: r => r,
        retryDelayMs: (_f, r) => r.min,
        setNightLightMap: value => terrainLighting.setTerrainNightLightMap(scene, value),
      },
      worker: null,
    });

    const viewport = new Viewport(0, 0, WIDTH, HEIGHT);
    const rasterCenter = local(-950, 0, 0);
    const unlitCenter = local(0, 420, 0);
    const litCenter = local(950, 0, 0);
    const distantPoint = local(0, 25000, -1);
    const runwayWhitePoint = local(0, 0, 0.4);
    const runwayDarkPoint = local(140, 0, 0.2);

    const drawFrame = () => {
      engine.beginFrame();
      try {
        sky!.update();
        scene.render();
      } finally {
        engine.endFrame();
      }
    };

    const terrainMeshes = [distantPatch, rasterPatch, unlitPatch, litPatch, runwayDark, runwayWhite];
    const waitReady = async () => {
      for (let attempt = 0; attempt < 200; attempt++) {
        drawFrame();
        const expectAerial = Boolean(terrainLighting.getTerrainLighting(scene)?.aerial);
        const effectsMatched = terrainMeshes.every(m => {
          const eff = m.subMeshes[0]?.effect;
          if (!eff || !eff.isReady()) return false;
          const hasAerial = eff.defines.includes("#define TERRAIN_AERIAL_PERSPECTIVE");
          return hasAerial === expectAerial;
        });
        if (attempt > 2 && effectsMatched && scene.meshes.every(m => !m.isEnabled() || m.isReady(true))) break;
        await pause(10);
      }
    };

    const renderNow = async () => {
      await waitReady();
      drawFrame();
      ctx2d.clearRect(0, 0, WIDTH, HEIGHT);
      ctx2d.drawImage(canvas, 0, 0, WIDTH, HEIGHT);
      return ctx2d.getImageData(0, 0, WIDTH, HEIGHT);
    };

    const setPose = (altitudeMeters: number) => {
      camera.position.copyFrom(local(0, -Math.max(900, altitudeMeters * 0.45), altitudeMeters));
      camera.setTarget(local(0, altitudeMeters <= 1500 ? 600 : 1200, 0));
      camera.computeWorldMatrix(true);
      camera.getViewMatrix(true);
      scene.updateTransformMatrix(true);
    };

    const applyVariant = (variant: VariantKind, fixedEv?: number) => {
      if (variant === "fixed") {
        settings.set("sky.exposure.mode", "fixed");
        if (fixedEv !== undefined) settings.set("sky.exposure.ev100", fixedEv);
        if (hasMeterPolicy) settings.set("sky.exposure.meterPolicy", "viewpoint");
        if (hasAerialPerspective) settings.set("sky.atmosphere.aerialPerspective", "off");
      } else if (variant === "legacy") {
        settings.set("sky.exposure.mode", "metered");
        if (hasMeterPolicy) settings.set("sky.exposure.meterPolicy", "viewpoint");
        if (hasAerialPerspective) settings.set("sky.atmosphere.aerialPerspective", "off");
      } else if (variant === "candidate") {
        settings.set("sky.exposure.mode", "metered");
        if (hasMeterPolicy) settings.set("sky.exposure.meterPolicy", "terrestrial");
        if (hasAerialPerspective) settings.set("sky.atmosphere.aerialPerspective", "off");
      } else if (variant === "haze") {
        settings.set("sky.exposure.mode", "metered");
        if (hasMeterPolicy) settings.set("sky.exposure.meterPolicy", "terrestrial");
        if (hasAerialPerspective) settings.set("sky.atmosphere.aerialPerspective", "on");
      }
    };

    const projectSample = (image: ImageData, point: Vector3): PatchSample => {
      const projected = Vector3.Project(point, Matrix.Identity(), camera.getViewMatrix(true).multiply(camera.getProjectionMatrix(true)), viewport);
      return samplePatch(image, projected.x, projected.y, 2);
    };

    const measurePose = async (timeId: string, variant: VariantKind, altitudeMeters: number, fixedEv?: number, saveShot?: string): Promise<PoseMeasurement> => {
      applyVariant(variant, fixedEv);
      setPose(altitudeMeters);
      const image = await renderNow();
      const env = sky!.getEnvironment()!;
      const rasterS = projectSample(image, rasterCenter);
      const unlitS = projectSample(image, unlitCenter);
      const litS = projectSample(image, litCenter);
      const distantS = projectSample(image, distantPoint);
      const skyS = samplePatch(image, WIDTH / 2, 24, 3);
      const rwWhite = projectSample(image, runwayWhitePoint);
      const rwDark = projectSample(image, runwayDarkPoint);
      const runwayContrast = (rwWhite.luminance - rwDark.luminance) / Math.max(1e-6, rwWhite.luminance + rwDark.luminance);
      const caseId = `${timeId}-${variant}-${altitudeMeters}m`;
      if (saveShot) {
        report.shots[saveShot] = copy.toDataURL("image/png");
      }
      return {
        caseId,
        timeId,
        variant,
        altitudeMeters,
        ev100: Number(env.ev100.toFixed(5)),
        meteredEv100: Number(env.meteredEv100.toFixed(5)),
        adaptedEv100: Number(env.adaptedEv100.toFixed(5)),
        meterGroundShare: Number(env.meterGroundShare.toFixed(5)),
        whiteLuminance: Number(env.whiteLuminance.toFixed(4)),
        observerSunLux: Number(luminance(env.illumination.sunIlluminance).toFixed(2)),
        observerSkyLux: Number(luminance(env.illumination.skyIlluminance).toFixed(2)),
        observerMeteredLux: Number(env.illumination.meteredLux.toFixed(2)),
        groundLux: Number(luminance(env.illumination.groundIlluminance).toFixed(2)),
        surfaceFactorLux: env.surfaceFactor ? Number(luminance(env.surfaceFactor).toFixed(6)) : null,
        sunElevationDeg: Number(env.illumination.sunElevationDeg.toFixed(4)),
        patches: {
          raster: rasterS,
          unlitPbr: unlitS,
          litPbr: litS,
          distant: distantS,
          sky: skyS,
          runwayWhite: rwWhite,
          runwayDark: rwDark,
        },
        runwayContrast: Number(runwayContrast.toFixed(5)),
        aerialStatus: env.aerialPerspective,
        ...(saveShot ? { shot: saveShot } : {}),
      };
    };

    for (const time of TIMES) {
      settings.setMany({ ...time.settings });
      applyVariant("legacy");
      setPose(250);
      sky.update();
      const startEv = sky.getEnvironment()!.ev100;

      for (const variant of requestedVariants) {
        if (variant === "candidate" && !hasMeterPolicy) continue;
        if (variant === "haze" && !hasAerialPerspective) continue;
        for (const alt of ALTITUDES) {
          const shouldShot = options.captureShots && (alt === 250 || alt === 1250 || alt === 19000);
          const shotName = shouldShot ? `${time.id}-${variant}-${alt}m` : undefined;
          const m = await measurePose(time.id, variant, alt, startEv, shotName);
          report.measurements.push(m);
        }
      }
    }

    if (options.runTimings && backend !== "webgl1") {
      settings.setMany({ ...TIMES[0].settings });
      setPose(1250);
      const timingPlan: Array<{ label: string; variant: VariantKind }> = [
        { label: "legacy-1", variant: "legacy" },
        { label: "legacy-2", variant: "legacy" },
      ];
      if (requestedVariants.includes("candidate") && hasMeterPolicy) {
        timingPlan.push({ label: "candidate-1", variant: "candidate" });
        timingPlan.push({ label: "legacy-3", variant: "legacy" });
        timingPlan.push({ label: "candidate-2", variant: "candidate" });
      }
      if (requestedVariants.includes("haze") && hasAerialPerspective) {
        timingPlan.push({ label: "haze-1", variant: "haze" });
        timingPlan.push({ label: "candidate-3", variant: "candidate" });
        timingPlan.push({ label: "haze-2", variant: "haze" });
      }

      for (const item of timingPlan) {
        applyVariant(item.variant);
        await waitReady();
        for (let i = 0; i < 15; i++) {
          drawFrame();
          await pause(2);
        }
        const beforeComp = sky.getEnvironment()!.cost.computations;
        const cpuSamples: number[] = [];
        const frames = 90;
        let lastDrawCalls = 0;
        for (let i = 0; i < frames; i++) {
          const t0 = performance.now();
          drawFrame();
          const t1 = performance.now();
          cpuSamples.push(t1 - t0);
          lastDrawCalls = engine.drawCalls?.current ?? 0;
          await pause(2);
        }
        const afterComp = sky.getEnvironment()!.cost.computations;
        report.timings.push({
          label: item.label,
          variant: item.variant,
          frames,
          cpuMs: summarize(cpuSamples),
          gpuMs: null,
          gpuTimerAvailable: false,
          drawCalls: lastDrawCalls,
          skyComputationsDelta: afterComp - beforeComp,
        });
      }
    }
  } catch (error) {
    report.errors.push(String(error instanceof Error ? error.stack ?? error.message : error));
  } finally {
    sky?.dispose();
    scene.dispose();
    engine.dispose();
    canvas.remove();
  }
  return report;
}

declare global {
  interface Window {
    flightLightingCheck?: {
      done: boolean;
      results: BackendReport[];
      error?: string;
    };
    flightLightingConfig?: {
      backends: BackendKind[];
      variants: VariantKind[];
      captureShots: boolean;
      runTimings: boolean;
    };
  }
}

void (async () => {
  const cfg = window.flightLightingConfig ?? {
    backends: ["webgpu", "webgl2"] as BackendKind[],
    variants: ["legacy", "fixed", "candidate", "haze"] as VariantKind[],
    captureShots: true,
    runTimings: true,
  };
  const results: BackendReport[] = [];
  try {
    for (const backend of cfg.backends) {
      results.push(await runBackend(backend, cfg.variants, {
        captureShots: cfg.captureShots,
        runTimings: cfg.runTimings,
      }));
    }
    window.flightLightingCheck = { done: true, results };
  } catch (error) {
    window.flightLightingCheck = {
      done: true,
      results,
      error: String(error instanceof Error ? error.stack ?? error.message : error),
    };
  }
})();
