import { NullEngine, Scene, ShaderLanguage, ShaderMaterial, TransformNode } from "@babylonjs/core";
import { WebGPUShaderProcessingContext } from "@babylonjs/core/Engines/WebGPU/webgpuShaderProcessingContext";
import { WebGPUShaderProcessorWGSL } from "@babylonjs/core/Engines/WebGPU/webgpuShaderProcessorsWGSL";
import { expect, it } from "vitest";
import { createCondensationVisuals } from "./createCondensationVisuals";

it("generates a WebGPU depth output for the first point inside the condensation cloud", () => {
  const engine = new NullEngine();
  Object.defineProperty(engine, "isWebGPU", { value: true });
  const scene = new Scene(engine);
  const root = new TransformNode("aircraft", scene);
  const visuals = createCondensationVisuals(scene, root, () => {});
  try {
    const material = root.getChildMeshes()[0].material as ShaderMaterial;
    const source = material.shaderPath;
    if (typeof source === "string" || !source.vertexSource || !source.fragmentSource) throw new Error("Missing volume shaders");
    const processor = new WebGPUShaderProcessorWGSL();
    processor.initializeShaders(new WebGPUShaderProcessingContext(ShaderLanguage.WGSL));
    // Babylon derives the output struct from writes to its fragmentOutputs variable.
    const { fragmentCode } = processor.finalizeShaders(source.vertexSource, source.fragmentSource);
    expect(fragmentCode).toContain("@builtin(frag_depth)");
  } finally {
    visuals.dispose();
    engine.dispose();
  }
});
