import { useState } from "react";
import type { AeroTableData, AuthoredAerodynamicsData } from "./types";

export interface AeroTablePreviewProps {
  readonly aerodynamics: AuthoredAerodynamicsData;
  readonly onUpdateTableCell?: (tableName: string, rowIndex: number, colIndex: number, value: number) => void;
  readonly onUpdateDerivative?: (name: string, value: number) => void;
}

const CHART_W = 360;
const CHART_H = 156;
const PAD_L = 38;
const PAD_R = 14;
const PAD_T = 14;
const PAD_B = 26;

const SERIES_COLORS = ["#38bdf8", "#f97316", "#22c55e", "#e879f9"];

function AeroCurveChart({ table }: { readonly table: AeroTableData }) {
  const rowKeys = table.rows.map(row => row.rowKey).filter(Number.isFinite);
  const allValues = table.rows.flatMap(row => row.values).filter(Number.isFinite);
  if (rowKeys.length === 0 || allValues.length === 0) {
    return <p className="ab-hint">No numeric points in {table.name}.</p>;
  }
  const xMin = Math.min(...rowKeys);
  const xMax = Math.max(...rowKeys);
  const yMinRaw = Math.min(...allValues);
  const yMaxRaw = Math.max(...allValues);
  const ySpan = Math.max(1e-4, yMaxRaw - yMinRaw);
  const yMin = yMinRaw - ySpan * 0.1;
  const yMax = yMaxRaw + ySpan * 0.1;
  const xSpan = Math.max(1e-4, xMax - xMin);

  const px = (x: number): number => PAD_L + ((x - xMin) / xSpan) * (CHART_W - PAD_L - PAD_R);
  const py = (y: number): number => CHART_H - PAD_B - ((y - yMin) / (yMax - yMin)) * (CHART_H - PAD_T - PAD_B);
  const seriesCount = table.colHeaders.length > 0 ? table.colHeaders.length : 1;

  return (
    <svg
      className="ab-svg"
      viewBox={`0 0 ${CHART_W} ${CHART_H}`}
      role="img"
      aria-label={`Authored aerodynamic curve for ${table.name}`}
    >
      {/* Zero baseline when inside range */}
      {yMin <= 0 && yMax >= 0 ? (
        <line className="ab-svg__axis" x1={PAD_L} x2={CHART_W - PAD_R} y1={py(0)} y2={py(0)} />
      ) : null}
      <line className="ab-svg__axis" x1={PAD_L} x2={PAD_L} y1={PAD_T} y2={CHART_H - PAD_B} />
      <line className="ab-svg__axis" x1={PAD_L} x2={CHART_W - PAD_R} y1={CHART_H - PAD_B} y2={CHART_H - PAD_B} />
      {Array.from({ length: seriesCount }, (_, colIndex) => {
        const points = table.rows
          .filter(row => Number.isFinite(row.rowKey) && Number.isFinite(row.values[colIndex]))
          .map(row => `${px(row.rowKey).toFixed(1)},${py(row.values[colIndex]!).toFixed(1)}`)
          .join(" ");
        return (
          <polyline
            key={colIndex}
            fill="none"
            stroke={SERIES_COLORS[colIndex % SERIES_COLORS.length]}
            strokeWidth={2}
            points={points}
          />
        );
      })}
      <text className="ab-svg__label" x={4} y={PAD_T + 8}>{yMaxRaw.toFixed(2)}</text>
      <text className="ab-svg__label" x={4} y={CHART_H - PAD_B}>{yMinRaw.toFixed(2)}</text>
      <text className="ab-svg__label" x={PAD_L} y={CHART_H - 6}>
        {`${table.rowVar.property} (${table.rowVar.unit}): ${xMin.toFixed(3)} .. ${xMax.toFixed(3)}`}
      </text>
    </svg>
  );
}

/**
 * Authored aerodynamic tables and stability/control derivatives view.
 * Explicitly separated from the geometric/visual preview (`AircraftGeometryPreview`).
 */
export function AeroTablePreview({
  aerodynamics,
  onUpdateTableCell,
  onUpdateDerivative,
}: AeroTablePreviewProps) {
  const [selectedTableName, setSelectedTableName] = useState<string>(
    () => aerodynamics.tables.find(t => t.name.includes("CLwbh"))?.name ?? aerodynamics.tables[0]?.name ?? "",
  );

  const activeTable = aerodynamics.tables.find(t => t.name === selectedTableName) ?? aerodynamics.tables[0];

  return (
    <section className="ab-section" data-aero-kind={aerodynamics.kind}>
      <div className="ab-section__header">
        <div>
          <h3 className="ab-section__title">Authored Aerodynamic Data</h3>
          <p className="ab-hint">
            JSBSim aerodynamic lookup tables and stability derivatives. Independent of geometry preview and visual meshes.
          </p>
        </div>
        <div className="ab-badge ab-badge--info">
          Alpha limits: [{aerodynamics.alphaLimits.min}, {aerodynamics.alphaLimits.max}] {aerodynamics.alphaLimits.unit}
        </div>
      </div>

      {activeTable ? (
        <div className="ab-aero-panel">
          <label className="ab-inline-field">
            <span>Aerodynamic table</span>
            <select
              aria-label="Select aerodynamic table"
              value={activeTable.name}
              onChange={event => setSelectedTableName(event.target.value)}
            >
              {aerodynamics.tables.map(table => (
                <option key={table.name} value={table.name}>
                  {table.axis} · {table.name} ({table.description})
                </option>
              ))}
            </select>
          </label>

          <AeroCurveChart table={activeTable} />

          <div className="ab-table-wrap">
            <table className="ab-table">
              <thead>
                <tr>
                  <th>{activeTable.rowVar.property} ({activeTable.rowVar.unit})</th>
                  {activeTable.colHeaders.length > 0
                    ? activeTable.colHeaders.map((header, idx) => (
                      <th key={idx}>
                        {activeTable.colVar?.property ?? "col"} = {header}
                      </th>
                    ))
                    : <th>Coefficient</th>}
                </tr>
              </thead>
              <tbody>
                {activeTable.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    <td><code>{row.rowKey.toFixed(4)}</code></td>
                    {row.values.map((val, colIndex) => (
                      <td key={colIndex}>
                        {onUpdateTableCell ? (
                          <input
                            className="ab-cell-input"
                            type="number"
                            step="0.001"
                            aria-label={`${activeTable.name} row ${rowIndex} col ${colIndex}`}
                            value={val}
                            onChange={event => onUpdateTableCell(activeTable.name, rowIndex, colIndex, Number(event.target.value))}
                          />
                        ) : (
                          <code>{val.toFixed(4)}</code>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      <div className="ab-derivs">
        <h4 className="ab-subtitle">Stability &amp; Control Derivatives</h4>
        <div className="ab-table-wrap">
          <table className="ab-table">
            <thead>
              <tr>
                <th>Axis</th>
                <th>Coefficient</th>
                <th>Value</th>
                <th>Unit</th>
              </tr>
            </thead>
            <tbody>
              {aerodynamics.derivatives.map(deriv => (
                <tr key={deriv.name}>
                  <td>{deriv.axis}</td>
                  <td>
                    <code>{deriv.name}</code>
                    <div className="ab-hint">{deriv.description}</div>
                  </td>
                  <td>
                    {onUpdateDerivative ? (
                      <input
                        className="ab-cell-input"
                        type="number"
                        step="0.001"
                        aria-label={`Derivative ${deriv.name}`}
                        value={deriv.value}
                        onChange={event => onUpdateDerivative(deriv.name, Number(event.target.value))}
                      />
                    ) : (
                      <code>{deriv.value}</code>
                    )}
                  </td>
                  <td><code>{deriv.unit}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
