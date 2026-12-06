import {
  Constants, Matrix, Mesh, MeshBuilder, RawTexture3D, ShaderLanguage, ShaderMaterial,
  Texture, Vector2, Vector3, type Scene, type TransformNode,
} from "@babylonjs/core";
import { createAerodynamicExpansionResult, evaluateAerodynamicExpansion, type CondensationAtmosphere } from "./condensationModel";

export interface CondensationVisualSettings {
  enabled: boolean;
  mode: "gameplay" | "realistic";
  visibility: number;
}

export interface CondensationVisualHandle {
  update(atmosphere: CondensationAtmosphere, mach: number, angleOfAttackRadians: number,
    simulationTimeSeconds: number, settings: CondensationVisualSettings, aircraftRadiusMeters: number): void;
  invalidate(): void;
  dispose(): void;
}

// One tiny, immutable RG volume: red is the wing sheet and green is its tip
// vortex wake. It is authored once per scene; flight updates only change two
// cloudiness scalars. RG8 at this size is 144 KiB, independent of aircraft size.
const LUT_WIDTH = 48;
const LUT_HEIGHT = 32;
const LUT_DEPTH = 48;
const MAX_RAY_STEPS = 8;
const VOLUME_EXTINCTION = 0.75;
const EPSILON = 0.00001;
let densityLookupData: Uint8Array | undefined;
const densityTextures = new WeakMap<Scene, { texture: RawTexture3D; references: number }>();

const GLSL_VERTEX = /* glsl */ `
precision highp float;
attribute vec3 position;
uniform mat4 worldViewProjection;
varying vec3 vLocal;
void main() {
  vLocal = position;
  gl_Position = worldViewProjection * vec4(position, 1.0);
}
`;

const GLSL_FRAGMENT = /* glsl */ `
precision highp float;
precision highp sampler3D;
uniform mat4 worldViewProjection;
uniform vec3 cameraLocal;
uniform vec2 cloudiness;
uniform sampler3D densityLut;
varying vec3 vLocal;
void main() {
  vec3 delta = vLocal - cameraLocal;
  if (dot(delta, delta) < 0.0000000001) discard;
  vec3 ray = normalize(delta);
  vec3 safeRay = vec3(
    ray.x < 0.0 ? -max(abs(ray.x), ${EPSILON}) : max(abs(ray.x), ${EPSILON}),
    ray.y < 0.0 ? -max(abs(ray.y), ${EPSILON}) : max(abs(ray.y), ${EPSILON}),
    ray.z < 0.0 ? -max(abs(ray.z), ${EPSILON}) : max(abs(ray.z), ${EPSILON}));
  vec3 a = (vec3(-1.0) - cameraLocal) / safeRay;
  vec3 b = (vec3(1.0) - cameraLocal) / safeRay;
  vec3 nearHit = min(a, b);
  vec3 farHit = max(a, b);
  float begin = max(0.0, max(max(nearHit.x, nearHit.y), nearHit.z));
  float end = min(min(farHit.x, farHit.y), farHit.z);
  if (end <= begin) discard;

  float span = end - begin;
  float stepLength = span / ${MAX_RAY_STEPS}.0;
  vec3 accumulated = vec3(0.0);
  float transmittance = 1.0;
  vec3 firstCloudPoint = vec3(0.0);
  bool hasCloud = false;
  for (int i = 0; i < ${MAX_RAY_STEPS}; i++) {
    float t = begin + (float(i) + 0.5) * stepLength;
    vec3 p = cameraLocal + ray * t;
    vec3 uvw = clamp(p * 0.5 + 0.5, 0.0, 1.0);
    vec2 density = texture(densityLut, uvw).rg;
    float localDensity = density.r * cloudiness.x + density.g * cloudiness.y;
    if (!hasCloud && localDensity > 0.018) {
      firstCloudPoint = p;
      hasCloud = true;
    }
    float opticalDepth = localDensity * ${VOLUME_EXTINCTION} * stepLength;
    // Third-order Beer-Lambert approximation stays accurate at this small
    // per-step optical depth and avoids one transcendental per volume sample.
    float segmentOpacity = clamp(opticalDepth * (1.0 - opticalDepth * (0.5 - opticalDepth / 6.0)), 0.0, 1.0);
    accumulated += vec3(0.86, 0.93, 1.0) * (transmittance * segmentOpacity);
    transmittance *= 1.0 - segmentOpacity;
    if (transmittance < 0.025) break;
  }
  if (!hasCloud || transmittance > 0.9999) discard;
  gl_FragColor = vec4(accumulated, 1.0 - transmittance);
  vec4 clip = worldViewProjection * vec4(firstCloudPoint, 1.0);
  if (abs(clip.w) < 0.000001) discard;
  gl_FragDepthEXT = clamp(0.5 * clip.z / clip.w + 0.5, 0.0, 1.0);
}
`;

const WGSL_VERTEX = /* wgsl */ `
attribute position : vec3<f32>;
uniform worldViewProjection : mat4x4<f32>;
varying vLocal : vec3<f32>;
@vertex
fn main(input : VertexInputs) -> FragmentInputs {
  vertexOutputs.vLocal = vertexInputs.position;
  vertexOutputs.position = uniforms.worldViewProjection * vec4<f32>(vertexInputs.position, 1.0);
}
`;

const WGSL_FRAGMENT = /* wgsl */ `
uniform worldViewProjection : mat4x4<f32>;
uniform cameraLocal : vec3<f32>;
uniform cloudiness : vec2<f32>;
var densityLutSampler : sampler;
var densityLut : texture_3d<f32>;
varying vLocal : vec3<f32>;
@fragment
fn main(input : FragmentInputs) -> FragmentOutputs {
  let delta = fragmentInputs.vLocal - uniforms.cameraLocal;
  if (dot(delta, delta) < 0.0000000001) { discard; }
  let ray = normalize(delta);
  let magnitude = max(abs(ray), vec3<f32>(${EPSILON}));
  let safeRay = select(magnitude, -magnitude, ray < vec3<f32>(0.0));
  let a = (vec3<f32>(-1.0) - uniforms.cameraLocal) / safeRay;
  let b = (vec3<f32>(1.0) - uniforms.cameraLocal) / safeRay;
  let nearHit = min(a, b);
  let farHit = max(a, b);
  let begin = max(0.0, max(max(nearHit.x, nearHit.y), nearHit.z));
  let end = min(min(farHit.x, farHit.y), farHit.z);
  if (end <= begin) { discard; }

  let span = end - begin;
  let stepLength = span / ${MAX_RAY_STEPS}.0;
  var accumulated = vec3<f32>(0.0);
  var transmittance = 1.0;
  var firstCloudPoint = vec3<f32>(0.0);
  var hasCloud = false;
  for (var i: i32 = 0; i < ${MAX_RAY_STEPS}; i = i + 1) {
    let t = begin + (f32(i) + 0.5) * stepLength;
    let p = uniforms.cameraLocal + ray * t;
    let uvw = clamp(p * 0.5 + 0.5, vec3<f32>(0.0), vec3<f32>(1.0));
    let density = textureSampleLevel(densityLut, densityLutSampler, uvw, 0.0).rg;
    let localDensity = density.r * uniforms.cloudiness.x + density.g * uniforms.cloudiness.y;
    if (!hasCloud && localDensity > 0.018) {
      firstCloudPoint = p;
      hasCloud = true;
    }
    let opticalDepth = localDensity * ${VOLUME_EXTINCTION} * stepLength;
    // Third-order Beer-Lambert approximation stays accurate at this small
    // per-step optical depth and avoids one transcendental per volume sample.
    let segmentOpacity = clamp(opticalDepth * (1.0 - opticalDepth * (0.5 - opticalDepth / 6.0)), 0.0, 1.0);
    accumulated = accumulated + vec3<f32>(0.86, 0.93, 1.0) * (transmittance * segmentOpacity);
    transmittance = transmittance * (1.0 - segmentOpacity);
    if (transmittance < 0.025) { break; }
  }
  if (!hasCloud || transmittance > 0.9999) { discard; }
  var output : FragmentOutputs;
  output.color = vec4<f32>(accumulated, 1.0 - transmittance);
  let clip = uniforms.worldViewProjection * vec4<f32>(firstCloudPoint, 1.0);
  if (abs(clip.w) < 0.000001) { discard; }
  output.fragDepth = clamp(clip.z / clip.w, 0.0, 1.0);
  return output;
}
`;

function saturate(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = saturate((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Bake a soft wing sheet plus two continuous tip-vortex wakes. This is shape
 * data only; saturation and weather never rebuild or upload the texture.
 */
function createDensityLookup(): Uint8Array {
  const data = new Uint8Array(LUT_WIDTH * LUT_HEIGHT * LUT_DEPTH * 2);
  let offset = 0;
  for (let zIndex = 0; zIndex < LUT_DEPTH; zIndex++) {
    const z = -1 + 2 * zIndex / (LUT_DEPTH - 1);
    for (let yIndex = 0; yIndex < LUT_HEIGHT; yIndex++) {
      const y = -1 + 2 * yIndex / (LUT_HEIGHT - 1);
      for (let xIndex = 0; xIndex < LUT_WIDTH; xIndex++) {
        const x = -1 + 2 * xIndex / (LUT_WIDTH - 1);
        const spanPosition = Math.abs(x);
        const spanEnvelope = smoothstep(0.13, 0.24, spanPosition)
          * (1 - smoothstep(0.84, 0.98, spanPosition));
        const wingZ = 0.49 - spanPosition * 0.15;
        const wingY = 0.08 + 0.035 * Math.sin(spanPosition * 18 + z * 6);
        const billow = 0.76 + 0.24 * (0.5 + 0.5 * Math.sin(spanPosition * 23 + z * 12)
          * Math.sin(z * 17 - y * 9));
        const wingSheet = spanEnvelope * billow * Math.exp(-(((z - wingZ) / 0.19) ** 2)
          - (((y - wingY) / 0.13) ** 2)) * 0.92;

        const wakeT = saturate((0.43 - z) / 1.36);
        const wakeEnvelope = smoothstep(0.025, 0.12, wakeT) * (1 - smoothstep(0.88, 1, wakeT));
        const wakeRadius = 0.035 + wakeT * 0.065;
        const wakeY = 0.08 - 0.43 * wakeT + 0.035 * Math.sin(wakeT * 13 + spanPosition * 4);
        const wakeX = (x < 0 ? -1 : 1) * (0.78 - 0.09 * wakeT + 0.035 * Math.sin(wakeT * 8));
        const dx = (x - wakeX) / wakeRadius;
        const dy = (y - wakeY) / (wakeRadius * 0.78);
        const vortexWake = wakeEnvelope * Math.exp(-dx * dx - dy * dy) * 0.78;

        data[offset++] = Math.round(saturate(wingSheet) * 255);
        data[offset++] = Math.round(saturate(vortexWake) * 255);
      }
    }
  }
  return data;
}

function acquireDensityTexture(scene: Scene): { texture: RawTexture3D; release(): void } {
  let shared = densityTextures.get(scene);
  if (!shared) {
    densityLookupData ??= createDensityLookup();
    const texture = new RawTexture3D(densityLookupData, LUT_WIDTH, LUT_HEIGHT, LUT_DEPTH,
      Constants.TEXTUREFORMAT_RG, scene, false, false, Texture.BILINEAR_SAMPLINGMODE,
      Constants.TEXTURETYPE_UNSIGNED_BYTE);
    texture.name = "airframe-condensation-density-lut";
    texture.gammaSpace = false;
    texture.wrapU = texture.wrapV = texture.wrapR = Texture.CLAMP_ADDRESSMODE;
    shared = { texture, references: 0 };
    densityTextures.set(scene, shared);
  }
  shared.references++;
  let released = false;
  return {
    texture: shared.texture,
    release(): void {
      if (released) return;
      released = true;
      shared!.references--;
      if (shared!.references === 0) {
        shared!.texture.dispose();
        densityTextures.delete(scene);
      }
    },
  };
}

export function createCondensationVisuals(scene: Scene, aircraftRoot: TransformNode,
  requestRender: () => void): CondensationVisualHandle {
  // An inverted box presents one far-face fragment per pixel. Its fragment
  // shader integrates the bounded density field and writes the first cloud
  // depth, so the aircraft itself still occludes vapor correctly.
  const mesh = MeshBuilder.CreateBox("airframe-condensation-volume", {
    size: 2,
    sideOrientation: Mesh.BACKSIDE,
  }, scene);
  mesh.parent = aircraftRoot;
  mesh.isPickable = false;
  mesh.receiveShadows = false;
  mesh.metadata = { aircraftVisualOnly: true, castsShadows: false, condensation: true, renderer: "density-lut-volume" };
  mesh.setEnabled(false);

  const webGpu = scene.getEngine().isWebGPU;
  const material = new ShaderMaterial("airframe-condensation-volume-material", scene, {
    vertexSource: webGpu ? WGSL_VERTEX : GLSL_VERTEX,
    fragmentSource: webGpu ? WGSL_FRAGMENT : GLSL_FRAGMENT,
  }, {
    attributes: ["position"],
    uniforms: ["worldViewProjection", "cameraLocal", "cloudiness"],
    samplers: ["densityLut"],
    needAlphaBlending: true,
    shaderLanguage: webGpu ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
  });
  material.backFaceCulling = true;
  material.disableDepthWrite = true;
  material.alphaMode = Constants.ALPHA_PREMULTIPLIED_PORTERDUFF;
  mesh.material = material;

  let densityTexture: ReturnType<typeof acquireDensityTexture> | null = null;

  const cameraLocal = Vector3.Zero();
  const cloudiness = Vector2.Zero();
  const inverseWorld = Matrix.Identity();
  material.setVector3("cameraLocal", cameraLocal);
  material.setVector2("cloudiness", cloudiness);
  material.onBindObservable.add(() => {
    const camera = scene.activeCamera;
    if (!camera || mesh.isDisposed()) return;
    mesh.computeWorldMatrix(true).invertToRef(inverseWorld);
    Vector3.TransformCoordinatesToRef(camera.globalPosition, inverseWorld, cameraLocal);
    material.getEffect()?.setVector3("cameraLocal", cameraLocal);
  });

  let enabled = false;
  let lastUpdate = Number.NEGATIVE_INFINITY;
  let lastRadius = Number.NaN;
  let disposed = false;
  const expansion = createAerodynamicExpansionResult();

  const hide = (): void => {
    if (!enabled) return;
    enabled = false;
    mesh.setEnabled(false);
    requestRender();
  };

  return {
    invalidate(): void { lastUpdate = Number.NEGATIVE_INFINITY; },
    update(atmosphere, mach, angleOfAttackRadians, simulationTimeSeconds, settings, aircraftRadiusMeters): void {
      if (disposed) return;
      if (!settings.enabled || !Number.isFinite(simulationTimeSeconds) || !Number.isFinite(mach)
        || !Number.isFinite(angleOfAttackRadians) || !Number.isFinite(aircraftRadiusMeters)
        || aircraftRadiusMeters <= 0 || !aircraftRoot.isEnabled()) {
        hide();
        return;
      }
      if (simulationTimeSeconds - lastUpdate < 0.08) return;
      lastUpdate = simulationTimeSeconds;

      if (aircraftRadiusMeters !== lastRadius) {
        lastRadius = aircraftRadiusMeters;
        mesh.scaling.set(Math.max(0.1, aircraftRadiusMeters * 0.84),
          Math.max(0.1, aircraftRadiusMeters * 0.36), Math.max(0.1, aircraftRadiusMeters * 0.74));
        mesh.position.set(0, aircraftRadiusMeters * 0.015, -aircraftRadiusMeters * 0.30);
      }

      const dynamicPressureRatio = 0.5 * 1.4 * Math.min(1.5, Math.max(0, mach)) ** 2;
      const aoa = Math.min(Math.PI / 2, Math.max(-Math.PI / 2, angleOfAttackRadians));
      const suctionCoefficient = 0.3 + 2.2 * Math.abs(Math.sin(aoa));
      const modeGain = settings.mode === "gameplay" ? 1.2 : 1;
      const visibility = Math.min(2, Math.max(0, settings.visibility));
      let wingCloudiness = 0;
      let tipCloudiness = 0;
      for (let region = 0; region < 4; region++) {
        const tip = region >= 2;
        const regionGain = tip ? 1.18 : 0.86;
        const pressureRatio = Math.max(0.34, Math.min(0.995,
          1 - dynamicPressureRatio * suctionCoefficient * regionGain * modeGain));
        const evaluation = evaluateAerodynamicExpansion(atmosphere, pressureRatio,
          settings.mode === "gameplay" ? 0.16 : 0, expansion);
        const weight = Math.min(2, evaluation.onset * visibility);
        if (tip) tipCloudiness = Math.max(tipCloudiness, weight);
        else wingCloudiness = Math.max(wingCloudiness, weight);
      }

      cloudiness.set(wingCloudiness, tipCloudiness);
      material.setVector2("cloudiness", cloudiness);
      if (wingCloudiness <= 0.001 && tipCloudiness <= 0.001) {
        hide();
      } else {
        if (!densityTexture) {
          densityTexture = acquireDensityTexture(scene);
          material.setTexture("densityLut", densityTexture.texture);
        }
        if (!enabled) {
          enabled = true;
          mesh.setEnabled(true);
          requestRender();
        }
      }
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      mesh.dispose(false, false);
      material.dispose(false, false);
      densityTexture?.release();
    },
  };
}
