import { describe, expect, it } from "vitest";
import { analyzeTemporalFrames } from "./temporal-artifact-metrics.mjs";

function makeFrame(width, height, drawPixel) {
  const buf = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = drawPixel(x, y);
      const i = (y * width + x) * 4;
      buf[i] = Math.max(0, Math.min(255, Math.round(r)));
      buf[i + 1] = Math.max(0, Math.min(255, Math.round(g)));
      buf[i + 2] = Math.max(0, Math.min(255, Math.round(b)));
      buf[i + 3] = 255;
    }
  }
  return buf;
}

describe("temporal-artifact-metrics detectors", () => {
  const W = 160;
  const H = 100;

  const drawScene = (bgShiftX, { ghostWing = false, blinkOverlay = false, blurFrame = false } = {}) =>
    makeFrame(W, H, (x, y) => {
      // Smoothly moving terrain gradient below horizon + blue sky above
      let r = y < 40 ? 90 : 80 + 30 * Math.sin((x + bgShiftX) * 0.08);
      let g = y < 40 ? 120 : 105 + 25 * Math.cos((y + bgShiftX * 0.5) * 0.09);
      let b = y < 40 ? 175 : 70;
      if (blurFrame) {
        r = 100; g = 110; b = 115;
      }
      // Stationary aircraft wing across center
      if (x >= 44 && x <= 116 && y >= 45 && y <= 49) {
        r = 195; g = 198; b = 205;
      }
      // Synthetic double-wing ghost offset 4px above the real wing
      if (ghostWing && x >= 44 && x <= 116 && y >= 40 && y <= 43) {
        r = 40; g = 45; b = 55;
      }
      // Synthetic blinking 30 Hz overlay square ("W" compass marker)
      if (blinkOverlay && x >= 24 && x <= 40 && y >= 20 && y <= 36) {
        r = 255; g = 255; b = 255;
      }
      return [r, g, b];
    });

  it("passes smooth linear motion with stable aircraft and consistent sharpness", () => {
    const frames = [0, 1, 2, 3, 4, 5].map(t => drawScene(t * 2));
    const actions = ["render-direct", "present-extrapolated", "render-direct", "present-extrapolated", "render-direct", "present-extrapolated"];
    const res = analyzeTemporalFrames({ frames, width: W, height: H, actions, banking: true, frameGeneration: "extrapolate" });
    expect(res.ok).toBe(true);
    expect(res.failures).toEqual([]);
  });

  it("detects double-wing silhouette ghosting on synthesized frames", () => {
    const frames = [0, 1, 2, 3, 4, 5].map(t => drawScene(t * 2, { ghostWing: t % 2 === 1 }));
    const actions = ["render-direct", "present-extrapolated", "render-direct", "present-extrapolated", "render-direct", "present-extrapolated"];
    const res = analyzeTemporalFrames({ frames, width: W, height: H, actions, banking: true, frameGeneration: "extrapolate" });
    expect(res.ok).toBe(false);
    expect(res.failures.some(f => f.includes("haloEdgeRatio") || f.includes("strobeHotPixelsPct"))).toBe(true);
  });

  it("detects 30 Hz blinking overlay markers via strobeHotPixelsPct", () => {
    const frames = [0, 1, 2, 3, 4, 5].map(t => drawScene(t * 1.5, { blinkOverlay: t % 2 === 0 }));
    const actions = ["render-direct", "present-extrapolated", "render-direct", "present-extrapolated", "render-direct", "present-extrapolated"];
    const res = analyzeTemporalFrames({ frames, width: W, height: H, actions, banking: false, frameGeneration: "extrapolate" });
    expect(res.ok).toBe(false);
    expect(res.failures.some(f => f.includes("strobeHotPixelsPct"))).toBe(true);
  });

  it("does not flag a fast-moving thin bright road crossing a pixel once as 30 Hz strobe", () => {
    const frames = [0, 1, 2, 3, 4, 5].map(t =>
      makeFrame(W, H, (x, y) => {
        // Thin 2px bright road moving 14px/frame across dark terrain
        const roadX = 20 + t * 14;
        if (y >= 60 && Math.abs(x - roadX) <= 1) return [240, 240, 235];
        return [60, 75, 55];
      }));
    const res = analyzeTemporalFrames({ frames, width: W, height: H, banking: true, frameGeneration: "off" });
    expect(res.metrics.strobeHotPixelsPct).toBe(0);
    expect(res.ok).toBe(true);
  });

  it("detects 30 Hz alternating sharpness pulsing", () => {
    const frames = [0, 1, 2, 3, 4, 5].map(t => drawScene(t * 1.5, { blurFrame: t % 2 === 1 }));
    const actions = ["render-direct", "present-extrapolated", "render-direct", "present-extrapolated", "render-direct", "present-extrapolated"];
    const res = analyzeTemporalFrames({ frames, width: W, height: H, actions, banking: true, frameGeneration: "extrapolate" });
    expect(res.ok).toBe(false);
    expect(res.failures.some(f => f.includes("sharpnessRatio"))).toBe(true);
  });
});
