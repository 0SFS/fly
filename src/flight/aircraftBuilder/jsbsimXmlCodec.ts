import type {
  ActuatorChannelLinkage,
  ActuatorTraverseSetting,
  AeroAxisName,
  AeroDerivativeData,
  AeroTableData,
  AeroTableRow,
  AircraftAuthoringProject,
  AuthoredAerodynamicsData,
  ContactGeometryEntry,
  FuelTankEntry,
  MassBalanceData,
  PointMassEntry,
  ReferenceGeometryData,
} from "./types";
import {
  normalizeUnitTag,
  type AngleUnit,
  type AreaUnit,
  type InertiaUnit,
  type LengthUnit,
  type MassUnit,
  type Quantity,
  type Vector3Quantity,
} from "./units";

export interface ParsedJsbsimAircraftXml {
  readonly modelName: string;
  readonly massBalance: MassBalanceData;
  readonly referenceGeometry: ReferenceGeometryData;
  readonly aerodynamics: AuthoredAerodynamicsData;
  readonly actuatorChannels: readonly ActuatorChannelLinkage[];
  readonly referencedEngines: readonly string[];
  readonly referencedThrusters: readonly string[];
  readonly xmlUnitIssues: readonly { readonly path: string; readonly rawUnit: string }[];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripXmlComments(xml: string): string {
  return xml.replace(/<!--[\s\S]*?-->/g, match => " ".repeat(match.length));
}

function readAttr(attrs: string, name: string): string | undefined {
  const match = new RegExp(`\\b${escapeRegExp(name)}\\s*=\\s*"([^"]*)"`, "i").exec(attrs);
  return match ? match[1] : undefined;
}

function extractSection(xml: string, tag: string): string {
  const cleaned = stripXmlComments(xml);
  const match = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i").exec(cleaned);
  return match ? match[1]! : "";
}

function parseNumber(text: string | undefined): number {
  if (text === undefined) return Number.NaN;
  const trimmed = text.trim();
  if (!trimmed) return Number.NaN;
  return Number(trimmed);
}

function readScalarTag<U extends string>(
  section: string,
  tag: string,
  defaultUnit: U,
  path: string,
  unitIssues: { path: string; rawUnit: string }[],
): Quantity<U> {
  const match = new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)<\\/${tag}>`, "i").exec(section);
  if (!match) return { value: Number.NaN, unit: defaultUnit };
  const rawUnit = readAttr(match[1] ?? "", "unit");
  const normalized = rawUnit ? normalizeUnitTag(rawUnit) : defaultUnit;
  if (rawUnit !== undefined && !normalized) {
    unitIssues.push({ path, rawUnit });
  }
  return {
    value: parseNumber(match[2]),
    unit: normalized as U,
  };
}

function readVector3Location(
  section: string,
  locationName: string | null,
  defaultUnit: LengthUnit,
): Vector3Quantity<LengthUnit> {
  const pattern = locationName
    ? new RegExp(`<location\\b([^>]*\\bname\\s*=\\s*"${escapeRegExp(locationName)}"[^>]*)>([\\s\\S]*?)<\\/location>`, "i")
    : /<location\b([^>]*)>([\s\S]*?)<\/location>/i;
  const match = pattern.exec(section);
  if (!match) return { x: Number.NaN, y: Number.NaN, z: Number.NaN, unit: defaultUnit };
  const rawUnit = readAttr(match[1] ?? "", "unit");
  const unit = (rawUnit ? normalizeUnitTag(rawUnit) : defaultUnit) as LengthUnit;
  const body = match[2] ?? "";
  const x = parseNumber(/<x\b[^>]*>([\s\S]*?)<\/x>/i.exec(body)?.[1]);
  const y = parseNumber(/<y\b[^>]*>([\s\S]*?)<\/y>/i.exec(body)?.[1]);
  const z = parseNumber(/<z\b[^>]*>([\s\S]*?)<\/z>/i.exec(body)?.[1]);
  return { x, y, z, unit };
}

function inferPropertyUnit(property: string): string {
  const lower = property.toLowerCase();
  if (lower.includes("-rad") || lower.endsWith("rad")) return "RAD";
  if (lower.includes("-deg") || lower.endsWith("deg")) return "DEG";
  if (lower.includes("-ft") || lower.endsWith("ft")) return "FT";
  if (lower.includes("-norm") || lower.endsWith("norm")) return "norm";
  return "dimensionless";
}

function inferControllerPort(channel: string, outputProperty: string): string | undefined {
  const out = outputProperty.toLowerCase();
  if (out.includes("aileron")) return "actuator.aileron";
  if (out.includes("elevator")) return "actuator.elevator";
  if (out.includes("rudder")) return "actuator.rudder";
  if (out.includes("flap")) return "actuator.flaps";
  const ch = channel.toLowerCase();
  if (ch === "roll") return "actuator.aileron";
  if (ch === "pitch") return "actuator.elevator";
  if (ch === "yaw") return "actuator.rudder";
  if (ch === "flaps") return "actuator.flaps";
  return undefined;
}

function parseTableDataBlock(raw: string, hasColumns: boolean): { colHeaders: number[]; rows: AeroTableRow[] } {
  const lines = raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return { colHeaders: [], rows: [] };
  let startIndex = 0;
  let colHeaders: number[] = [];
  if (hasColumns) {
    colHeaders = lines[0]!.split(/\s+/).map(Number);
    startIndex = 1;
  }
  const rows: AeroTableRow[] = [];
  for (let i = startIndex; i < lines.length; i += 1) {
    const tokens = lines[i]!.split(/\s+/).map(Number);
    if (tokens.length < 2) continue;
    rows.push({
      rowKey: tokens[0]!,
      values: tokens.slice(1),
    });
  }
  return { colHeaders, rows };
}

function parseAerodynamics(aeroSection: string): AuthoredAerodynamicsData {
  const alphaMatch = /<alphalimits\b([^>]*)>([\s\S]*?)<\/alphalimits>/i.exec(aeroSection);
  const alphaUnit = (alphaMatch ? normalizeUnitTag(readAttr(alphaMatch[1] ?? "", "unit") ?? "RAD") : "RAD") as AngleUnit;
  const alphaBody = alphaMatch?.[2] ?? "";
  const alphaLimits = {
    min: parseNumber(/<min>([\s\S]*?)<\/min>/i.exec(alphaBody)?.[1]),
    max: parseNumber(/<max>([\s\S]*?)<\/max>/i.exec(alphaBody)?.[1]),
    unit: alphaUnit,
  };

  const hystMatch = /<hysteresis_limits\b([^>]*)>([\s\S]*?)<\/hysteresis_limits>/i.exec(aeroSection);
  const hysteresisLimits = hystMatch
    ? {
      min: parseNumber(/<min>([\s\S]*?)<\/min>/i.exec(hystMatch[2] ?? "")?.[1]),
      max: parseNumber(/<max>([\s\S]*?)<\/max>/i.exec(hystMatch[2] ?? "")?.[1]),
      unit: normalizeUnitTag(readAttr(hystMatch[1] ?? "", "unit") ?? "RAD") as AngleUnit,
    }
    : undefined;

  const tables: AeroTableData[] = [];
  const derivatives: AeroDerivativeData[] = [];

  const axisRegex = /<axis\b([^>]*)>([\s\S]*?)<\/axis>/gi;
  let axisMatch: RegExpExecArray | null;
  while ((axisMatch = axisRegex.exec(aeroSection)) !== null) {
    const axisName = (readAttr(axisMatch[1] ?? "", "name") ?? "DRAG").toUpperCase() as Exclude<AeroAxisName, "FUNCTION">;
    const axisBody = axisMatch[2] ?? "";
    const fnRegex = /<function\b([^>]*)>([\s\S]*?)<\/function>/gi;
    let fnMatch: RegExpExecArray | null;
    while ((fnMatch = fnRegex.exec(axisBody)) !== null) {
      const fnName = readAttr(fnMatch[1] ?? "", "name") ?? "unnamed";
      const fnBody = fnMatch[2] ?? "";
      const description = /<description>([\s\S]*?)<\/description>/i.exec(fnBody)?.[1]?.trim() ?? fnName;
      const tableMatch = /<table\b[^>]*>([\s\S]*?)<\/table>/i.exec(fnBody);
      if (tableMatch) {
        const tableBody = tableMatch[1] ?? "";
        const indVars: { lookup?: string; property: string }[] = [];
        const indRegex = /<independentVar\b([^>]*)>([\s\S]*?)<\/independentVar>/gi;
        let indMatch: RegExpExecArray | null;
        while ((indMatch = indRegex.exec(tableBody)) !== null) {
          indVars.push({
            lookup: readAttr(indMatch[1] ?? "", "lookup")?.toLowerCase(),
            property: indMatch[2]!.trim(),
          });
        }
        const rowInd = indVars.find(v => v.lookup === "row") ?? indVars[0];
        const colInd = indVars.find(v => v.lookup === "column") ?? (indVars.length > 1 ? indVars[1] : undefined);
        const tableDataRaw = /<tableData>([\s\S]*?)<\/tableData>/i.exec(tableBody)?.[1] ?? "";
        const parsed = parseTableDataBlock(tableDataRaw, colInd !== undefined);
        tables.push({
          axis: axisName,
          name: fnName,
          description,
          rowVar: {
            property: rowInd?.property ?? "unknown",
            unit: inferPropertyUnit(rowInd?.property ?? ""),
          },
          colVar: colInd
            ? { property: colInd.property, unit: inferPropertyUnit(colInd.property) }
            : undefined,
          colHeaders: parsed.colHeaders,
          rows: parsed.rows,
        });
      } else {
        const valueMatch = /<value>([\s\S]*?)<\/value>/i.exec(fnBody);
        if (valueMatch) {
          const props: string[] = [];
          const propRegex = /<property>([\s\S]*?)<\/property>/gi;
          let propMatch: RegExpExecArray | null;
          while ((propMatch = propRegex.exec(fnBody)) !== null) {
            props.push(propMatch[1]!.trim());
          }
          const isRadDeriv = props.some(p => p.includes("-rad") || p.includes("rad_sec"));
          derivatives.push({
            axis: axisName,
            name: fnName,
            description,
            value: parseNumber(valueMatch[1]),
            unit: isRadDeriv ? "1/RAD" : "dimensionless",
            dependentProperties: props,
          });
        }
      }
    }
  }

  return {
    kind: "authored-aerodynamics",
    alphaLimits,
    hysteresisLimits,
    tables,
    derivatives,
  };
}

function parseFlightControl(fcSection: string): ActuatorChannelLinkage[] {
  const channels: ActuatorChannelLinkage[] = [];
  const channelRegex = /<channel\b([^>]*)>([\s\S]*?)<\/channel>/gi;
  let channelMatch: RegExpExecArray | null;
  while ((channelMatch = channelRegex.exec(fcSection)) !== null) {
    const channelName = readAttr(channelMatch[1] ?? "", "name") ?? "Channel";
    const channelBody = channelMatch[2] ?? "";

    const scaleRegex = /<aerosurface_scale\b([^>]*)>([\s\S]*?)<\/aerosurface_scale>/gi;
    let scaleMatch: RegExpExecArray | null;
    while ((scaleMatch = scaleRegex.exec(channelBody)) !== null) {
      const name = readAttr(scaleMatch[1] ?? "", "name") ?? "Surface";
      const body = scaleMatch[2] ?? "";
      const outputProperty = /<output>([\s\S]*?)<\/output>/i.exec(body)?.[1]?.trim() ?? "";
      // Keep physical surface linkages (pos-rad / pos-deg), skip pure normalizer blocks that rescale pos-deg -> pos-norm.
      if (outputProperty.endsWith("-pos-norm")) continue;
      const inputProperty = /<input>([\s\S]*?)<\/input>/i.exec(body)?.[1]?.trim() ?? "";
      const gainRaw = /<gain>([\s\S]*?)<\/gain>/i.exec(body)?.[1];
      const rangeBody = /<range>([\s\S]*?)<\/range>/i.exec(body)?.[1] ?? "";
      const minVal = parseNumber(/<min>([\s\S]*?)<\/min>/i.exec(rangeBody)?.[1]);
      const maxVal = parseNumber(/<max>([\s\S]*?)<\/max>/i.exec(rangeBody)?.[1]);
      const rangeUnit: AngleUnit = gainRaw !== undefined && Math.abs(Math.abs(parseNumber(gainRaw)) - 0.01745) < 0.002 ? "DEG" : "RAD";
      channels.push({
        channel: channelName,
        name,
        kind: "aerosurface_scale",
        inputProperty,
        outputProperty,
        gain: gainRaw !== undefined ? parseNumber(gainRaw) : undefined,
        rangeMin: Number.isFinite(minVal) ? { value: minVal, unit: rangeUnit } : undefined,
        rangeMax: Number.isFinite(maxVal) ? { value: maxVal, unit: rangeUnit } : undefined,
        controllerPort: inferControllerPort(channelName, outputProperty),
      });
    }

    const kinRegex = /<kinematic\b([^>]*)>([\s\S]*?)<\/kinematic>/gi;
    let kinMatch: RegExpExecArray | null;
    while ((kinMatch = kinRegex.exec(channelBody)) !== null) {
      const name = readAttr(kinMatch[1] ?? "", "name") ?? "Kinematic";
      const body = kinMatch[2] ?? "";
      const inputProperty = /<input>([\s\S]*?)<\/input>/i.exec(body)?.[1]?.trim() ?? "";
      const outputProperty = /<output>([\s\S]*?)<\/output>/i.exec(body)?.[1]?.trim() ?? "";
      const traverse: ActuatorTraverseSetting[] = [];
      const settingRegex = /<setting>([\s\S]*?)<\/setting>/gi;
      let settingMatch: RegExpExecArray | null;
      while ((settingMatch = settingRegex.exec(body)) !== null) {
        const sb = settingMatch[1] ?? "";
        traverse.push({
          positionDeg: parseNumber(/<position>([\s\S]*?)<\/position>/i.exec(sb)?.[1]),
          timeSec: parseNumber(/<time>([\s\S]*?)<\/time>/i.exec(sb)?.[1]),
        });
      }
      const positions = traverse.map(item => item.positionDeg).filter(Number.isFinite);
      channels.push({
        channel: channelName,
        name,
        kind: "kinematic",
        inputProperty,
        outputProperty,
        rangeMin: positions.length ? { value: Math.min(...positions), unit: "DEG" } : undefined,
        rangeMax: positions.length ? { value: Math.max(...positions), unit: "DEG" } : undefined,
        traverse,
        controllerPort: inferControllerPort(channelName, outputProperty),
      });
    }
  }
  return channels;
}

export function extractReferencedEngineAssets(xml: string): { engines: string[]; thrusters: string[] } {
  const cleaned = stripXmlComments(xml);
  const engines: string[] = [];
  const thrusters: string[] = [];
  const engRegex = /<engine\b([^>]*)>/gi;
  let match: RegExpExecArray | null;
  while ((match = engRegex.exec(cleaned)) !== null) {
    const file = readAttr(match[1] ?? "", "file")?.trim();
    if (file && !engines.includes(file)) engines.push(file);
  }
  const thrRegex = /<thruster\b([^>]*)>/gi;
  while ((match = thrRegex.exec(cleaned)) !== null) {
    const file = readAttr(match[1] ?? "", "file")?.trim();
    if (file && !thrusters.includes(file)) thrusters.push(file);
  }
  return { engines, thrusters };
}

export function parseJsbsimAircraftXml(xml: string): ParsedJsbsimAircraftXml {
  const cleaned = stripXmlComments(xml);
  const fdmMatch = /<fdm_config\b([^>]*)>/i.exec(cleaned);
  const modelName = readAttr(fdmMatch?.[1] ?? "", "name") ?? "aircraft";
  const unitIssues: { path: string; rawUnit: string }[] = [];

  const metrics = extractSection(xml, "metrics");
  const massBalanceSec = extractSection(xml, "mass_balance");
  const groundSec = extractSection(xml, "ground_reactions");
  const propulsionSec = extractSection(xml, "propulsion");
  const fcSec = extractSection(xml, "flight_control");
  const aeroSec = extractSection(xml, "aerodynamics");

  const pointMasses: PointMassEntry[] = [];
  const pmRegex = /<pointmass\b([^>]*)>([\s\S]*?)<\/pointmass>/gi;
  let pmMatch: RegExpExecArray | null;
  while ((pmMatch = pmRegex.exec(massBalanceSec)) !== null) {
    const name = readAttr(pmMatch[1] ?? "", "name") ?? "PointMass";
    const body = pmMatch[2] ?? "";
    pointMasses.push({
      name,
      weight: readScalarTag<MassUnit>(body, "weight", "LBS", `massBalance.pointMasses.${name}.weight`, unitIssues),
      location: readVector3Location(body, null, "IN"),
    });
  }

  const fuelTanks: FuelTankEntry[] = [];
  const tankRegex = /<tank\b([^>]*)>([\s\S]*?)<\/tank>/gi;
  let tankMatch: RegExpExecArray | null;
  let tankIndex = 0;
  while ((tankMatch = tankRegex.exec(propulsionSec)) !== null) {
    const body = tankMatch[2] ?? "";
    fuelTanks.push({
      index: tankIndex,
      capacity: readScalarTag<MassUnit>(body, "capacity", "LBS", `propulsion.tanks[${tankIndex}].capacity`, unitIssues),
      contents: readScalarTag<MassUnit>(body, "contents", "LBS", `propulsion.tanks[${tankIndex}].contents`, unitIssues),
      location: readVector3Location(body, null, "IN"),
    });
    tankIndex += 1;
  }

  const contacts: ContactGeometryEntry[] = [];
  const contactRegex = /<contact\b([^>]*)>([\s\S]*?)<\/contact>/gi;
  let contactMatch: RegExpExecArray | null;
  while ((contactMatch = contactRegex.exec(groundSec)) !== null) {
    const attrs = contactMatch[1] ?? "";
    const body = contactMatch[2] ?? "";
    contacts.push({
      name: readAttr(attrs, "name") ?? "CONTACT",
      type: readAttr(attrs, "type") ?? "STRUCTURE",
      location: readVector3Location(body, null, "IN"),
    });
  }

  const massBalance: MassBalanceData = {
    emptyWeight: readScalarTag<MassUnit>(massBalanceSec, "emptywt", "LBS", "massBalance.emptyWeight", unitIssues),
    cg: readVector3Location(massBalanceSec, "CG", "IN"),
    inertia: {
      ixx: readScalarTag<InertiaUnit>(massBalanceSec, "ixx", "SLUG*FT2", "massBalance.inertia.ixx", unitIssues),
      iyy: readScalarTag<InertiaUnit>(massBalanceSec, "iyy", "SLUG*FT2", "massBalance.inertia.iyy", unitIssues),
      izz: readScalarTag<InertiaUnit>(massBalanceSec, "izz", "SLUG*FT2", "massBalance.inertia.izz", unitIssues),
      ixy: readScalarTag<InertiaUnit>(massBalanceSec, "ixy", "SLUG*FT2", "massBalance.inertia.ixy", unitIssues),
      ixz: readScalarTag<InertiaUnit>(massBalanceSec, "ixz", "SLUG*FT2", "massBalance.inertia.ixz", unitIssues),
      iyz: readScalarTag<InertiaUnit>(massBalanceSec, "iyz", "SLUG*FT2", "massBalance.inertia.iyz", unitIssues),
    },
    pointMasses,
    fuelTanks,
  };

  const referenceGeometry: ReferenceGeometryData = {
    wingArea: readScalarTag<AreaUnit>(metrics, "wingarea", "FT2", "referenceGeometry.wingArea", unitIssues),
    wingSpan: readScalarTag<LengthUnit>(metrics, "wingspan", "FT", "referenceGeometry.wingSpan", unitIssues),
    chord: readScalarTag<LengthUnit>(metrics, "chord", "FT", "referenceGeometry.chord", unitIssues),
    htailArea: readScalarTag<AreaUnit>(metrics, "htailarea", "FT2", "referenceGeometry.htailArea", unitIssues),
    htailArm: readScalarTag<LengthUnit>(metrics, "htailarm", "FT", "referenceGeometry.htailArm", unitIssues),
    vtailArea: readScalarTag<AreaUnit>(metrics, "vtailarea", "FT2", "referenceGeometry.vtailArea", unitIssues),
    vtailArm: readScalarTag<LengthUnit>(metrics, "vtailarm", "FT", "referenceGeometry.vtailArm", unitIssues),
    aeroRp: readVector3Location(metrics, "AERORP", "IN"),
    eyePoint: readVector3Location(metrics, "EYEPOINT", "IN"),
    vrp: readVector3Location(metrics, "VRP", "IN"),
    contacts,
  };

  const aerodynamics = parseAerodynamics(aeroSec);
  const actuatorChannels = parseFlightControl(fcSec);
  const { engines, thrusters } = extractReferencedEngineAssets(xml);

  return {
    modelName,
    massBalance,
    referenceGeometry,
    aerodynamics,
    actuatorChannels,
    referencedEngines: engines,
    referencedThrusters: thrusters,
    xmlUnitIssues: unitIssues,
  };
}

function formatNum(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  // Avoid "-0" and floating noise while preserving authored precision.
  const clean = Object.is(value, -0) ? 0 : Number(value.toPrecision(10));
  return String(clean);
}

function replaceSection(xml: string, tag: string, replacer: (section: string) => string): string {
  const regex = new RegExp(`(<${tag}\\b[^>]*>)([\\s\\S]*?)(<\\/${tag}>)`, "i");
  return xml.replace(regex, (_, open: string, body: string, close: string) => `${open}${replacer(body)}${close}`);
}

function replaceScalarTag(section: string, tag: string, quantity: Quantity<string>): string {
  const regex = new RegExp(`(<${tag}\\b)([^>]*)(>)([\\s\\S]*?)(<\\/${tag}>)`, "i");
  return section.replace(regex, (_, open: string, attrs: string, gt: string, _val: string, close: string) => {
    const nextAttrs = /\bunit\s*=\s*"[^"]*"/i.test(attrs)
      ? attrs.replace(/\bunit\s*=\s*"[^"]*"/i, `unit="${quantity.unit}"`)
      : `${attrs} unit="${quantity.unit}"`;
    return `${open}${nextAttrs}${gt} ${formatNum(quantity.value)} ${close}`;
  });
}

function replaceLocationTag(section: string, locationName: string | null, vec: Vector3Quantity<string>): string {
  const regex = locationName
    ? new RegExp(`(<location\\b[^>]*\\bname\\s*=\\s*"${escapeRegExp(locationName)}"[^>]*>)([\\s\\S]*?)(<\\/location>)`, "i")
    : /(<location\b[^>]*>)([\s\S]*?)(<\/location>)/i;
  return section.replace(regex, (_, open: string, body: string, close: string) => {
    const nextOpen = /\bunit\s*=\s*"[^"]*"/i.test(open)
      ? open.replace(/\bunit\s*=\s*"[^"]*"/i, `unit="${vec.unit}"`)
      : open.replace(/>$/, ` unit="${vec.unit}">`);
    let nextBody = body;
    nextBody = nextBody.replace(/(<x\b[^>]*>)([\s\S]*?)(<\/x>)/i, `$1 ${formatNum(vec.x)} $3`);
    nextBody = nextBody.replace(/(<y\b[^>]*>)([\s\S]*?)(<\/y>)/i, `$1 ${formatNum(vec.y)} $3`);
    nextBody = nextBody.replace(/(<z\b[^>]*>)([\s\S]*?)(<\/z>)/i, `$1 ${formatNum(vec.z)} $3`);
    return `${nextOpen}${nextBody}${close}`;
  });
}

function formatTableData(table: AeroTableData): string {
  const indent = "                              ";
  const lines: string[] = [];
  if (table.colHeaders.length > 0) {
    lines.push(`${indent}  ${table.colHeaders.map(v => v.toFixed(4)).join("\t")}`);
  }
  for (const row of table.rows) {
    lines.push(`${indent}${row.rowKey.toFixed(4)}\t${row.values.map(v => v.toFixed(4)).join("\t")}`);
  }
  return `\n${lines.join("\n")}\n                          `;
}

/**
 * Surgically applies authored changes to the original JSBSim XML, preserving all
 * comments, headers, notes, ground contacts, propulsion, and untouched aero functions.
 */
export function applyProjectToJsbsimXml(sourceXml: string, project: AircraftAuthoringProject): string {
  let xml = sourceXml;

  // Update <fdm_config name="..."> to the new aircraft model name.
  xml = xml.replace(
    /(<fdm_config\b[^>]*\bname\s*=\s*")([^"]*)(")/i,
    `$1${project.jsbsimModelName}$3`,
  );

  // Update <metrics>
  xml = replaceSection(xml, "metrics", section => {
    let next = section;
    next = replaceScalarTag(next, "wingarea", project.referenceGeometry.wingArea);
    next = replaceScalarTag(next, "wingspan", project.referenceGeometry.wingSpan);
    next = replaceScalarTag(next, "chord", project.referenceGeometry.chord);
    next = replaceScalarTag(next, "htailarea", project.referenceGeometry.htailArea);
    next = replaceScalarTag(next, "htailarm", project.referenceGeometry.htailArm);
    next = replaceScalarTag(next, "vtailarea", project.referenceGeometry.vtailArea);
    next = replaceScalarTag(next, "vtailarm", project.referenceGeometry.vtailArm);
    next = replaceLocationTag(next, "AERORP", project.referenceGeometry.aeroRp);
    next = replaceLocationTag(next, "EYEPOINT", project.referenceGeometry.eyePoint);
    next = replaceLocationTag(next, "VRP", project.referenceGeometry.vrp);
    return next;
  });

  // Update <mass_balance>
  xml = replaceSection(xml, "mass_balance", section => {
    let next = section;
    next = replaceScalarTag(next, "ixx", project.massBalance.inertia.ixx);
    next = replaceScalarTag(next, "iyy", project.massBalance.inertia.iyy);
    next = replaceScalarTag(next, "izz", project.massBalance.inertia.izz);
    next = replaceScalarTag(next, "ixy", project.massBalance.inertia.ixy);
    next = replaceScalarTag(next, "ixz", project.massBalance.inertia.ixz);
    next = replaceScalarTag(next, "iyz", project.massBalance.inertia.iyz);
    next = replaceScalarTag(next, "emptywt", project.massBalance.emptyWeight);
    next = replaceLocationTag(next, "CG", project.massBalance.cg);
    for (const pm of project.massBalance.pointMasses) {
      const pmRegex = new RegExp(
        `(<pointmass\\b[^>]*\\bname\\s*=\\s*"${escapeRegExp(pm.name)}"[^>]*>)([\\s\\S]*?)(<\\/pointmass>)`,
        "i",
      );
      next = next.replace(pmRegex, (_, open: string, body: string, close: string) => {
        let pmBody = replaceScalarTag(body, "weight", pm.weight);
        pmBody = replaceLocationTag(pmBody, null, pm.location);
        return `${open}${pmBody}${close}`;
      });
    }
    return next;
  });

  // Update <flight_control>
  xml = replaceSection(xml, "flight_control", section => {
    let next = section;
    for (const actuator of project.actuators.channels) {
      if (actuator.kind === "aerosurface_scale") {
        const scaleRegex = new RegExp(
          `(<aerosurface_scale\\b[^>]*\\bname\\s*=\\s*"${escapeRegExp(actuator.name)}"[^>]*>)([\\s\\S]*?)(<\\/aerosurface_scale>)`,
          "i",
        );
        next = next.replace(scaleRegex, (_, open: string, body: string, close: string) => {
          let updated = body;
          if (actuator.gain !== undefined) {
            updated = updated.replace(/(<gain>)([\s\S]*?)(<\/gain>)/i, `$1${formatNum(actuator.gain)}$3`);
          }
          if (actuator.rangeMin && actuator.rangeMax) {
            updated = updated.replace(
              /(<range>)([\s\S]*?)(<\/range>)/i,
              (__, rOpen: string, rBody: string, rClose: string) => {
                let nextRange = rBody.replace(/(<min>)([\s\S]*?)(<\/min>)/i, `$1${formatNum(actuator.rangeMin!.value)}$3`);
                nextRange = nextRange.replace(/(<max>)([\s\S]*?)(<\/max>)/i, `$1${formatNum(actuator.rangeMax!.value)}$3`);
                return `${rOpen}${nextRange}${rClose}`;
              },
            );
          }
          return `${open}${updated}${close}`;
        });
      }
    }
    return next;
  });

  // Update <aerodynamics>
  xml = replaceSection(xml, "aerodynamics", section => {
    let next = section;
    const alpha = project.aerodynamics.alphaLimits;
    next = next.replace(
      /(<alphalimits\b[^>]*>)([\s\S]*?)(<\/alphalimits>)/i,
      (_, open: string, body: string, close: string) => {
        const nextOpen = /\bunit\s*=\s*"[^"]*"/i.test(open)
          ? open.replace(/\bunit\s*=\s*"[^"]*"/i, `unit="${alpha.unit}"`)
          : open.replace(/>$/, ` unit="${alpha.unit}">`);
        let nextBody = body.replace(/(<min>)([\s\S]*?)(<\/min>)/i, `$1${formatNum(alpha.min)}$3`);
        nextBody = nextBody.replace(/(<max>)([\s\S]*?)(<\/max>)/i, `$1${formatNum(alpha.max)}$3`);
        return `${nextOpen}${nextBody}${close}`;
      },
    );

    if (project.aerodynamics.hysteresisLimits) {
      const hyst = project.aerodynamics.hysteresisLimits;
      next = next.replace(
        /(<hysteresis_limits\b[^>]*>)([\s\S]*?)(<\/hysteresis_limits>)/i,
        (_, open: string, body: string, close: string) => {
          const nextOpen = /\bunit\s*=\s*"[^"]*"/i.test(open)
            ? open.replace(/\bunit\s*=\s*"[^"]*"/i, `unit="${hyst.unit}"`)
            : open.replace(/>$/, ` unit="${hyst.unit}">`);
          let nextBody = body.replace(/(<min>)([\s\S]*?)(<\/min>)/i, `$1${formatNum(hyst.min)}$3`);
          nextBody = nextBody.replace(/(<max>)([\s\S]*?)(<\/max>)/i, `$1${formatNum(hyst.max)}$3`);
          return `${nextOpen}${nextBody}${close}`;
        },
      );
    }

    for (const derivative of project.aerodynamics.derivatives) {
      const fnRegex = new RegExp(
        `(<function\\b[^>]*\\bname\\s*=\\s*"${escapeRegExp(derivative.name)}"[^>]*>)([\\s\\S]*?)(<\\/function>)`,
        "i",
      );
      next = next.replace(fnRegex, (_, open: string, body: string, close: string) => {
        const updated = body.replace(/(<value>)([\s\S]*?)(<\/value>)/i, `$1${formatNum(derivative.value)}$3`);
        return `${open}${updated}${close}`;
      });
    }

    for (const table of project.aerodynamics.tables) {
      const fnRegex = new RegExp(
        `(<function\\b[^>]*\\bname\\s*=\\s*"${escapeRegExp(table.name)}"[^>]*>)([\\s\\S]*?)(<\\/function>)`,
        "i",
      );
      next = next.replace(fnRegex, (_, open: string, body: string, close: string) => {
        const updated = body.replace(/(<tableData>)([\s\S]*?)(<\/tableData>)/i, `$1${formatTableData(table)}$3`);
        return `${open}${updated}${close}`;
      });
    }

    return next;
  });

  return xml;
}
