import type { GeometryPreviewData } from "./types";
import { LENGTH_UNITS, type LengthUnit } from "./units";

export interface AircraftGeometryPreviewProps {
  readonly preview: GeometryPreviewData;
  readonly onDisplayUnitChange?: (unit: LengthUnit) => void;
}

const SVG_W = 360;
const SVG_H = 160;
const PAD = 24;

function clampSpan(min: number, max: number): [number, number] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max - min < 1e-6) return [-1, 1];
  const margin = (max - min) * 0.14;
  return [min - margin, max + margin];
}

/**
 * Pure structural/geometric reference preview (side elevation + top planform).
 * Deliberately consumes only `GeometryPreviewData` and never aerodynamic tables,
 * keeping visual/reference geometry strictly separate from authored aerodynamics.
 */
export function AircraftGeometryPreview({ preview, onDisplayUnitChange }: AircraftGeometryPreviewProps) {
  const unit = preview.displayUnit;

  // Side view bounds (X aft, Z up)
  const xs = [
    preview.emptyCg.x, preview.loadedCg.x, preview.aeroRp.x, preview.eyePoint.x, preview.vrp.x,
    preview.aeroRp.x - preview.chord * 0.25,
    preview.aeroRp.x + preview.chord * 0.75,
    preview.aeroRp.x + preview.htailArm,
    ...preview.contacts.map(c => c.x),
    ...preview.pointMasses.map(p => p.x),
    ...(preview.cgEnvelope ? [preview.cgEnvelope.minX, preview.cgEnvelope.maxX] : []),
  ].filter(Number.isFinite);

  const zs = [
    preview.emptyCg.z, preview.loadedCg.z, preview.aeroRp.z, preview.eyePoint.z, preview.vrp.z,
    ...preview.contacts.map(c => c.z),
    ...preview.pointMasses.map(p => p.z),
  ].filter(Number.isFinite);

  const [xMin, xMax] = clampSpan(Math.min(...xs), Math.max(...xs));
  const [zMin, zMax] = clampSpan(Math.min(...zs), Math.max(...zs));

  const sx = (x: number): number => PAD + ((x - xMin) / (xMax - xMin)) * (SVG_W - PAD * 2);
  const sz = (z: number): number => SVG_H - PAD - ((z - zMin) / (zMax - zMin)) * (SVG_H - PAD * 2);

  // Top view bounds (X aft, Y right)
  const halfSpan = preview.wingSpan / 2;
  const ys = [
    -halfSpan, halfSpan, preview.emptyCg.y, preview.loadedCg.y,
    ...preview.pointMasses.map(p => p.y),
    ...preview.fuelTanks.map(t => t.y),
  ].filter(Number.isFinite);
  const [yMin, yMax] = clampSpan(Math.min(...ys), Math.max(...ys));
  const sy = (y: number): number => PAD + ((y - yMin) / (yMax - yMin)) * (SVG_H - PAD * 2);

  const wingLeX = preview.aeroRp.x - preview.chord * 0.25;
  const wingTeX = wingLeX + preview.chord;
  const htailX = preview.aeroRp.x + preview.htailArm;
  const htailHalfSpan = halfSpan * 0.32;
  const htailChord = preview.chord * 0.6;

  return (
    <section className="ab-section" data-preview-kind={preview.kind}>
      <div className="ab-section__header">
        <div>
          <h3 className="ab-section__title">Geometry &amp; Mass/CG Preview</h3>
          <p className="ab-hint">
            Structural reference geometry and mass stations only. Separate from authored aerodynamic tables and glTF visual meshes.
          </p>
        </div>
        {onDisplayUnitChange ? (
          <label className="ab-inline-field">
            <span>Display unit</span>
            <select
              aria-label="Geometry preview length unit"
              value={unit}
              onChange={event => onDisplayUnitChange(event.target.value as LengthUnit)}
            >
              {LENGTH_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
            </select>
          </label>
        ) : null}
      </div>

      <div className="ab-metrics-strip">
        <div className="ab-metric">
          <span className="ab-metric__label">Empty CG X</span>
          <strong className="ab-metric__value">{preview.emptyCg.x.toFixed(2)} {unit}</strong>
        </div>
        <div className="ab-metric">
          <span className="ab-metric__label">Loaded CG X</span>
          <strong className="ab-metric__value">{preview.loadedCg.x.toFixed(2)} {unit}</strong>
        </div>
        <div className="ab-metric">
          <span className="ab-metric__label">AERORP X</span>
          <strong className="ab-metric__value">{preview.aeroRp.x.toFixed(2)} {unit}</strong>
        </div>
        <div className="ab-metric">
          <span className="ab-metric__label">Static Margin</span>
          <strong className="ab-metric__value">
            {preview.staticMarginPercentMac === null ? "—" : `${preview.staticMarginPercentMac.toFixed(1)}% MAC`}
          </strong>
        </div>
        <div className="ab-metric">
          <span className="ab-metric__label">Loaded Weight</span>
          <strong className="ab-metric__value">{preview.loadedWeightLbs.toFixed(1)} LBS</strong>
        </div>
      </div>

      {preview.cgEnvelope ? (
        <p className={`ab-badge ${preview.cgEnvelope.withinEnvelope ? "ab-badge--ok" : "ab-badge--warn"}`}>
          CG Envelope [{preview.cgEnvelope.minX.toFixed(2)}, {preview.cgEnvelope.maxX.toFixed(2)}] {unit}:{" "}
          {preview.cgEnvelope.withinEnvelope ? "Within reference range" : "Outside reference range"}
        </p>
      ) : null}

      <div className="ab-svg-grid">
        <figure className="ab-figure">
          <figcaption>Side elevation (X aft, Z up · {unit})</figcaption>
          <svg
            className="ab-svg"
            viewBox={`0 0 ${SVG_W} ${SVG_H}`}
            role="img"
            aria-label={`Side geometry schematic in ${unit}`}
          >
            {/* CG envelope band */}
            {preview.cgEnvelope ? (
              <rect
                className="ab-svg__envelope"
                x={sx(preview.cgEnvelope.minX)}
                y={PAD}
                width={Math.max(2, sx(preview.cgEnvelope.maxX) - sx(preview.cgEnvelope.minX))}
                height={SVG_H - PAD * 2}
              />
            ) : null}
            {/* Wing chord bar */}
            <line
              className="ab-svg__wing"
              x1={sx(wingLeX)}
              x2={sx(wingTeX)}
              y1={sz(preview.aeroRp.z)}
              y2={sz(preview.aeroRp.z)}
            />
            {/* Contacts (gear & structure) */}
            {preview.contacts.map(contact => (
              <circle
                key={contact.name}
                className={contact.type === "BOGEY" ? "ab-svg__gear" : "ab-svg__contact"}
                cx={sx(contact.x)}
                cy={sz(contact.z)}
                r={contact.type === "BOGEY" ? 3.5 : 2}
              >
                <title>{`${contact.name} (${contact.type}): x=${contact.x.toFixed(1)}, z=${contact.z.toFixed(1)} ${unit}`}</title>
              </circle>
            ))}
            {/* Reference points */}
            <circle className="ab-svg__aerorp" cx={sx(preview.aeroRp.x)} cy={sz(preview.aeroRp.z)} r={4.5}>
              <title>{`AERORP: (${preview.aeroRp.x.toFixed(2)}, ${preview.aeroRp.z.toFixed(2)}) ${unit}`}</title>
            </circle>
            <circle className="ab-svg__cg-empty" cx={sx(preview.emptyCg.x)} cy={sz(preview.emptyCg.z)} r={4.5}>
              <title>{`Empty CG: (${preview.emptyCg.x.toFixed(2)}, ${preview.emptyCg.z.toFixed(2)}) ${unit}`}</title>
            </circle>
            <circle className="ab-svg__cg-loaded" cx={sx(preview.loadedCg.x)} cy={sz(preview.loadedCg.z)} r={5.5}>
              <title>{`Loaded CG: (${preview.loadedCg.x.toFixed(2)}, ${preview.loadedCg.z.toFixed(2)}) ${unit}`}</title>
            </circle>
            <text className="ab-svg__label" x={sx(preview.aeroRp.x) + 6} y={sz(preview.aeroRp.z) - 4}>AERORP</text>
            <text className="ab-svg__label" x={sx(preview.loadedCg.x) + 6} y={sz(preview.loadedCg.z) + 11}>CG</text>
          </svg>
        </figure>

        <figure className="ab-figure">
          <figcaption>Top planform (X aft, Y right · {unit})</figcaption>
          <svg
            className="ab-svg"
            viewBox={`0 0 ${SVG_W} ${SVG_H}`}
            role="img"
            aria-label={`Top planform schematic in ${unit}`}
          >
            {/* Centerline */}
            <line className="ab-svg__axis" x1={PAD} x2={SVG_W - PAD} y1={sy(0)} y2={sy(0)} />
            {/* Wing planform reference box */}
            <rect
              className="ab-svg__planform"
              x={sx(wingLeX)}
              y={sy(-halfSpan)}
              width={Math.max(4, sx(wingTeX) - sx(wingLeX))}
              height={Math.max(4, sy(halfSpan) - sy(-halfSpan))}
            />
            {/* Horizontal tail reference box */}
            {preview.htailArm > 0 ? (
              <rect
                className="ab-svg__planform"
                x={sx(htailX - htailChord * 0.25)}
                y={sy(-htailHalfSpan)}
                width={Math.max(3, sx(htailX + htailChord * 0.75) - sx(htailX - htailChord * 0.25))}
                height={Math.max(3, sy(htailHalfSpan) - sy(-htailHalfSpan))}
              />
            ) : null}
            {/* Fuel tanks */}
            {preview.fuelTanks.map(tank => (
              <rect
                key={tank.index}
                className="ab-svg__fuel"
                x={sx(tank.x) - 4}
                y={sy(tank.y) - 4}
                width={8}
                height={8}
              >
                <title>{`Tank ${tank.index}: ${tank.contentsLbs}/${tank.capacityLbs} LBS`}</title>
              </rect>
            ))}
            {/* Point masses */}
            {preview.pointMasses.filter(pm => pm.weightLbs > 0).map(pm => (
              <circle key={pm.name} className="ab-svg__mass" cx={sx(pm.x)} cy={sy(pm.y)} r={3.5}>
                <title>{`${pm.name}: ${pm.weightLbs} LBS`}</title>
              </circle>
            ))}
            <circle className="ab-svg__aerorp" cx={sx(preview.aeroRp.x)} cy={sy(preview.aeroRp.y)} r={4} />
            <circle className="ab-svg__cg-loaded" cx={sx(preview.loadedCg.x)} cy={sy(preview.loadedCg.y)} r={5} />
          </svg>
        </figure>
      </div>

      <div className="ab-lod-list">
        <span className="ab-metric__label">Preserved visual glTF LOD meshes (display only):</span>
        <ul>
          {preview.visualLods.map(lod => (
            <li key={lod.id}>
              <code>{lod.id}</code> · {lod.path} ({lod.triangles} tris)
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
