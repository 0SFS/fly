import { useMemo, useState } from "react";
import { AeroTablePreview } from "./AeroTablePreview";
import { AircraftGeometryPreview } from "./AircraftGeometryPreview";
import {
  buildAeroDataView,
  buildGeometryPreview,
  exportAircraftModBundle,
  importAircraftModBundle,
  updateActuatorLinkage,
  updateAeroDerivative,
  updateAeroTableCell,
  updateMassBalance,
  updateReferenceGeometry,
  updateVersions,
} from "./builder";
import type { AircraftAuthoringProject, AircraftModBundle, ValidationResult } from "./types";
import {
  AREA_UNITS,
  INERTIA_UNITS,
  LENGTH_UNITS,
  MASS_UNITS,
  convertQuantity,
  convertVector3,
  type AreaUnit,
  type InertiaUnit,
  type LengthUnit,
  type MassUnit,
} from "./units";
import { validateAuthoringProject, type ValidateOptions } from "./validate";
import "./aircraftBuilder.css";

type BuilderTabId = "mass" | "geometry" | "aero" | "actuators" | "export";

export interface AircraftBuilderPanelProps {
  readonly initialProject: AircraftAuthoringProject;
  readonly validateOptions?: ValidateOptions;
  readonly onExport?: (bundle: AircraftModBundle, validation: ValidationResult) => void;
}

/**
 * Isolated Aircraft Builder tab prototype.
 * Keeps geometry preview (`AircraftGeometryPreview`) and authored aerodynamic
 * data (`AeroTablePreview`) in separate panels, exposes unit-tagged mass/CG,
 * reference geometry, aero tables, actuator linkages, and provenance, and
 * validates/exports standard schemaVersion 1 aircraft mod bundles.
 */
export function AircraftBuilderPanel({
  initialProject,
  validateOptions,
  onExport,
}: AircraftBuilderPanelProps) {
  const [project, setProject] = useState<AircraftAuthoringProject>(initialProject);
  const [activeTab, setActiveTab] = useState<BuilderTabId>("mass");
  const [previewUnit, setPreviewUnit] = useState<LengthUnit>("IN");
  const [lastExport, setLastExport] = useState<AircraftModBundle | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const validation = useMemo(
    () => validateAuthoringProject(project, validateOptions),
    [project, validateOptions],
  );
  const geometryPreview = useMemo(
    () => buildGeometryPreview(project, previewUnit),
    [project, previewUnit],
  );
  const aeroData = useMemo(() => buildAeroDataView(project), [project]);

  const handleExport = (): void => {
    const result = exportAircraftModBundle(project, validateOptions);
    onExport?.(result.bundle, result.validation);
    if (!result.validation.valid) {
      setStatusMessage(`Export blocked: ${result.validation.errors.length} validation error(s).`);
      return;
    }
    setLastExport(result.bundle);
    setStatusMessage(`Exported validated mod ${result.bundle.manifest.id} (${Object.keys(result.bundle.files).length} files).`);
  };

  const handleReopenLastExport = (): void => {
    if (!lastExport) return;
    const imported = importAircraftModBundle(lastExport, validateOptions);
    if (!imported.project) {
      setStatusMessage(`Reopen failed: ${imported.validation.errors.map(e => e.message).join("; ")}`);
      return;
    }
    setProject(imported.project);
    setStatusMessage(`Reopened ${imported.project.modId} v${imported.project.versions.aircraftVersion} with all authored inputs preserved.`);
  };

  return (
    <div className="ab-root">
      <header className="ab-header">
        <div>
          <h2 className="ab-title">{project.label}</h2>
          <p className="ab-hint">
            Aircraft ID <code>{project.aircraftId}</code> · Mod <code>{project.modId}</code> ·
            Airframe v<code>{project.versions.aircraftVersion}</code> ·
            Controller v<code>{project.versions.controllerContractVersion}</code> ·
            Lesson v<code>{project.versions.lessonContractVersion}</code>
          </p>
        </div>
        <div className={`ab-badge ${validation.valid ? "ab-badge--ok" : "ab-badge--error"}`} data-validation-status>
          {validation.valid
            ? `Valid (${validation.warnings.length} warning${validation.warnings.length === 1 ? "" : "s"})`
            : `${validation.errors.length} error${validation.errors.length === 1 ? "" : "s"}`}
        </div>
      </header>

      <nav className="ab-tabs" role="tablist" aria-label="Aircraft Builder sections">
        {([
          ["mass", "Mass & CG"],
          ["geometry", "Geometry Preview"],
          ["aero", "Aerodynamics"],
          ["actuators", "Actuators"],
          ["export", "Provenance & Export"],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            className={`ab-tab ${activeTab === id ? "ab-tab--active" : ""}`}
            onClick={() => setActiveTab(id)}
          >
            {label}
          </button>
        ))}
      </nav>

      {validation.errors.length > 0 ? (
        <div className="ab-diagnostics ab-diagnostics--error" role="alert">
          <strong>Validation errors</strong>
          <ul>
            {validation.errors.map((err, index) => (
              <li key={index}><code>{err.code}</code> ({err.path}): {err.message}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {validation.warnings.length > 0 ? (
        <div className="ab-diagnostics ab-diagnostics--warn">
          <strong>Validation warnings</strong>
          <ul>
            {validation.warnings.map((warn, index) => (
              <li key={index}><code>{warn.code}</code> ({warn.path}): {warn.message}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {activeTab === "mass" ? (
        <section className="ab-section">
          <h3 className="ab-section__title">Mass, CG &amp; Inertia (Unit-Tagged)</h3>
          <div className="ab-form-grid">
            <label className="ab-field">
              <span>Empty weight</span>
              <div className="ab-unit-input">
                <input
                  type="number"
                  step="1"
                  aria-label="Empty weight value"
                  value={project.massBalance.emptyWeight.value}
                  onChange={e => setProject(p => updateMassBalance(p, {
                    emptyWeight: { ...p.massBalance.emptyWeight, value: Number(e.target.value) },
                  }))}
                />
                <select
                  aria-label="Empty weight unit"
                  value={project.massBalance.emptyWeight.unit}
                  onChange={e => setProject(p => updateMassBalance(p, {
                    emptyWeight: convertQuantity("mass", p.massBalance.emptyWeight, e.target.value as MassUnit),
                  }))}
                >
                  {MASS_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
                </select>
              </div>
            </label>

            <label className="ab-field">
              <span>Empty CG X (aft)</span>
              <div className="ab-unit-input">
                <input
                  type="number"
                  step="0.1"
                  aria-label="Empty CG X"
                  value={project.massBalance.cg.x}
                  onChange={e => setProject(p => updateMassBalance(p, {
                    cg: { ...p.massBalance.cg, x: Number(e.target.value) },
                  }))}
                />
                <select
                  aria-label="Empty CG length unit"
                  value={project.massBalance.cg.unit}
                  onChange={e => setProject(p => updateMassBalance(p, {
                    cg: convertVector3(p.massBalance.cg, e.target.value as LengthUnit),
                  }))}
                >
                  {LENGTH_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
                </select>
              </div>
            </label>

            <label className="ab-field">
              <span>Empty CG Y (right)</span>
              <input
                type="number"
                step="0.1"
                aria-label="Empty CG Y"
                value={project.massBalance.cg.y}
                onChange={e => setProject(p => updateMassBalance(p, {
                  cg: { ...p.massBalance.cg, y: Number(e.target.value) },
                }))}
              />
            </label>

            <label className="ab-field">
              <span>Empty CG Z (up)</span>
              <input
                type="number"
                step="0.1"
                aria-label="Empty CG Z"
                value={project.massBalance.cg.z}
                onChange={e => setProject(p => updateMassBalance(p, {
                  cg: { ...p.massBalance.cg, z: Number(e.target.value) },
                }))}
              />
            </label>
          </div>

          <h4 className="ab-subtitle">Moments of Inertia ({project.massBalance.inertia.ixx.unit})</h4>
          <label className="ab-inline-field">
            <span>Inertia unit</span>
            <select
              aria-label="Inertia unit"
              value={project.massBalance.inertia.ixx.unit}
              onChange={e => {
                const targetUnit = e.target.value as InertiaUnit;
                setProject(p => updateMassBalance(p, {
                  inertia: {
                    ixx: convertQuantity("inertia", p.massBalance.inertia.ixx, targetUnit),
                    iyy: convertQuantity("inertia", p.massBalance.inertia.iyy, targetUnit),
                    izz: convertQuantity("inertia", p.massBalance.inertia.izz, targetUnit),
                    ixy: convertQuantity("inertia", p.massBalance.inertia.ixy, targetUnit),
                    ixz: convertQuantity("inertia", p.massBalance.inertia.ixz, targetUnit),
                    iyz: convertQuantity("inertia", p.massBalance.inertia.iyz, targetUnit),
                  },
                }));
              }}
            >
              {INERTIA_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
            </select>
          </label>

          <div className="ab-form-grid">
            {(["ixx", "iyy", "izz", "ixy", "ixz", "iyz"] as const).map(key => (
              <label key={key} className="ab-field">
                <span>{key.toUpperCase()} ({project.massBalance.inertia[key].unit})</span>
                <input
                  type="number"
                  step="1"
                  aria-label={`Inertia ${key}`}
                  value={project.massBalance.inertia[key].value}
                  onChange={e => setProject(p => updateMassBalance(p, {
                    inertia: {
                      ...p.massBalance.inertia,
                      [key]: { ...p.massBalance.inertia[key], value: Number(e.target.value) },
                    },
                  }))}
                />
              </label>
            ))}
          </div>
        </section>
      ) : null}

      {activeTab === "geometry" ? (
        <>
          <AircraftGeometryPreview preview={geometryPreview} onDisplayUnitChange={setPreviewUnit} />
          <section className="ab-section">
            <h3 className="ab-section__title">Reference Geometry Inputs</h3>
            <div className="ab-form-grid">
              <label className="ab-field">
                <span>Wing area</span>
                <div className="ab-unit-input">
                  <input
                    type="number"
                    step="0.5"
                    aria-label="Wing area value"
                    value={project.referenceGeometry.wingArea.value}
                    onChange={e => setProject(p => updateReferenceGeometry(p, {
                      wingArea: { ...p.referenceGeometry.wingArea, value: Number(e.target.value) },
                    }))}
                  />
                  <select
                    aria-label="Wing area unit"
                    value={project.referenceGeometry.wingArea.unit}
                    onChange={e => {
                      const nextAreaUnit = e.target.value as AreaUnit;
                      const nextLenUnit: LengthUnit = nextAreaUnit === "M2" ? "M" : "FT";
                      setProject(p => updateReferenceGeometry(p, {
                        wingArea: convertQuantity("area", p.referenceGeometry.wingArea, nextAreaUnit),
                        wingSpan: convertQuantity("length", p.referenceGeometry.wingSpan, nextLenUnit),
                        chord: convertQuantity("length", p.referenceGeometry.chord, nextLenUnit),
                      }));
                    }}
                  >
                    {AREA_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
                  </select>
                </div>
              </label>
              <label className="ab-field">
                <span>Wing span ({project.referenceGeometry.wingSpan.unit})</span>
                <input
                  type="number"
                  step="0.1"
                  aria-label="Wing span value"
                  value={project.referenceGeometry.wingSpan.value}
                  onChange={e => setProject(p => updateReferenceGeometry(p, {
                    wingSpan: { ...p.referenceGeometry.wingSpan, value: Number(e.target.value) },
                  }))}
                />
              </label>
              <label className="ab-field">
                <span>Mean chord ({project.referenceGeometry.chord.unit})</span>
                <input
                  type="number"
                  step="0.1"
                  aria-label="Mean chord value"
                  value={project.referenceGeometry.chord.value}
                  onChange={e => setProject(p => updateReferenceGeometry(p, {
                    chord: { ...p.referenceGeometry.chord, value: Number(e.target.value) },
                  }))}
                />
              </label>
            </div>
          </section>
        </>
      ) : null}

      {activeTab === "aero" ? (
        <AeroTablePreview
          aerodynamics={aeroData}
          onUpdateTableCell={(tableName, rowIndex, colIndex, value) =>
            setProject(p => updateAeroTableCell(p, tableName, rowIndex, colIndex, value))}
          onUpdateDerivative={(name, value) =>
            setProject(p => updateAeroDerivative(p, name, value))}
        />
      ) : null}

      {activeTab === "actuators" ? (
        <section className="ab-section">
          <h3 className="ab-section__title">Actuator Linkages &amp; Capabilities</h3>
          <p className="ab-hint">
            Declared controller capabilities: {project.actuators.capabilities.join(", ")} · Rudder sign: {project.actuators.rudderSign}
          </p>
          <div className="ab-table-wrap">
            <table className="ab-table">
              <thead>
                <tr>
                  <th>Channel</th>
                  <th>Surface</th>
                  <th>Input → Output</th>
                  <th>Range</th>
                  <th>Gain</th>
                </tr>
              </thead>
              <tbody>
                {project.actuators.channels.map(ch => (
                  <tr key={`${ch.channel}-${ch.name}`}>
                    <td>{ch.channel}</td>
                    <td>{ch.name}</td>
                    <td><code>{ch.inputProperty}</code> → <code>{ch.outputProperty}</code></td>
                    <td>
                      {ch.rangeMin && ch.rangeMax
                        ? `[${ch.rangeMin.value}, ${ch.rangeMax.value}] ${ch.rangeMin.unit}`
                        : "—"}
                    </td>
                    <td>
                      {ch.gain !== undefined ? (
                        <input
                          className="ab-cell-input"
                          type="number"
                          step="0.0001"
                          aria-label={`${ch.name} gain`}
                          value={ch.gain}
                          onChange={e => setProject(p => updateActuatorLinkage(p, ch.channel, ch.name, { gain: Number(e.target.value) }))}
                        />
                      ) : "kinematic"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {activeTab === "export" ? (
        <section className="ab-section">
          <h3 className="ab-section__title">Provenance, Independent Versioning &amp; Export</h3>
          <div className="ab-form-grid">
            <label className="ab-field">
              <span>Aircraft version</span>
              <input
                type="text"
                aria-label="Aircraft version"
                value={project.versions.aircraftVersion}
                onChange={e => setProject(p => updateVersions(p, { aircraftVersion: e.target.value }))}
              />
            </label>
            <label className="ab-field">
              <span>Controller contract version</span>
              <input
                type="text"
                aria-label="Controller contract version"
                value={project.versions.controllerContractVersion}
                onChange={e => setProject(p => updateVersions(p, { controllerContractVersion: e.target.value }))}
              />
            </label>
            <label className="ab-field">
              <span>Lesson contract version</span>
              <input
                type="text"
                aria-label="Lesson contract version"
                value={project.versions.lessonContractVersion}
                onChange={e => setProject(p => updateVersions(p, { lessonContractVersion: e.target.value }))}
              />
            </label>
          </div>
          <p className="ab-hint">
            Derived from <code>{project.provenance.derivedFrom.modId}</code> ({project.provenance.derivedFrom.license}) ·
            Preserved source files: {Object.keys(project.sourceAssets).length} ·
            Digests recorded: {project.provenance.derivedFrom.sourceAssetDigests.length}
          </p>
          <div className="ab-actions">
            <button type="button" className="ab-button ab-button--primary" disabled={!validation.valid} onClick={handleExport}>
              Export validated aircraft mod
            </button>
            <button type="button" className="ab-button" disabled={!lastExport} onClick={handleReopenLastExport}>
              Reopen last export
            </button>
          </div>
          {statusMessage ? <p className="ab-status" data-builder-status>{statusMessage}</p> : null}
        </section>
      ) : null}
    </div>
  );
}
