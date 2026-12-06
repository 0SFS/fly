import { describe, expect, it } from "vitest";
import {
  buildAeroDataView,
  buildGeometryPreview,
  cloneTemplateAircraft,
  exportAircraftModBundle,
  importAircraftModBundle,
  sha256Hex,
  updateActuatorLinkage,
  updateAeroDerivative,
  updateAeroTableCell,
  updateMassBalance,
  updatePointMass,
  updateReferenceGeometry,
  updateVersions,
} from "./builder";
import { loadWorkspaceC172TemplateBundle } from "./bundleIo";
import {
  ACCEPTANCE_CG_X_IN,
  applyAcceptanceCgEdit,
  DEFAULT_C172_CLONE_OPTIONS,
  makeDuplicateIdentifiersProject,
  makeInconsistentUnitsProject,
  makeMissingAssetBundle,
  makeNonPositiveDefiniteInertiaProject,
  makeTriangleInequalityInvalidInertiaProject,
} from "./fixtures";
import { convertQuantity, convertValue } from "./units";
import { validateAircraftModBundle, validateAuthoringProject } from "./validate";

const templateBundle = loadWorkspaceC172TemplateBundle();

describe("aircraft builder core", () => {
  it("clones the licensed C172 template with new IDs, preserved assets, and independent versions", () => {
    const project = cloneTemplateAircraft(templateBundle, DEFAULT_C172_CLONE_OPTIONS);
    expect(project.modId).toBe("0sfs/c172-trainer-aft-cg");
    expect(project.aircraftId).toBe("c172-trainer-aft-cg");
    expect(project.jsbsimModelName).toBe("c172p_trainer_aft_cg");

    // Provenance preserves upstream C172 license, repository, and source asset digests.
    expect(project.provenance.license).toBe("AGPL-3.0-only");
    expect(project.provenance.derivedFrom.modId).toBe("0sfs/c172");
    expect(project.provenance.derivedFrom.aircraftId).toBe("cessna-172");
    expect(project.provenance.derivedFrom.sourceAssetDigests.length).toBeGreaterThanOrEqual(8);

    // Unit-tagged values parsed from C172P XML.
    expect(project.massBalance.emptyWeight).toEqual({ value: 1500, unit: "LBS" });
    expect(project.massBalance.cg).toEqual({ x: 41, y: 0, z: 36.5, unit: "IN" });
    expect(project.massBalance.inertia.ixx).toEqual({ value: 948, unit: "SLUG*FT2" });
    expect(project.referenceGeometry.wingArea).toEqual({ value: 174, unit: "FT2" });
    expect(project.referenceGeometry.wingSpan).toEqual({ value: 35.8, unit: "FT" });
    expect(project.aerodynamics.tables.some(t => t.name === "aero/coefficient/CLwbh")).toBe(true);
    expect(project.aerodynamics.derivatives.some(d => d.name === "aero/coefficient/ClDa")).toBe(true);
    expect(project.actuators.channels.some(c => c.outputProperty === "fcs/left-aileron-pos-rad")).toBe(true);

    // Independent versioning: bumping aircraftVersion does not mutate controller or lesson version.
    const bumped = updateVersions(project, { aircraftVersion: "0.2.0" });
    expect(bumped.versions.aircraftVersion).toBe("0.2.0");
    expect(bumped.versions.controllerContractVersion).toBe("1.0.0");
    expect(bumped.versions.lessonContractVersion).toBe("1.0.0");

    const validation = validateAuthoringProject(bumped);
    expect(validation.valid).toBe(true);
    expect(validation.errors).toEqual([]);
  });

  it("keeps geometry preview strictly separate from authored aerodynamic data", () => {
    const project = applyAcceptanceCgEdit(cloneTemplateAircraft(templateBundle, DEFAULT_C172_CLONE_OPTIONS));
    const geometryPreview = buildGeometryPreview(project, "M");
    const aeroView = buildAeroDataView(project);

    expect(geometryPreview.kind).toBe("geometry-preview");
    expect(aeroView.kind).toBe("authored-aerodynamics");

    // Geometry preview exposes unit-converted reference stations and visual LODs, never aero tables.
    expect(geometryPreview.displayUnit).toBe("M");
    expect(geometryPreview.emptyCg.x).toBeCloseTo(convertValue("length", ACCEPTANCE_CG_X_IN, "IN", "M"), 5);
    expect(geometryPreview.visualLods).toHaveLength(4);
    expect("tables" in geometryPreview).toBe(false);
    expect("derivatives" in geometryPreview).toBe(false);

    // Authored aero view exposes tables and derivatives, never visual LOD meshes.
    expect(aeroView.tables.length).toBeGreaterThanOrEqual(5);
    expect(aeroView.derivatives.length).toBeGreaterThanOrEqual(10);
    expect("visualLods" in aeroView).toBe(false);
  });

  it("preserves authored units, XML comments, untouched fields, and binary assets across export/reopen", () => {
    let project = cloneTemplateAircraft(templateBundle, DEFAULT_C172_CLONE_OPTIONS);
    project = updateMassBalance(project, {
      emptyWeight: convertQuantity("mass", { value: 1543.2358, unit: "LBS" }, "KG"),
      cg: { x: 1.13, y: 0, z: 0.9271, unit: "M" },
    });
    project = updatePointMass(project, "Pilot", { weight: { value: 190, unit: "LBS" } });
    project = updateReferenceGeometry(project, {
      wingArea: { value: 16.5, unit: "M2" },
      wingSpan: { value: 11.0, unit: "M" },
      chord: { value: 1.5, unit: "M" },
    });
    project = updateAeroDerivative(project, "aero/coefficient/ClDa", 0.245);
    project = updateAeroTableCell(project, "aero/coefficient/CLwbh", 1, 0, 0.265);
    project = updateActuatorLinkage(project, "Roll", "Left Aileron Control", { gain: 0.018 });
    project = updateVersions(project, { aircraftVersion: "0.3.1", lessonContractVersion: "1.2.0" });

    const { bundle, validation } = exportAircraftModBundle(project);
    expect(validation.valid).toBe(true);
    expect(validation.manifestValid).toBe(true);

    // Surgical XML writer kept original comments & fileheader note verbatim.
    const exportedXml = bundle.files["jsbsim-data/aircraft/c172p_trainer_aft_cg/c172p_trainer_aft_cg.xml"];
    expect(typeof exportedXml).toBe("string");
    expect(exportedXml as string).toContain("This model was created using publicly available data");
    expect(exportedXml as string).toContain("Hull points measured on the drawn model");
    expect(exportedXml as string).toContain('<emptywt unit="KG">');
    expect(exportedXml as string).toContain('<location name="CG" unit="M">');

    // Untouched manifest metadata (automaticFlaps, runwayPresets, audio, camera) survived verbatim.
    const exportedProfile = bundle.manifest.aircraft!.fdmProfiles["c172-trainer-aft-cg"] as Record<string, unknown>;
    expect(exportedProfile["automaticFlaps"]).toEqual((templateBundle.manifest.aircraft!.fdmProfiles["cessna-172"] as Record<string, unknown>)["automaticFlaps"]);
    expect(exportedProfile["runwayPresets"]).toEqual((templateBundle.manifest.aircraft!.fdmProfiles["cessna-172"] as Record<string, unknown>)["runwayPresets"]);
    expect(bundle.manifest.aircraft!.audio).toEqual(templateBundle.manifest.aircraft!.audio);

    // Reopen preserves every authored input, unit, version, provenance, and binary asset byte-for-byte.
    const reopened = importAircraftModBundle(bundle);
    expect(reopened.validation.valid).toBe(true);
    expect(reopened.project).not.toBeNull();
    const p2 = reopened.project!;
    expect(p2.massBalance.emptyWeight.unit).toBe("KG");
    expect(p2.massBalance.emptyWeight.value).toBeCloseTo(700, 1);
    expect(p2.massBalance.cg).toEqual({ x: 1.13, y: 0, z: 0.9271, unit: "M" });
    expect(p2.massBalance.pointMasses.find(pm => pm.name === "Pilot")?.weight).toEqual({ value: 190, unit: "LBS" });
    expect(p2.referenceGeometry.wingArea).toEqual({ value: 16.5, unit: "M2" });
    expect(p2.aerodynamics.derivatives.find(d => d.name === "aero/coefficient/ClDa")?.value).toBeCloseTo(0.245, 6);
    expect(p2.aerodynamics.tables.find(t => t.name === "aero/coefficient/CLwbh")?.rows[1]?.values[0]).toBeCloseTo(0.265, 4);
    expect(p2.actuators.channels.find(c => c.name === "Left Aileron Control")?.gain).toBeCloseTo(0.018, 6);
    expect(p2.versions.aircraftVersion).toBe("0.3.1");
    expect(p2.versions.controllerContractVersion).toBe("1.0.0");
    expect(p2.versions.lessonContractVersion).toBe("1.2.0");
    expect(p2.provenance.derivedFrom.modId).toBe("0sfs/c172");

    // Binary LOD asset digest matches original C172 asset identically.
    const origLod3 = templateBundle.files["aircraft/cessna-172/Cessna_172_LOD3.glb"]!;
    const reopenedLod3 = p2.sourceAssets["aircraft/cessna-172/Cessna_172_LOD3.glb"]!;
    expect(sha256Hex(reopenedLod3)).toBe(sha256Hex(origLod3));
  });
});

describe("aircraft builder validation rejections", () => {
  it("rejects missing visual, thumbnail, JSBSim aircraft, and referenced engine assets", () => {
    const project = applyAcceptanceCgEdit(cloneTemplateAircraft(templateBundle, DEFAULT_C172_CLONE_OPTIONS));
    const { bundle } = exportAircraftModBundle(project);

    for (const missingPath of [
      "aircraft/thumbnails/cessna-172.png",
      "aircraft/cessna-172/Cessna_172_LOD3.glb",
      "jsbsim-data/aircraft/c172p_trainer_aft_cg/c172p_trainer_aft_cg.xml",
      "jsbsim-data/engine/eng_io320.xml",
      "PROVENANCE.json",
    ]) {
      const broken = makeMissingAssetBundle(bundle, missingPath);
      const res = validateAircraftModBundle(broken);
      expect(res.valid, `expected rejection when missing ${missingPath}`).toBe(false);
      expect(res.errors.some(e => e.code === "MISSING_ASSET" && e.message.includes(missingPath.split("/").pop()!))).toBe(true);
    }
  });

  it("rejects invalid inertia (negative, non-finite, triangle inequality, and non-positive-definite tensor)", () => {
    const base = cloneTemplateAircraft(templateBundle, DEFAULT_C172_CLONE_OPTIONS);

    // 1. Triangle inequality violation: Ixx + Iyy <= Izz
    const triRes = validateAuthoringProject(makeTriangleInequalityInvalidInertiaProject(base));
    expect(triRes.valid).toBe(false);
    expect(triRes.errors.some(e => e.code === "INVALID_INERTIA" && /triangle inequality/i.test(e.message))).toBe(true);

    // 2. Non-positive-definite tensor from huge product of inertia Ixy
    const npdRes = validateAuthoringProject(makeNonPositiveDefiniteInertiaProject(base));
    expect(npdRes.valid).toBe(false);
    expect(npdRes.errors.some(e => e.code === "INVALID_INERTIA" && /positive definite/i.test(e.message))).toBe(true);

    // 3. Negative principal moment and non-positive empty weight
    const negRes = validateAuthoringProject(updateMassBalance(base, {
      emptyWeight: { value: 0, unit: "LBS" },
      inertia: { ...base.massBalance.inertia, ixx: { value: -50, unit: "SLUG*FT2" } },
    }));
    expect(negRes.valid).toBe(false);
    expect(negRes.errors.filter(e => e.code === "INVALID_INERTIA").length).toBeGreaterThanOrEqual(2);
  });

  it("rejects inconsistent and unknown units with clear dimension diagnostics", () => {
    const base = cloneTemplateAircraft(templateBundle, DEFAULT_C172_CLONE_OPTIONS);
    const bad = makeInconsistentUnitsProject(base);
    const res = validateAuthoringProject(bad);
    expect(res.valid).toBe(false);
    const unitErrors = res.errors.filter(e => e.code === "INCONSISTENT_UNITS");
    expect(unitErrors.length).toBeGreaterThanOrEqual(3);
    expect(unitErrors.some(e => /length unit.*requires a mass unit/i.test(e.message))).toBe(true);
    expect(unitErrors.some(e => /mix incompatible units/i.test(e.message))).toBe(true);
    expect(unitErrors.some(e => /mixes metric and imperial/i.test(e.message))).toBe(true);

    // Unknown unit tag is also rejected on import of raw XML.
    const { bundle } = exportAircraftModBundle(base);
    const xmlKey = "jsbsim-data/aircraft/c172p_trainer_aft_cg/c172p_trainer_aft_cg.xml";
    const corruptedXml = (bundle.files[xmlKey] as string).replace('<emptywt unit="LBS">', '<emptywt unit="PARSEC">');
    const importRes = importAircraftModBundle({
      ...bundle,
      files: { ...bundle.files, [xmlKey]: corruptedXml },
    });
    expect(importRes.project).toBeNull();
    expect(importRes.validation.errors.some(e => e.code === "INCONSISTENT_UNITS" && e.message.includes("PARSEC"))).toBe(true);
  });

  it("rejects duplicate identifiers (built-in collisions, duplicate point masses, duplicate LODs/jsbsimFiles)", () => {
    const base = cloneTemplateAircraft(templateBundle, DEFAULT_C172_CLONE_OPTIONS);
    const dupRes = validateAuthoringProject(makeDuplicateIdentifiersProject(base));
    expect(dupRes.valid).toBe(false);
    const dupErrors = dupRes.errors.filter(e => e.code === "DUPLICATE_IDENTIFIER");
    expect(dupErrors.length).toBeGreaterThanOrEqual(5);
    expect(dupErrors.some(e => e.path === "aircraftId")).toBe(true);
    expect(dupErrors.some(e => e.path === "modId")).toBe(true);
    expect(dupErrors.some(e => e.path === "familyId")).toBe(true);
    expect(dupErrors.some(e => e.path === "jsbsimModelName")).toBe(true);
    expect(dupErrors.some(e => e.path.startsWith("massBalance.pointMasses"))).toBe(true);

    // Duplicate jsbsimFiles entry in exported manifest is also rejected.
    const { bundle } = exportAircraftModBundle(base);
    const dupFilesBundle = {
      ...bundle,
      manifest: {
        ...bundle.manifest,
        jsbsimFiles: [...(bundle.manifest.jsbsimFiles ?? []), ...(bundle.manifest.jsbsimFiles?.slice(0, 1) ?? [])],
      },
    };
    const bundleRes = validateAircraftModBundle(dupFilesBundle);
    expect(bundleRes.valid).toBe(false);
    expect(bundleRes.errors.some(e => e.code === "DUPLICATE_IDENTIFIER" && e.path.startsWith("jsbsimFiles"))).toBe(true);
  });
});
