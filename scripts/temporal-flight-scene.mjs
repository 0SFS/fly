// A controlled flight using the shipped C172 geometry and the application's actual
// renderer. No streamed tiles, input events, wall-clock animation or image fixtures.
import "@babylonjs/loaders/glTF";
import "@babylonjs/core/Engines/Extensions/engine.readTexture.js";
import "@babylonjs/core/Engines/WebGPU/Extensions/engine.readTexture.js";
import {
  Color3, Color4, Constants, FreeCamera, HemisphericLight, LoadAssetContainerAsync,
  Matrix, MeshBuilder, Quaternion, RawTexture, StandardMaterial, Texture, TransformNode, Vector3,
} from "@babylonjs/core";
import { bootstrapBrowserRenderer, createBabylonRendererLifecycle } from "@foss-earth/renderer/babylon";
import { RENDERER_PARAMETERS } from "@foss-earth/renderer/settings";
import { createSettingsRegistry } from "@g-ai/tabs-ui/settings";
import { aircraftMask, checkVelocity, capturePose } from "./temporal-oracle.mjs";
import { createComparison } from "./temporal-comparison.mjs";

export const scenarios = { orbit: 120, reverse: 36, propeller: 24, bank: 36, paused: 24, steady: 24 };
const width = 352, height = 198;
const groundY = -520;

function fields(scene) {
  const size = 1024;
  const pixels = new Uint8Array(4 * size * size);
  // Field boundaries, roads, roofs and trees give the background energy at
  // several spatial frequencies. Mipmaps keep the horizon well sampled.
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const a = x + Math.round(4 * Math.sin(y / 37));
    const b = y + Math.round(3 * Math.sin(x / 55));
    const seed = Math.imul((a >> 5) + 77, 6547) ^ Math.imul((b >> 5) + 1, 1907);
    const tone = seed & 63;
    const grain = ((x * 37 ^ y * 71) & 15) - 8;
    const road = (a & 127) < 3 || (b & 63) < 2;
    const roof = (a & 31) < 7 && (b & 31) < 7 && (seed & 4);
    const l = road ? 147 : roof ? 195 : 40 + tone + grain;
    const i = 4 * (x + y * size);
    pixels[i] = l;
    pixels[i + 1] = l + (road || roof ? 0 : 20);
    pixels[i + 2] = l - (road ? 14 : 22);
    pixels[i + 3] = 255;
  }
  const texture = RawTexture.CreateRGBATexture(pixels, size, size, scene, true, false, Texture.TRILINEAR_SAMPLINGMODE);
  texture.uScale = texture.vScale = 18;
  texture.wrapU = texture.wrapV = Texture.WRAP_ADDRESSMODE;
  const field = MeshBuilder.CreateGround("fields", { width: 72000, height: 72000 }, scene);
  field.position.y = groundY;
  const mat = new StandardMaterial("fields", scene);
  mat.emissiveTexture = texture;
  mat.disableLighting = true;
  field.material = mat;
  return field;
}

async function buildFlight(scene) {
  scene.clearColor = new Color4(0.37, 0.59, 0.82, 1);
  scene.fogMode = 3;
  scene.fogStart = 1800;
  scene.fogEnd = 18000;
  scene.fogColor = new Color3(0.37, 0.59, 0.82);
  const camera = new FreeCamera("chase", new Vector3(0, 4, -14), scene);
  camera.minZ = 0.08;
  camera.maxZ = 100000;
  camera.fov = 0.93;
  camera.layerMask = 1;
  const overlay = new FreeCamera("compass", Vector3.Zero(), scene);
  overlay.setTarget(new Vector3(0, 0, -1));
  overlay.layerMask = 2;
  overlay.minZ = 0.1;
  overlay.fov = 0.93;
  scene.activeCamera = camera;
  scene.activeCameras = [camera, overlay];
  const west = new TransformNode("W", scene);
  const white = new StandardMaterial("compass", scene);
  white.emissiveColor = Color3.White();
  for (let i = 0; i < 4; i++) {
    const mark = MeshBuilder.CreateBox("compass-stroke", { width: 0.011, height: 0.066, depth: 0.01 }, scene);
    mark.parent = west;
    mark.position.x = (i - 1.5) * 0.022;
    mark.rotation.z = (i % 2 ? -1 : 1) * 0.34;
    mark.material = white;
    mark.layerMask = 2;
  }
  const ground = fields(scene);
  ground.layerMask = 1;
  new HemisphericLight("day", new Vector3(0.3, 1, -0.45), scene).groundColor.set(0.45, 0.48, 0.5);
  const aircraft = new TransformNode("aircraftRoot", scene);
  const model = await LoadAssetContainerAsync(new URL("aircraft/cessna-172/Cessna_172_LOD2.glb", document.baseURI).href, scene);
  model.addAllToScene();
  for (const node of model.rootNodes) node.parent = aircraft;
  const meshes = model.meshes.filter(m => m.getTotalVertices() > 0);
  const propeller = meshes.find(m => m.name === "Propeller");
  const disc = meshes.find(m => m.name === "Propeller_Disc");
  if (!propeller || !disc || !meshes.some(m => m.name.startsWith("Strut"))) throw Error("Missing C172 parts");
  disc.name = "propeller-disc";
  // Preserve both opaque blades and translucent disc. Low sun on the
  // silver paint makes even a one-pixel wing or strut error conspicuous.
  const paints = new Map();
  for (const mesh of meshes) {
    mesh.layerMask = 1;
    const name = mesh.material.name;
    if (!paints.has(name)) {
      const mat = new StandardMaterial(name, scene);
      const color = /Paint/.test(name) ? 0.92 : /Metal/.test(name) ? 0.55 : 0.095;
      mat.diffuseColor.set(color, color, color * 1.04);
      mat.specularColor.set(0.06, 0.06, 0.06);
      mat.backFaceCulling = false;
      if (/Disc|Glass/.test(name)) {
        mat.alpha = /Disc/.test(name) ? 0.32 : 0.56;
        mat.disableDepthWrite = true;
      }
      paints.set(name, mat);
    }
    mesh.material = paints.get(name);
  }
  if (!disc.material.needAlphaBlending()) throw Error("The disc must be transparent");
  const world = Float64Array.from(Matrix.Identity().m);
  world[12] = 4123456.625;
  world[13] = -4369347.5;
  const pose = (name, tick) => {
    const t = name === "paused" ? 0 : tick;
    let angle = 0.4, pitch = 0.22, radius = 12, bank = 0, dive = 0;
    if (name === "orbit") angle += t * Math.PI / 60;
    if (name === "reverse") angle += 0.072 * (Math.min(10, Math.max(0, t - 3)) - Math.min(14, Math.max(0, t - 16)));
    if (name === "propeller") { angle = -0.46 + t * 0.039; radius = 5.4; pitch = 0.145; }
    if (name === "bank") {
      angle = Math.PI + 0.34;
      bank = 1.15 * Math.sin(0.109 * t);
      dive = 0.46 * Math.sin(0.069 * t);
      pitch = 0.16 + dive;
    }
    const targetZ = name === "propeller" ? -1.4 : 0.45;
    const target = new Vector3(0, 1.25, targetZ);
    const horizontal = radius * Math.cos(pitch);
    camera.position.set(horizontal * Math.sin(angle), 1.25 + radius * Math.sin(pitch), targetZ - horizontal * Math.cos(angle));
    camera.upVector.set(Math.sin(bank * 0.76), Math.cos(bank * 0.76), 0);
    camera.setTarget(target);
    aircraft.rotationQuaternion = Quaternion.RotationYawPitchRoll(0, -dive, bank);
    propeller.rotationQuaternion = Quaternion.RotationAxis(Vector3.Forward(), t * 0.62 + 0.2);
    west.position.set(0.46 * Math.cos(angle), 0.344 + 0.04 * Math.sin(bank), -1);
    // Camera and aircraft stay local. The Earth moves at 75 m/s at 60 Hz.
    ground.position.z = t * 1.25;
    world[14] = 2078912.125 + ground.position.z;
    return { offset: ground.position.z, mark: west.position };
  };
  return { pose, world, camera, aircraft, meshes, ground, overlay };
}

function pixelsCanvas(w, h) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  return c.getContext("2d", { willReadFrequently: true });
}

function comparisonImage(expected, actual) {
  const ctx = pixelsCanvas(width * 3, height);
  const error = new Uint8ClampedArray(expected.length);
  for (let i = 0; i < error.length; i++) error[i] = i % 4 === 3 ? 255 : 3 * Math.abs(expected[i] - actual[i]);
  [expected, actual, error].forEach((data, i) => ctx.putImageData(new ImageData(data, width), width * i, 0));
  return ctx.canvas.toDataURL().split(",")[1];
}

export async function createFlightCheck(backend) {
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  document.body.replaceChildren(canvas);
  const { scene, renderer } = await bootstrapBrowserRenderer(canvas, { force: backend, antialias: false });
  if (renderer.mode !== backend) throw Error("Backend fallback to " + renderer.mode);
  const { engine } = renderer;
  const problems = [];
  engine._device?.addEventListener("uncapturederror", event => problems.push(event.error.message));
  const flight = await buildFlight(scene);
  const settings = createSettingsRegistry();
  settings.register(RENDERER_PARAMETERS);
  const set = (name, value) => {
    const result = settings.set("renderer." + name, value);
    if (!result.ok) throw Error(name + ": " + result.reason);
  };
  set("dynamicResolution", false);
  set("upscaledResolutionScale", 1);
  set("upscaling", "off");
  const stop = () => {};
  const lifecycle = createBabylonRendererLifecycle({
    scene, renderer, settings, presentationLayer: 0x10000000, isPreparingFrame: () => false,
    scheduler: { onActiveChange: () => stop, requestRender: stop, setPaused: stop },
    platform: { devicePixelRatio: () => 1, isHidden: () => false, onResize: () => stop, onVisibilityChange: () => stop },
  });
  lifecycle.motion.addDynamicRoot(flight.aircraft);
  lifecycle.motion.requestVelocityCapture();
  lifecycle.motion.setStaticWorldMatrixProvider(() => flight.world);
  const ctx = pixelsCanvas(width, height);
  let real = 0, prepared = 0, presented = 0, terrainDraws = 0;
  const draw = scene.render.bind(scene);
  scene.render = (...args) => { real++; return draw(...args); };
  flight.ground.onBeforeRenderObservable.add(() => { terrainDraws++; });
  function tick(name, time, capture = true) {
    let pose;
    const before = real;
    lifecycle.renderFrame(() => {
      prepared++;
      pose = flight.pose(name, time);
    }, () => { presented++; });
    if (canvas.width !== width || canvas.height !== height) throw Error("Unexpected output size");
    let rgba;
    if (capture) {
      ctx.drawImage(canvas, 0, 0);
      rgba = ctx.getImageData(0, 0, width, height).data;
    }
    return { rgba, real: real !== before, pose };
  }
  async function ready(name) {
    for (let i = 0; i < 80; i++) {
      tick(name, -12, false);
      if (i >= 4 && scene.isReady() && flight.camera._postProcesses.every(p => !p || p.isReady())) return;
      await new Promise(requestAnimationFrame);
    }
    throw Error("Shaders or meshes did not become ready");
  }

  let truth = [], current;
  async function reference(name) {
    set("frameGeneration", "off");
    set("upscaling", "off");
    set("resolutionScale", 1);
    await ready(name);
    truth = [];
    current = name;
    for (let t = 0; t < scenarios[name]; t++) {
      const { rgba, pose, real } = tick(name, t);
      if (!real || !pose || flight.camera._postProcesses.some(p => /Temporal|EASU/.test(p?.name))) throw Error("Invalid native oracle");
      const state = capturePose(flight, pose);
      truth.push({ rgba, mask: aircraftMask(state, width, height, groundY) });
    }
    return { name, frames: truth.length };
  }

  async function run({ name, mode, ratio, scale, evidence }) {
    if (current !== name) throw Error("Missing reference " + name);
    const multiplier = "renderer.frameGenerationMultiplier";
    if (ratio > 2 && !settings.has(multiplier)) throw Error("Missing multiplier setting for " + ratio + "×");
    set("frameGeneration", "off");
    set("upscaling", "temporal");
    set("resolutionScale", scale);
    if (ratio > 1 && settings.has(multiplier)) set("frameGenerationMultiplier", String(ratio));
    await ready(name);
    lifecycle.motion.resetHistory();
    // Warm the actual shaders, including the velocity override, then align the
    // measurement window by observing scene renders, never a predicted action.
    for (let i = 0; i < 6; i++) tick(name, -18 + i, false);
    set("frameGeneration", mode);
    const delay = mode === "interpolate" ? ratio - 1 : 0;
    let first = false;
    for (let i = 0; i < 16; i++) {
      const frame = tick(name, -12, false);
      if (i >= 3 && frame.real) { first = true; break; }
      await new Promise(requestAnimationFrame);
    }
    if (!first) throw Error("Could not align cadence");
    let previous, start;
    const comparison = createComparison(width, height, ratio, name);
    let image, worst = -1, worstTick;
    // A real render occurred at -12. All measured ranges are whole cycles.
    for (let t = -11; t < truth.length + delay; t++) {
      if (t === delay) start = { real, prepared, presented, terrainDraws };
      const frame = tick(name, t, t >= delay);
      const idx = t - delay;
      if (frame.real && frame.pose) {
        const data = lifecycle.motion.getFrameData();
        const current = capturePose(flight, frame.pose, data.window);
        if (previous && t >= 0 && (t < 5 || (t % 12 === 0))) {
          if (data.renderWidth !== Math.floor(width * scale) || data.renderHeight !== Math.floor(height * scale)) throw Error("Incorrect render scale");
          await checkVelocity(engine, data, current, previous, groundY, comparison);
        }
        previous = current;
      }
      if (idx < 0) continue;
      const score = comparison.add(frame.rgba, truth[idx], idx, frame.real, t % ratio === 0);
      if (evidence && score > worst) {
        worst = score;
        worstTick = idx;
        image = { expected: truth[idx].rgba, actual: frame.rgba };
      }
    }
    const counts = { real: real - start.real, prepared: prepared - start.prepared, presented: presented - start.presented,
      terrainDraws: terrainDraws - start.terrainDraws, expected: truth.length / ratio };
    if (engine._gl) {
      const error = engine._gl.getError();
      if (error) problems.push("GL error " + error);
    }
    if (engine._device) await engine._device.queue.onSubmittedWorkDone();
    return { ...comparison.summary(counts), problems: problems.splice(0), worstTick,
      png: image && comparisonImage(image.expected, image.actual) };
  }
  return { reference, run, info: { backend: renderer.mode, reverseDepth: engine.useReverseDepthBuffer,
    width, height, adapter: engine._adapter?.info?.description, device: engine._adapter?.info?.device } };
}
