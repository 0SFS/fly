/**
 * Quantitative pixel-level detectors for temporal reconstruction and frame-generation artifacts:
 * - Aircraft stability / boiling / double-wing ghosting (`aircraftMad`)
 * - Wing silhouette halo / double-edge spike (`haloEdgeRatio`)
 * - Even-vs-odd sharpness pulsing (`sharpnessRatio`)
 * - Temporal midpoint consistency (`midpointDeviation`)
 * - Localized 30 Hz strobing / blinking overlays (`strobeHotPixelsPct`)
 */

export const DEFAULT_ARTIFACT_THRESHOLDS = {
  maxAircraftMadSteady: 3.5,
  maxAircraftMadBanking: 7.5,
  maxHaloEdgeRatio: 1.32,
  minSharpnessRatio: 0.80,
  maxSharpnessRatio: 1.25,
  maxMidpointDeviation: 10.5,
  maxStrobeHotPixelsPct: 0.45,
};

function lumaAt(rgba, idx) {
  return 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
}

function regionMad(a, b, width, x0, y0, x1, y1) {
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * width + x) * 4;
      sum += (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / 3;
      count += 1;
    }
  }
  return count > 0 ? sum / count : 0;
}

function verticalEdgeEnergy(rgba, width, x0, y0, x1, y1) {
  let sum = 0;
  let count = 0;
  for (let y = Math.max(1, y0); y < y1 - 1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const top = ((y - 1) * width + x) * 4;
      const bot = ((y + 1) * width + x) * 4;
      sum += Math.abs(lumaAt(rgba, bot) - lumaAt(rgba, top));
      count += 1;
    }
  }
  return count > 0 ? sum / count : 0;
}

function laplacianEnergy(rgba, width, height, margin = 4) {
  let sum = 0;
  let count = 0;
  const yStart = Math.max(1, margin);
  const yEnd = Math.min(height - 1, height - margin);
  const xStart = Math.max(1, margin);
  const xEnd = Math.min(width - 1, width - margin);
  for (let y = yStart; y < yEnd; y += 2) {
    for (let x = xStart; x < xEnd; x += 2) {
      const c = lumaAt(rgba, (y * width + x) * 4);
      const l = lumaAt(rgba, (y * width + (x - 1)) * 4);
      const r = lumaAt(rgba, (y * width + (x + 1)) * 4);
      const u = lumaAt(rgba, ((y - 1) * width + x) * 4);
      const d = lumaAt(rgba, ((y + 1) * width + x) * 4);
      sum += Math.abs(4 * c - l - r - u - d);
      count += 1;
    }
  }
  return count > 0 ? sum / count : 0;
}

/**
 * Analyzes a sequence of consecutive RGBA frames (`Uint8Array` or `Uint8ClampedArray`).
 * `actions` optionally labels each frame (`"render-direct"`, `"render-and-interpolate"`,
 * `"present-extrapolated"`, `"present-held"`, etc.) so real vs generated frames are separated.
 */
export function analyzeTemporalFrames({
  frames,
  width,
  height,
  actions = [],
  banking = false,
  frameGeneration = "off",
  thresholds = DEFAULT_ARTIFACT_THRESHOLDS,
}) {
  if (!Array.isArray(frames) || frames.length < 3) {
    throw new Error("analyzeTemporalFrames requires at least 3 consecutive frames.");
  }
  const merged = { ...DEFAULT_ARTIFACT_THRESHOLDS, ...thresholds };

  // Central aircraft region (excludes HUD edges & bottom bar).
  const acX0 = Math.floor(width * 0.28);
  const acX1 = Math.floor(width * 0.72);
  const acY0 = Math.floor(height * 0.36);
  const acY1 = Math.floor(height * 0.62);

  // Wing silhouette halo bands (strips above & below wings where double-wing outlines appear).
  const haloBands = [
    [Math.floor(width * 0.26), Math.floor(height * 0.38), Math.floor(width * 0.74), Math.floor(height * 0.45)],
    [Math.floor(width * 0.26), Math.floor(height * 0.49), Math.floor(width * 0.74), Math.floor(height * 0.56)],
  ];

  // 1. Consecutive aircraft region MAD.
  let acMadSum = 0;
  for (let i = 1; i < frames.length; i += 1) {
    acMadSum += regionMad(frames[i - 1], frames[i], width, acX0, acY0, acX1, acY1);
  }
  const aircraftMad = acMadSum / (frames.length - 1);

  // 2. Separate real vs synthesized frames (when frameGeneration !== "off").
  const isSynthesized = (idx) => {
    const a = actions[idx];
    if (a) return a === "present-extrapolated" || a === "render-and-interpolate";
    return idx % 2 === 1;
  };

  let synthSharpSum = 0, synthSharpCount = 0;
  let realSharpSum = 0, realSharpCount = 0;
  let synthHaloSum = 0, synthHaloCount = 0;
  let realHaloSum = 0, realHaloCount = 0;

  for (let i = 0; i < frames.length; i += 1) {
    const sharp = laplacianEnergy(frames[i], width, height);
    let halo = 0;
    for (const [x0, y0, x1, y1] of haloBands) {
      halo += verticalEdgeEnergy(frames[i], width, x0, y0, x1, y1);
    }
    halo /= haloBands.length;
    if (isSynthesized(i)) {
      synthSharpSum += sharp;
      synthSharpCount += 1;
      synthHaloSum += halo;
      synthHaloCount += 1;
    } else {
      realSharpSum += sharp;
      realSharpCount += 1;
      realHaloSum += halo;
      realHaloCount += 1;
    }
  }

  const realSharp = realSharpCount > 0 ? realSharpSum / realSharpCount : 1;
  const synthSharp = synthSharpCount > 0 ? synthSharpSum / synthSharpCount : realSharp;
  const sharpnessRatio = realSharp > 1e-4 ? synthSharp / realSharp : 1;

  const realHalo = realHaloCount > 0 ? realHaloSum / realHaloCount : 1;
  const synthHalo = synthHaloCount > 0 ? synthHaloSum / synthHaloCount : realHalo;
  const haloEdgeRatio = realHalo > 1e-4 ? synthHalo / realHalo : 1;

  // 3. Temporal triplet midpoint deviation + sustained 30 Hz alternating-strobe pixel detector.
  // Exclude bottom 12% (HUD bar) and bottom-left 22%x38% (attitude indicator) so HUD updates
  // don't masquerade as 3D scene strobe.
  const sceneYEnd = Math.floor(height * 0.86);
  const hudAttXEnd = Math.floor(width * 0.22);
  const hudAttYStart = Math.floor(height * 0.60);

  let devSum = 0;
  let totalTripletSamples = 0;
  for (let t = 1; t < frames.length - 1; t += 1) {
    const prev = frames[t - 1];
    const mid = frames[t];
    const next = frames[t + 1];
    for (let y = 8; y < sceneYEnd; y += 2) {
      for (let x = 8; x < width - 8; x += 2) {
        if (x < hudAttXEnd && y >= hudAttYStart) continue;
        const i = (y * width + x) * 4;
        const rMid = 0.5 * (prev[i] + next[i]);
        const gMid = 0.5 * (prev[i + 1] + next[i + 1]);
        const bMid = 0.5 * (prev[i + 2] + next[i + 2]);
        const dev = (Math.abs(mid[i] - rMid) + Math.abs(mid[i + 1] - gMid) + Math.abs(mid[i + 2] - bMid)) / 3;
        devSum += dev;
        totalTripletSamples += 1;
      }
    }
  }
  const midpointDeviation = totalTripletSamples > 0 ? devSum / totalTripletSamples : 0;

  // A true 30 Hz strobe (blinking overlay, alternating ghost frame, or double-image flicker)
  // reverses luma direction on >= 3 consecutive frame transitions (+, -, + or -, +, -) with
  // amplitude > 22, whereas a moving bright road crossing a pixel once only peaks on a single frame.
  let strobeHot = 0;
  let totalPixelSamples = 0;
  const requiredFlips = Math.min(3, Math.max(1, frames.length - 2));
  for (let y = 8; y < sceneYEnd; y += 2) {
    for (let x = 8; x < width - 8; x += 2) {
      if (x < hudAttXEnd && y >= hudAttYStart) continue;
      totalPixelSamples += 1;
      const i = (y * width + x) * 4;
      let flips = 0;
      let prevDiff = 0;
      for (let t = 1; t < frames.length; t += 1) {
        const diff = lumaAt(frames[t], i) - lumaAt(frames[t - 1], i);
        if (t > 1 && Math.abs(diff) > 22 && Math.abs(prevDiff) > 22 && diff * prevDiff < 0) {
          flips += 1;
        }
        prevDiff = diff;
      }
      if (flips >= requiredFlips) {
        strobeHot += 1;
      }
    }
  }
  const strobeHotPixelsPct = totalPixelSamples > 0 ? (strobeHot * 100) / totalPixelSamples : 0;

  // 4. Evaluate pass/fail against thresholds.
  const failures = [];
  const maxAcMad = banking ? merged.maxAircraftMadBanking : merged.maxAircraftMadSteady;
  if (aircraftMad > maxAcMad) {
    failures.push(`aircraftMad=${aircraftMad.toFixed(2)} > ${maxAcMad}`);
  }
  if (haloEdgeRatio > merged.maxHaloEdgeRatio) {
    failures.push(`haloEdgeRatio=${haloEdgeRatio.toFixed(3)} > ${merged.maxHaloEdgeRatio}`);
  }
  if (sharpnessRatio < merged.minSharpnessRatio || sharpnessRatio > merged.maxSharpnessRatio) {
    failures.push(`sharpnessRatio=${sharpnessRatio.toFixed(3)} outside [${merged.minSharpnessRatio}, ${merged.maxSharpnessRatio}]`);
  }
  if (midpointDeviation > merged.maxMidpointDeviation) {
    failures.push(`midpointDeviation=${midpointDeviation.toFixed(2)} > ${merged.maxMidpointDeviation}`);
  }
  if (strobeHotPixelsPct > merged.maxStrobeHotPixelsPct) {
    failures.push(`strobeHotPixelsPct=${strobeHotPixelsPct.toFixed(3)}% > ${merged.maxStrobeHotPixelsPct}%`);
  }
  if (frameGeneration !== "off" && actions.length >= 4) {
    const synthCount = actions.filter((_, idx) => isSynthesized(idx)).length;
    const ratio = synthCount / actions.length;
    if (ratio < 0.35 || ratio > 0.65) {
      failures.push(`synthesizedCadence=${(ratio * 100).toFixed(1)}% outside [35%, 65%]`);
    }
  }

  return {
    ok: failures.length === 0,
    failures,
    metrics: {
      aircraftMad: Number(aircraftMad.toFixed(2)),
      haloEdgeRatio: Number(haloEdgeRatio.toFixed(3)),
      sharpnessRatio: Number(sharpnessRatio.toFixed(3)),
      midpointDeviation: Number(midpointDeviation.toFixed(2)),
      strobeHotPixelsPct: Number(strobeHotPixelsPct.toFixed(3)),
    },
  };
}
