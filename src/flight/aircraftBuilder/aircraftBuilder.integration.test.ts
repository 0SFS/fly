import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AIRCRAFT_CATALOG, isAircraftId } from "@0sfs/aircraft/aircraftCatalog";
import { JSBSimSdk } from "@felipegalind0/jsbsim";
import { wasmBinaryUrl, wasmModuleUrl } from "@felipegalind0/jsbsim/wasm";
import { bootstrapC172p } from "../jsbsim/bootstrapC172";
import { resolveAircraftDataFiles } from "../jsbsim/hydrateJsbsimData";
import {
  cloneTemplateAircraft,
  exportAircraftModBundle,
  importAircraftModBundle,
  sha256Hex,
  updateMassBalance,
} from "./builder";
import {
  loadWorkspaceC172TemplateBundle,
  readBundleFromDirectory,
  runTemplateManifestValidator,
  startStaticModServer,
  writeBundleToDirectory,
  type StaticModServer,
} from "./bundleIo";
import {
  ACCEPTANCE_CG_X_IN,
  ACCEPTANCE_FLIGHT_SMOKE_SCENARIO,
  applyAcceptanceCgEdit,
  DEFAULT_C172_CLONE_OPTIONS,
} from "./fixtures";
import {
  loadAircraftModIntoCleanSession,
  runFlightSmokeTestOnRuntime,
  type CleanAircraftModSession,
  type FlightSmokeResult,
} from "./loaderSession";
import { convertValue } from "./units";

const sessions: CleanAircraftModSession[] = [];
const servers: StaticModServer[] = [];
const rawSdks: JSBSimSdk[] = [];

afterEach(async () => {
  for (const session of sessions.splice(0)) session.dispose();
  for (const sdk of rawSdks.splice(0)) sdk.destroy();
  for (const server of servers.splice(0)) await server.close();
});

async function runBaselineC172Smoke(): Promise<FlightSmokeResult> {
  const sdk = await JSBSimSdk.create({
    moduleUrl: wasmModuleUrl,
    wasmUrl: wasmBinaryUrl,
    persistence: { enabled: false },
    log: { console: false, stripAnsi: true },
  });
  rawSdks.push(sdk);
  const dataRoot = path.resolve(process.cwd(), "public/jsbsim-data");
  const manifest = JSON.parse(readFileSync(path.join(dataRoot, "manifest.json"), "utf8"));
  for (const rel of resolveAircraftDataFiles(manifest, "cessna-172")) {
    sdk.writeDataFile(rel, readFileSync(path.join(dataRoot, rel), "utf8"));
  }
  await bootstrapC172p(sdk, ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.physicsHz, {
    latDeg: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.latDeg,
    lonDeg: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.lonDeg,
    altFt: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.altFt,
    headingDeg: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.headingDeg,
    airspeedKts: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.airspeedKts,
    throttleNorm: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.throttleNorm,
  });
  const fakeRuntime = {
    sdk,
    physicsHz: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.physicsHz,
    identity: {
      aircraftId: "cessna-172" as const,
      engineModel: null,
      build: {} as never,
      assets: { moduleUrl: "", wasmUrl: "" },
    },
    dispose: () => {},
  };
  return runFlightSmokeTestOnRuntime(fakeRuntime, "cessna-172", ACCEPTANCE_FLIGHT_SMOKE_SCENARIO);
}

describe("aircraft builder end-to-end acceptance (clone -> edit -> validate -> export -> clean loader -> WASM flight -> reopen)", () => {
  it("exports a validated C172 aft-CG clone, loads it via ModRegistry + downloadModJsbsimFiles, verifies FDM CG shift in WASM, repeats deterministically, and reopens losslessly", async () => {
    const templateBundle = loadWorkspaceC172TemplateBundle();
    const cloned = cloneTemplateAircraft(templateBundle, DEFAULT_C172_CLONE_OPTIONS);
    const edited = applyAcceptanceCgEdit(cloned);

    // 1. Validate and export to fly/build/aircraft-builder/c172-trainer-aft-cg
    const { bundle, validation } = exportAircraftModBundle(edited);
    expect(validation.valid).toBe(true);
    expect(validation.manifestValid).toBe(true);

    const exportDir = path.resolve(process.cwd(), "build/aircraft-builder/c172-trainer-aft-cg");
    writeBundleToDirectory(bundle, exportDir);

    // 2. Run the actual mod-template-aircraft validator script against the exported directory.
    const validatorResult = runTemplateManifestValidator(exportDir);
    expect(validatorResult.ok, validatorResult.stderr || validatorResult.stdout).toBe(true);
    expect(validatorResult.exitCode).toBe(0);
    expect(validatorResult.stdout).toContain("0sfs/c172-trainer-aft-cg is a valid aircraft mod.");

    // 3. Serve the exported public/ directory over a loopback HTTP server and load into a clean session.
    const server = await startStaticModServer(path.join(exportDir, "public"));
    servers.push(server);

    const baseline = await runBaselineC172Smoke();

    const session1 = await loadAircraftModIntoCleanSession({
      manifestUrl: server.manifestUrl,
      physicsHz: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.physicsHz,
      bootstrap: {
        latDeg: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.latDeg,
        lonDeg: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.lonDeg,
        altFt: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.altFt,
        headingDeg: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.headingDeg,
        airspeedKts: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.airspeedKts,
        throttleNorm: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.throttleNorm,
      },
    });
    sessions.push(session1);

    // Confirm the custom aircraft registered cleanly alongside built-in cessna-172 without replacing it.
    expect(isAircraftId("c172-trainer-aft-cg")).toBe(true);
    expect(AIRCRAFT_CATALOG.some(entry => (entry.id as string) === "cessna-172")).toBe(true);
    expect(AIRCRAFT_CATALOG.some(entry => (entry.id as string) === "c172-trainer-aft-cg")).toBe(true);
    expect(session1.record.dependencies.map(d => d.manifest.id)).toEqual(["0sfs/io320", "0sfs/rotating-prop"]);

    const run1 = runFlightSmokeTestOnRuntime(session1.runtime, session1.aircraftId, ACCEPTANCE_FLIGHT_SMOKE_SCENARIO);
    session1.dispose();
    sessions.pop();
    expect(isAircraftId("c172-trainer-aft-cg")).toBe(false);

    // 4. Verify the intended FDM CG property ACTUALLY changed in JSBSim WASM!
    // Empty weight 1500 lbs moved aft by +3.5 in (41.0 -> 44.5 in); total weight = 1500 + 180 (pilot) + 200 (fuel) = 1880 lbs.
    const expectedLoadedCgDeltaIn = (ACCEPTANCE_CG_X_IN - 41.0) * (1500 / 1880);
    const actualLoadedCgDeltaIn = run1.initial.cgXIn - baseline.initial.cgXIn;
    expect(actualLoadedCgDeltaIn).toBeCloseTo(expectedLoadedCgDeltaIn, 2);
    expect(run1.initial.emptyWeightLbs).toBeCloseTo(baseline.initial.emptyWeightLbs, 4);
    expect(run1.allFinite).toBe(true);

    // Aft CG reduces longitudinal static stability and changes pitch/alpha trajectory measurably vs baseline.
    expect(Math.abs(run1.final.pitchRad - baseline.final.pitchRad)).toBeGreaterThan(0.002);
    // Roll pulse still banks right as commanded.
    expect(run1.maxAbsRollRad).toBeGreaterThan(0.02);

    // 5. Repeatability: a second clean session on the same exported bundle yields identical results.
    const session2 = await loadAircraftModIntoCleanSession({
      manifestUrl: server.manifestUrl,
      physicsHz: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.physicsHz,
      bootstrap: {
        latDeg: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.latDeg,
        lonDeg: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.lonDeg,
        altFt: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.altFt,
        headingDeg: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.headingDeg,
        airspeedKts: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.airspeedKts,
        throttleNorm: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO.throttleNorm,
      },
    });
    sessions.push(session2);
    const run2 = runFlightSmokeTestOnRuntime(session2.runtime, session2.aircraftId, ACCEPTANCE_FLIGHT_SMOKE_SCENARIO);
    session2.dispose();
    sessions.pop();

    expect(run2.initial.cgXIn).toBe(run1.initial.cgXIn);
    expect(run2.final.pitchRad).toBe(run1.final.pitchRad);
    expect(run2.final.rollRad).toBe(run1.final.rollRad);
    expect(run2.final.altitudeFt).toBe(run1.final.altitudeFt);

    // 6. Reopen exported bundle from disk and verify authored inputs, assets, and provenance are preserved.
    const reopenedDiskBundle = readBundleFromDirectory(exportDir);
    const reopened = importAircraftModBundle(reopenedDiskBundle);
    expect(reopened.validation.valid).toBe(true);
    expect(reopened.project).not.toBeNull();
    expect(reopened.project!.massBalance.cg).toEqual({ x: ACCEPTANCE_CG_X_IN, y: 0, z: 36.5, unit: "IN" });
    expect(reopened.project!.provenance.derivedFrom.modId).toBe("0sfs/c172");
    expect(reopened.project!.versions.aircraftVersion).toBe("0.1.0");
    const origLod3Sha = sha256Hex(templateBundle.files["aircraft/cessna-172/Cessna_172_LOD3.glb"]!);
    const reopenedLod3Sha = sha256Hex(reopened.project!.sourceAssets["aircraft/cessna-172/Cessna_172_LOD3.glb"]!);
    expect(reopenedLod3Sha).toBe(origLod3Sha);

    // Persist exact measured evidence into fly's ignored build/ directory.
    const reportPath = path.resolve(process.cwd(), "build/aircraft-builder/acceptance-report.json");
    writeFileSync(
      reportPath,
      JSON.stringify(
        {
          exportDir,
          modId: bundle.manifest.id,
          aircraftId: edited.aircraftId,
          jsbsimModelName: edited.jsbsimModelName,
          versions: edited.versions,
          manifestValidator: validatorResult,
          builderValidation: {
            valid: validation.valid,
            manifestValid: validation.manifestValid,
            errorCount: validation.errors.length,
            warningCount: validation.warnings.length,
          },
          scenario: ACCEPTANCE_FLIGHT_SMOKE_SCENARIO,
          baseline: {
            aircraftId: baseline.aircraftId,
            initial: baseline.initial,
            final: baseline.final,
            maxAbsRollRad: baseline.maxAbsRollRad,
            maxAbsPitchRad: baseline.maxAbsPitchRad,
          },
          exportedRun1: {
            aircraftId: run1.aircraftId,
            initial: run1.initial,
            final: run1.final,
            maxAbsRollRad: run1.maxAbsRollRad,
            maxAbsPitchRad: run1.maxAbsPitchRad,
          },
          repeatabilityDelta: {
            cgXIn: Math.abs(run2.initial.cgXIn - run1.initial.cgXIn),
            finalPitchRad: Math.abs(run2.final.pitchRad - run1.final.pitchRad),
            finalRollRad: Math.abs(run2.final.rollRad - run1.final.rollRad),
            finalAltitudeFt: Math.abs(run2.final.altitudeFt - run1.final.altitudeFt),
          },
          cgShiftVerification: {
            authoredEmptyCgXIn: { from: 41.0, to: ACCEPTANCE_CG_X_IN },
            expectedLoadedCgDeltaIn,
            actualLoadedCgDeltaIn,
          },
          reopenVerification: {
            cgPreserved: reopened.project!.massBalance.cg,
            lod3Sha256Matched: reopenedLod3Sha === origLod3Sha,
            lod3Sha256: reopenedLod3Sha,
            exportedFileCount: Object.keys(bundle.files).length,
          },
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
  });

  it("verifies metric KG empty-weight authoring changes JSBSim inertia/empty-weight-lbs accurately", async () => {
    const templateBundle = loadWorkspaceC172TemplateBundle();
    const cloned = cloneTemplateAircraft(templateBundle, {
      ...DEFAULT_C172_CLONE_OPTIONS,
      modId: "0sfs/c172-trainer-heavy-kg",
      aircraftId: "c172-trainer-heavy-kg",
      familyId: "c172-trainer-heavy-kg",
      jsbsimModelName: "c172p_trainer_heavy_kg",
      label: "Cessna 172 Trainer (750 kg Empty)",
    });
    const heavyKg = updateMassBalance(cloned, {
      emptyWeight: { value: 750, unit: "KG" },
    });
    const { bundle, validation } = exportAircraftModBundle(heavyKg);
    expect(validation.valid).toBe(true);

    const exportDir = path.resolve(process.cwd(), "build/aircraft-builder/c172-trainer-heavy-kg");
    writeBundleToDirectory(bundle, exportDir);
    const validatorResult = runTemplateManifestValidator(exportDir);
    expect(validatorResult.ok).toBe(true);

    const server = await startStaticModServer(path.join(exportDir, "public"));
    servers.push(server);
    const session = await loadAircraftModIntoCleanSession({
      manifestUrl: server.manifestUrl,
      physicsHz: 60,
    });
    sessions.push(session);

    const snap = session.readFdmSnapshot();
    const expectedLbs = convertValue("mass", 750, "KG", "LBS");
    expect(snap.emptyWeightLbs).toBeCloseTo(expectedLbs, 1);
    expect(snap.totalWeightLbs).toBeCloseTo(expectedLbs + 180 + 200, 1);
  });
});
