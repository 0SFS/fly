import type { OsfsModManifest } from "@0sfs/mods/schema";
import { applyProjectToJsbsimXml, parseJsbsimAircraftXml } from "./jsbsimXmlCodec";
import type {
  ActuatorChannelLinkage,
  AircraftAuthoringProject,
  AircraftModBundle,
  AuthoringProvenance,
  AuthoredAerodynamicsData,
  BundleFileContent,
  CgEnvelope,
  GeometryPreviewData,
  IndependentVersionSet,
  MassBalanceData,
  PointMassEntry,
  ReferenceGeometryData,
  SourceAssetDigest,
  ValidationResult,
} from "./types";
import {
  convertValue,
  convertVector3,
  type LengthUnit,
} from "./units";
import { validateAircraftModBundle, validateAuthoringProject, type ValidateOptions } from "./validate";

const PROVENANCE_NOTICE_PATH = "PROVENANCE.json";

const C172_DEFAULT_CG_ENVELOPE: CgEnvelope = {
  minX: { value: 35.0, unit: "IN" },
  maxX: { value: 47.3, unit: "IN" },
  note: "C172P normal category longitudinal CG reference range (structural station x)",
};

export interface CloneTemplateOptions {
  readonly modId: string;
  readonly aircraftId: string;
  readonly familyId?: string;
  readonly jsbsimModelName: string;
  readonly label: string;
  readonly summary?: string;
  readonly owner?: string;
  readonly repository?: string;
  readonly authors?: readonly string[];
  readonly aircraftVersion?: string;
  readonly controllerContractVersion?: string;
  readonly lessonContractVersion?: string;
  readonly cgEnvelope?: CgEnvelope;
}

interface ProvenanceSidecar {
  readonly format: "0sfs-aircraft-provenance-v1";
  readonly aircraftId: string;
  readonly modId: string;
  readonly versions: IndependentVersionSet;
  readonly provenance: AuthoringProvenance;
  readonly cgEnvelope?: CgEnvelope;
  readonly capabilities: readonly string[];
}

/** Pure-JS SHA-256 so asset digests work synchronously in both browser and Node. */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256Hex(content: BundleFileContent): string {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map(n => n.toString(16).padStart(8, "0")).join("");
}

function byteLengthOf(content: BundleFileContent): number {
  return typeof content === "string" ? new TextEncoder().encode(content).byteLength : content.byteLength;
}

function deriveCapabilities(channels: readonly ActuatorChannelLinkage[]): string[] {
  const caps = new Set<string>(["attitude.bankRad", "body.rollRateRadS", "attitude.pitchRad", "body.pitchRateRadS"]);
  for (const ch of channels) {
    if (ch.controllerPort) caps.add(ch.controllerPort);
  }
  return [...caps];
}

function firstAircraftEntry(manifest: OsfsModManifest): {
  aircraftId: string;
  profile: Record<string, unknown>;
  modelName: string;
} {
  const profiles = manifest.aircraft?.fdmProfiles ?? {};
  const firstEntry = Object.entries(profiles)[0];
  if (!firstEntry) throw new Error(`Template mod "${manifest.id}" has no fdmProfiles.`);
  const [aircraftId, profile] = firstEntry;
  const modelName = String(profile["model"] ?? "");
  if (!modelName) throw new Error(`Template fdmProfile "${aircraftId}" is missing its JSBSim model name.`);
  return { aircraftId, profile, modelName };
}

/**
 * Clones an existing licensed training aircraft mod bundle (e.g. 0SFS/C172)
 * into a new independently-versioned AircraftAuthoringProject with a new aircraft ID,
 * preserving every source asset and full upstream provenance.
 */
export function cloneTemplateAircraft(
  templateBundle: AircraftModBundle,
  options: CloneTemplateOptions,
): AircraftAuthoringProject {
  const { manifest } = templateBundle;
  const { aircraftId: sourceAircraftId, profile, modelName: sourceModelName } = firstAircraftEntry(manifest);
  const xmlPath = `jsbsim-data/aircraft/${sourceModelName}/${sourceModelName}.xml`;
  const sourceXml = templateBundle.files[xmlPath];
  if (typeof sourceXml !== "string" || !sourceXml.trim()) {
    throw new Error(`Template bundle "${manifest.id}" is missing its JSBSim aircraft XML "${xmlPath}".`);
  }

  const parsed = parseJsbsimAircraftXml(sourceXml);
  const familyId = options.familyId ?? options.aircraftId;
  const owner = options.owner ?? manifest.provenance.owner;
  const repoSlug = options.modId.split("/")[1] ?? options.aircraftId;
  const repository = options.repository ?? `https://github.com/${owner}/${repoSlug}`;
  const authors = options.authors?.length ? [...options.authors] : [...manifest.provenance.authors];

  // Preserve every non-manifest asset file, keeping binary meshes and auxiliary XMLs intact.
  const sourceAssets: Record<string, BundleFileContent> = {};
  const digests: SourceAssetDigest[] = [];
  for (const [path, content] of Object.entries(templateBundle.files).sort(([a], [b]) => a.localeCompare(b))) {
    if (path === "0sfs-mod.json" || path === PROVENANCE_NOTICE_PATH) continue;
    if (path === xmlPath) {
      digests.push({
        path,
        sha256: sha256Hex(content),
        bytes: byteLengthOf(content),
        originModId: manifest.id,
      });
      continue;
    }
    const remapped = path.startsWith(`jsbsim-data/aircraft/${sourceModelName}/`)
      ? `jsbsim-data/aircraft/${options.jsbsimModelName}/${path.slice(`jsbsim-data/aircraft/${sourceModelName}/`.length)}`
      : path;
    sourceAssets[remapped] = content;
    digests.push({
      path,
      sha256: sha256Hex(content),
      bytes: byteLengthOf(content),
      originModId: path.startsWith("jsbsim-data/engine/") ? "0sfs/io320" : manifest.id,
    });
  }

  const rudderSign = profile["rudderSign"] === 1 ? 1 : -1;
  const flapRaw = profile["flapPosition"] as { property?: string; fullTravel?: number } | undefined;
  const cgEnvelope = options.cgEnvelope ?? (sourceModelName === "c172p" ? C172_DEFAULT_CG_ENVELOPE : undefined);

  return {
    schemaVersion: 1,
    modId: options.modId,
    aircraftId: options.aircraftId,
    familyId,
    jsbsimModelName: options.jsbsimModelName,
    label: options.label,
    summary: options.summary ?? `Cloned from ${manifest.name} (${manifest.id}) for isolated aircraft authoring.`,
    versions: {
      aircraftVersion: options.aircraftVersion ?? "0.1.0",
      controllerContractVersion: options.controllerContractVersion ?? "1.0.0",
      lessonContractVersion: options.lessonContractVersion ?? "1.0.0",
      sourceTemplateModId: manifest.id,
      sourceTemplateAircraftId: sourceAircraftId,
      sourceTemplateVersion: manifest.provenance.version ?? "1.0.0",
    },
    provenance: {
      owner,
      repository,
      // Retain copyleft compatibility with AGPL-3.0-only licensed training template.
      license: manifest.provenance.license,
      authors,
      derivedFrom: {
        modId: manifest.id,
        aircraftId: sourceAircraftId,
        repository: manifest.provenance.repository,
        license: manifest.provenance.license,
        authors: [...manifest.provenance.authors],
        sourceAssetDigests: digests,
      },
    },
    massBalance: {
      ...parsed.massBalance,
      cgEnvelope,
    },
    referenceGeometry: parsed.referenceGeometry,
    aerodynamics: parsed.aerodynamics,
    actuators: {
      channels: parsed.actuatorChannels,
      rudderSign,
      flapPosition: {
        property: flapRaw?.property ?? "fcs/flap-pos-deg",
        fullTravelDeg: flapRaw?.fullTravel ?? 30,
      },
      capabilities: deriveCapabilities(parsed.actuatorChannels),
    },
    manifestTemplate: structuredClone(manifest),
    sourceXml,
    sourceAssets,
    scaffoldFiles: templateBundle.scaffoldFiles ? { ...templateBundle.scaffoldFiles } : undefined,
  };
}

export function updateMassBalance(
  project: AircraftAuthoringProject,
  patch: Partial<MassBalanceData>,
): AircraftAuthoringProject {
  return {
    ...project,
    massBalance: {
      ...project.massBalance,
      ...patch,
      inertia: patch.inertia ? { ...project.massBalance.inertia, ...patch.inertia } : project.massBalance.inertia,
    },
  };
}

export function updatePointMass(
  project: AircraftAuthoringProject,
  name: string,
  patch: Partial<Omit<PointMassEntry, "name">>,
): AircraftAuthoringProject {
  return {
    ...project,
    massBalance: {
      ...project.massBalance,
      pointMasses: project.massBalance.pointMasses.map(pm =>
        pm.name === name ? { ...pm, ...patch } : pm),
    },
  };
}

export function updateReferenceGeometry(
  project: AircraftAuthoringProject,
  patch: Partial<ReferenceGeometryData>,
): AircraftAuthoringProject {
  return {
    ...project,
    referenceGeometry: {
      ...project.referenceGeometry,
      ...patch,
    },
  };
}

export function updateAeroDerivative(
  project: AircraftAuthoringProject,
  name: string,
  value: number,
): AircraftAuthoringProject {
  return {
    ...project,
    aerodynamics: {
      ...project.aerodynamics,
      derivatives: project.aerodynamics.derivatives.map(item =>
        item.name === name ? { ...item, value } : item),
    },
  };
}

export function updateAeroTableCell(
  project: AircraftAuthoringProject,
  tableName: string,
  rowIndex: number,
  colIndex: number,
  value: number,
): AircraftAuthoringProject {
  return {
    ...project,
    aerodynamics: {
      ...project.aerodynamics,
      tables: project.aerodynamics.tables.map(table => {
        if (table.name !== tableName) return table;
        return {
          ...table,
          rows: table.rows.map((row, r) => {
            if (r !== rowIndex) return row;
            const nextValues = [...row.values];
            nextValues[colIndex] = value;
            return { ...row, values: nextValues };
          }),
        };
      }),
    },
  };
}

export function updateActuatorLinkage(
  project: AircraftAuthoringProject,
  channel: string,
  name: string,
  patch: Partial<Omit<ActuatorChannelLinkage, "channel" | "name" | "kind">>,
): AircraftAuthoringProject {
  return {
    ...project,
    actuators: {
      ...project.actuators,
      channels: project.actuators.channels.map(item =>
        item.channel === channel && item.name === name ? { ...item, ...patch } : item),
    },
  };
}

export function updateVersions(
  project: AircraftAuthoringProject,
  patch: Partial<Pick<IndependentVersionSet, "aircraftVersion" | "controllerContractVersion" | "lessonContractVersion">>,
): AircraftAuthoringProject {
  return {
    ...project,
    versions: {
      ...project.versions,
      ...patch,
    },
  };
}

/**
 * Projects pure structural/geometric preview data. Explicitly separated from
 * authored aerodynamic tables and coefficients.
 */
export function buildGeometryPreview(
  project: AircraftAuthoringProject,
  displayUnit: LengthUnit = "IN",
): GeometryPreviewData {
  const { massBalance, referenceGeometry } = project;
  const emptyWeightLbs = convertValue("mass", massBalance.emptyWeight.value, massBalance.emptyWeight.unit, "LBS");
  const emptyCg = convertVector3(massBalance.cg, displayUnit);
  const aeroRp = convertVector3(referenceGeometry.aeroRp, displayUnit);
  const eyePoint = convertVector3(referenceGeometry.eyePoint, displayUnit);
  const vrp = convertVector3(referenceGeometry.vrp, displayUnit);

  let totalWeightLbs = emptyWeightLbs;
  let momentX = emptyWeightLbs * emptyCg.x;
  let momentY = emptyWeightLbs * emptyCg.y;
  let momentZ = emptyWeightLbs * emptyCg.z;

  const pointMasses = massBalance.pointMasses.map(pm => {
    const weightLbs = convertValue("mass", pm.weight.value, pm.weight.unit, "LBS");
    const loc = convertVector3(pm.location, displayUnit);
    totalWeightLbs += weightLbs;
    momentX += weightLbs * loc.x;
    momentY += weightLbs * loc.y;
    momentZ += weightLbs * loc.z;
    return { name: pm.name, weightLbs, x: loc.x, y: loc.y, z: loc.z };
  });

  const fuelTanks = massBalance.fuelTanks.map(tank => {
    const contentsLbs = convertValue("mass", tank.contents.value, tank.contents.unit, "LBS");
    const capacityLbs = convertValue("mass", tank.capacity.value, tank.capacity.unit, "LBS");
    const loc = convertVector3(tank.location, displayUnit);
    totalWeightLbs += contentsLbs;
    momentX += contentsLbs * loc.x;
    momentY += contentsLbs * loc.y;
    momentZ += contentsLbs * loc.z;
    return { index: tank.index, contentsLbs, capacityLbs, x: loc.x, y: loc.y, z: loc.z };
  });

  const loadedCg = totalWeightLbs > 0
    ? { x: momentX / totalWeightLbs, y: momentY / totalWeightLbs, z: momentZ / totalWeightLbs }
    : { x: emptyCg.x, y: emptyCg.y, z: emptyCg.z };

  const chord = convertValue("length", referenceGeometry.chord.value, referenceGeometry.chord.unit, displayUnit);
  const wingSpan = convertValue("length", referenceGeometry.wingSpan.value, referenceGeometry.wingSpan.unit, displayUnit);
  const htailArm = convertValue("length", referenceGeometry.htailArm.value, referenceGeometry.htailArm.unit, displayUnit);
  const vtailArm = convertValue("length", referenceGeometry.vtailArm.value, referenceGeometry.vtailArm.unit, displayUnit);
  const wingAreaSqFt = convertValue("area", referenceGeometry.wingArea.value, referenceGeometry.wingArea.unit, "FT2");
  const htailAreaSqFt = convertValue("area", referenceGeometry.htailArea.value, referenceGeometry.htailArea.unit, "FT2");
  const vtailAreaSqFt = convertValue("area", referenceGeometry.vtailArea.value, referenceGeometry.vtailArea.unit, "FT2");

  const staticMarginPercentMac = chord > 0 ? ((aeroRp.x - loadedCg.x) / chord) * 100 : null;

  const cgEnvelope = massBalance.cgEnvelope
    ? (() => {
      const minX = convertValue("length", massBalance.cgEnvelope.minX.value, massBalance.cgEnvelope.minX.unit, displayUnit);
      const maxX = convertValue("length", massBalance.cgEnvelope.maxX.value, massBalance.cgEnvelope.maxX.unit, displayUnit);
      return {
        minX,
        maxX,
        withinEnvelope: loadedCg.x >= minX && loadedCg.x <= maxX && emptyCg.x >= minX && emptyCg.x <= maxX,
        note: massBalance.cgEnvelope.note,
      };
    })()
    : undefined;

  const def = project.manifestTemplate.aircraft?.definitions[0] as {
    lods?: readonly { id?: string; label?: string; path?: string; triangles?: number }[];
  } | undefined;
  const visualLods = (def?.lods ?? []).map(lod => ({
    id: String(lod.id ?? ""),
    label: String(lod.label ?? ""),
    path: String(lod.path ?? ""),
    triangles: Number(lod.triangles ?? 0),
  }));

  return {
    kind: "geometry-preview",
    displayUnit,
    wingSpan,
    chord,
    wingAreaSqFt,
    htailAreaSqFt,
    htailArm,
    vtailAreaSqFt,
    vtailArm,
    emptyCg: { x: emptyCg.x, y: emptyCg.y, z: emptyCg.z },
    loadedCg,
    aeroRp: { x: aeroRp.x, y: aeroRp.y, z: aeroRp.z },
    eyePoint: { x: eyePoint.x, y: eyePoint.y, z: eyePoint.z },
    vrp: { x: vrp.x, y: vrp.y, z: vrp.z },
    emptyWeightLbs,
    loadedWeightLbs: totalWeightLbs,
    staticMarginPercentMac,
    cgEnvelope,
    pointMasses,
    fuelTanks,
    contacts: referenceGeometry.contacts.map(contact => {
      const loc = convertVector3(contact.location, displayUnit);
      return { name: contact.name, type: contact.type, x: loc.x, y: loc.y, z: loc.z };
    }),
    visualLods,
  };
}

/**
 * Returns the authored aerodynamic data view, explicitly separated from geometry preview.
 */
export function buildAeroDataView(project: AircraftAuthoringProject): AuthoredAerodynamicsData {
  return project.aerodynamics;
}

export interface ExportResult {
  readonly bundle: AircraftModBundle;
  readonly validation: ValidationResult;
}

/**
 * Validates and exports an AircraftAuthoringProject into a standard schemaVersion: 1
 * 0SFS aircraft mod bundle, preserving all unchanged fields, comments, source assets,
 * provenance, and mod-template-aircraft scaffold scripts.
 */
export function exportAircraftModBundle(
  project: AircraftAuthoringProject,
  options: ValidateOptions = {},
): ExportResult {
  const projectValidation = validateAuthoringProject(project, options);
  const templateManifest = structuredClone(project.manifestTemplate);
  const { profile: baseProfile } = firstAircraftEntry(templateManifest);
  const baseDefinition = templateManifest.aircraft?.definitions[0] as Record<string, unknown> | undefined;
  const baseFamily = templateManifest.aircraft?.family as Record<string, unknown> | undefined;

  const modelXmlRel = `aircraft/${project.jsbsimModelName}/${project.jsbsimModelName}.xml`;
  const exportedXml = applyProjectToJsbsimXml(project.sourceXml, project);

  const files: Record<string, BundleFileContent> = {};
  const jsbsimFiles: string[] = [modelXmlRel];
  files[`jsbsim-data/${modelXmlRel}`] = exportedXml;

  for (const [path, content] of Object.entries(project.sourceAssets).sort(([a], [b]) => a.localeCompare(b))) {
    files[path] = content;
    if (path.startsWith("jsbsim-data/")) {
      const rel = path.slice("jsbsim-data/".length);
      if (!jsbsimFiles.includes(rel)) jsbsimFiles.push(rel);
    }
  }

  const provenanceSidecar: ProvenanceSidecar = {
    format: "0sfs-aircraft-provenance-v1",
    aircraftId: project.aircraftId,
    modId: project.modId,
    versions: project.versions,
    provenance: project.provenance,
    cgEnvelope: project.massBalance.cgEnvelope,
    capabilities: project.actuators.capabilities,
  };
  files[PROVENANCE_NOTICE_PATH] = JSON.stringify(provenanceSidecar, null, 2) + "\n";

  const nextProfile: Record<string, unknown> = {
    ...baseProfile,
    model: project.jsbsimModelName,
    dataSource: {
      kind: "mod",
      modId: project.modId,
    },
    rudderSign: project.actuators.rudderSign,
    flapPosition: {
      property: project.actuators.flapPosition.property,
      fullTravel: project.actuators.flapPosition.fullTravelDeg,
    },
  };

  const nextDefinition: Record<string, unknown> = {
    ...(baseDefinition ?? {}),
    id: project.aircraftId,
    familyId: project.familyId,
    label: project.label,
    summary: project.summary,
  };

  const nextFamily: Record<string, unknown> = {
    ...(baseFamily ?? {}),
    id: project.familyId,
    label: project.label,
    summary: project.summary,
    defaultAircraftId: project.aircraftId,
    variants: [
      {
        id: project.aircraftId,
        aircraftId: project.aircraftId,
        label: project.label,
      },
    ],
  };

  const manifest: OsfsModManifest = {
    schemaVersion: 1,
    id: project.modId,
    kind: "aircraft",
    name: project.label,
    summary: project.summary,
    execution: "declarative",
    provenance: {
      repository: project.provenance.repository,
      owner: project.provenance.owner,
      version: project.versions.aircraftVersion,
      license: project.provenance.license,
      authors: [...project.provenance.authors],
      noticeFiles: [PROVENANCE_NOTICE_PATH],
    },
    dependencies: templateManifest.dependencies ? [...templateManifest.dependencies] : [],
    jsbsimFiles,
    aircraft: {
      ...(templateManifest.aircraft ?? {}),
      family: nextFamily,
      definitions: [nextDefinition],
      fdmProfiles: {
        [project.aircraftId]: nextProfile,
      },
    },
  };

  files["0sfs-mod.json"] = JSON.stringify(manifest, null, 2) + "\n";

  const scaffoldFiles: Record<string, string> | undefined = project.scaffoldFiles
    ? {
      ...project.scaffoldFiles,
      "package.json": JSON.stringify(
        {
          name: `@${project.provenance.owner.toLowerCase()}/${project.aircraftId}`,
          version: project.versions.aircraftVersion,
          private: true,
          license: project.provenance.license,
          description: project.summary,
          scripts: {
            validate: "node scripts/validate-mod.mjs",
          },
        },
        null,
        2,
      ) + "\n",
      "README.md": [
        `# ${project.label}`,
        "",
        `${project.summary}`,
        "",
        `- Mod ID: \`${project.modId}\``,
        `- Aircraft ID: \`${project.aircraftId}\``,
        `- Aircraft version: \`${project.versions.aircraftVersion}\` (controller contract \`${project.versions.controllerContractVersion}\`, lesson contract \`${project.versions.lessonContractVersion}\`)`,
        `- Derived from: \`${project.provenance.derivedFrom.modId}\` (${project.provenance.derivedFrom.license})`,
        "",
        "## Validate",
        "",
        "```sh",
        "node scripts/validate-mod.mjs",
        "```",
        "",
      ].join("\n"),
    }
    : undefined;

  const bundle: AircraftModBundle = {
    manifest,
    files,
    scaffoldFiles,
  };

  const bundleValidation = validateAircraftModBundle(bundle, options);
  const mergedErrors = [...projectValidation.errors];
  for (const err of bundleValidation.errors) {
    if (!mergedErrors.some(existing => existing.code === err.code && existing.path === err.path && existing.message === err.message)) {
      mergedErrors.push(err);
    }
  }
  const mergedWarnings = [...projectValidation.warnings];
  for (const warn of bundleValidation.warnings) {
    if (!mergedWarnings.some(existing => existing.code === warn.code && existing.path === warn.path)) {
      mergedWarnings.push(warn);
    }
  }

  return {
    bundle,
    validation: {
      valid: mergedErrors.length === 0,
      manifestValid: projectValidation.manifestValid && bundleValidation.manifestValid,
      errors: mergedErrors,
      warnings: mergedWarnings,
    },
  };
}

export interface ImportResult {
  readonly project: AircraftAuthoringProject | null;
  readonly validation: ValidationResult;
}

/**
 * Reopens an exported AircraftModBundle into an editable AircraftAuthoringProject,
 * preserving all authored unit-tagged inputs, untouched XML sections, source assets,
 * independent version metadata, and provenance.
 */
export function importAircraftModBundle(
  bundle: AircraftModBundle,
  options: ValidateOptions = {},
): ImportResult {
  const validation = validateAircraftModBundle(bundle, options);
  if (!validation.valid) {
    return { project: null, validation };
  }

  const { manifest } = bundle;
  const { aircraftId, profile, modelName } = firstAircraftEntry(manifest);
  const xmlPath = `jsbsim-data/aircraft/${modelName}/${modelName}.xml`;
  const sourceXml = bundle.files[xmlPath];
  if (typeof sourceXml !== "string") {
    return { project: null, validation };
  }

  const parsed = parseJsbsimAircraftXml(sourceXml);
  const family = manifest.aircraft?.family as { id?: string; label?: string; summary?: string } | undefined;
  const definition = manifest.aircraft?.definitions[0] as { label?: string; summary?: string } | undefined;

  let sidecar: ProvenanceSidecar | null = null;
  const rawSidecar = bundle.files[PROVENANCE_NOTICE_PATH];
  if (typeof rawSidecar === "string") {
    try {
      const candidate = JSON.parse(rawSidecar) as Partial<ProvenanceSidecar>;
      if (candidate.format === "0sfs-aircraft-provenance-v1") {
        sidecar = candidate as ProvenanceSidecar;
      }
    } catch {
      // Fall back to manifest provenance when sidecar is absent or non-JSON.
    }
  }

  const sourceAssets: Record<string, BundleFileContent> = {};
  for (const [path, content] of Object.entries(bundle.files)) {
    if (path === "0sfs-mod.json" || path === xmlPath || path === PROVENANCE_NOTICE_PATH) continue;
    sourceAssets[path] = content;
  }

  const rudderSign = profile["rudderSign"] === 1 ? 1 : -1;
  const flapRaw = profile["flapPosition"] as { property?: string; fullTravel?: number } | undefined;

  const project: AircraftAuthoringProject = {
    schemaVersion: 1,
    modId: manifest.id,
    aircraftId,
    familyId: String(family?.id ?? aircraftId),
    jsbsimModelName: modelName,
    label: String(definition?.label ?? manifest.name),
    summary: String(definition?.summary ?? manifest.summary),
    versions: sidecar?.versions ?? {
      aircraftVersion: manifest.provenance.version ?? "0.1.0",
      controllerContractVersion: "1.0.0",
      lessonContractVersion: "1.0.0",
      sourceTemplateModId: manifest.id,
      sourceTemplateAircraftId: aircraftId,
      sourceTemplateVersion: manifest.provenance.version ?? "0.1.0",
    },
    provenance: sidecar?.provenance ?? {
      owner: manifest.provenance.owner,
      repository: manifest.provenance.repository,
      license: manifest.provenance.license,
      authors: [...manifest.provenance.authors],
      derivedFrom: {
        modId: manifest.id,
        aircraftId,
        repository: manifest.provenance.repository,
        license: manifest.provenance.license,
        authors: [...manifest.provenance.authors],
        sourceAssetDigests: [],
      },
    },
    massBalance: {
      ...parsed.massBalance,
      cgEnvelope: sidecar?.cgEnvelope,
    },
    referenceGeometry: parsed.referenceGeometry,
    aerodynamics: parsed.aerodynamics,
    actuators: {
      channels: parsed.actuatorChannels,
      rudderSign,
      flapPosition: {
        property: flapRaw?.property ?? "fcs/flap-pos-deg",
        fullTravelDeg: flapRaw?.fullTravel ?? 30,
      },
      capabilities: sidecar?.capabilities ?? deriveCapabilities(parsed.actuatorChannels),
    },
    manifestTemplate: structuredClone(manifest),
    sourceXml,
    sourceAssets,
    scaffoldFiles: bundle.scaffoldFiles ? { ...bundle.scaffoldFiles } : undefined,
  };

  return { project, validation };
}
