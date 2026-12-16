import { getModHealth, subscribeModHealth } from "../mods/modHealth";
import { useMemo, useSyncExternalStore } from "react";
import { RotateCcw } from "lucide-react";
import type { AircraftId } from "@0sfs/aircraft/aircraftIds";
import {
  getFlightControllerParameters,
  resetFlightControllerParameters,
  setFlightControllerParameter,
  subscribeFlightControllerParameters,
  type FlightControllerParameterEntry,
} from "../mods/wasmModRuntime";

function formatStepValue(value: number, step: number): string {
  const decimals = step >= 1 ? 0 : Math.min(4, Math.max(1, Math.ceil(-Math.log10(step))));
  return value.toFixed(decimals);
}

export function FlightControllerTab({ aircraftId }: { aircraftId: AircraftId }) {
  const health = useSyncExternalStore(subscribeModHealth, () => getModHealth(aircraftId));
  const banner = health.length === 0
    ? <p className="flight-panel__hint" role="status">No active module faults reported</p>
    : <div className="flight-panel__health">
        {health.map(row => (
          <section key={row.modId + "/" + row.code} className={"flight-panel__fault is-" + row.severity}>
            <div role={row.severity === "error" ? "alert" : "status"}>
              <strong>{row.severity === "warn" ? "Warning" : row.severity === "error" ? "Error" : "Info"}</strong>
              {" · "}{row.code}
              <div>{row.message}</div>
            </div>
            <small>{row.modId} · {row.durationSec.toFixed(1)} s</small>
            {Object.keys(row.detail).length > 0 && (
              <dl>
                {Object.entries(row.detail).map(([key, value]) => (
                  <div key={key}>
                    <dt title={key}>{key.split("/").pop()}</dt>
                    <dd>{Number(value.toPrecision(4))}</dd>
                  </div>
                ))}
              </dl>
            )}
          </section>
        ))}
      </div>;
  const params = useSyncExternalStore(
    subscribeFlightControllerParameters,
    () => getFlightControllerParameters(aircraftId),
    () => getFlightControllerParameters(aircraftId),
  );

  const sections = useMemo(() => {
    const groups = new Map<string, FlightControllerParameterEntry[]>();
    for (const param of params) {
      const key = param.section?.trim() || "Parameters";
      const list = groups.get(key) ?? [];
      list.push(param);
      groups.set(key, list);
    }
    return [...groups.entries()];
  }, [params]);

  const modifiedCount = useMemo(
    () => params.filter(param => Math.abs(param.value - param.default) > param.step * 0.01).length,
    [params],
  );

  if (params.length === 0) {
    return (
      <div className="flight-panel__content">
        {banner}
        <p className="flight-panel__hint">
          The active aircraft does not expose tunable flight controller parameters.
        </p>
      </div>
    );
  }

  return (
    <div className="flight-panel__content">
      {banner}
      <div className="flight-panel__fc-toolbar">
        <p className="flight-panel__hint">
          Live parameters read by the active flight controller. Changes take effect immediately.
        </p>
        <button
          type="button"
          className="flight-panel__command"
          disabled={modifiedCount === 0}
          onClick={() => resetFlightControllerParameters(aircraftId)}
        >
          <RotateCcw size={13} aria-hidden="true" />
          <span>Reset defaults{modifiedCount > 0 ? ` (${modifiedCount})` : ""}</span>
        </button>
      </div>

      {sections.map(([sectionTitle, items]) => (
        <fieldset key={sectionTitle} className="flight-panel__fieldset">
          <legend>{sectionTitle}</legend>
          {items.map(param => {
            const isModified = Math.abs(param.value - param.default) > param.step * 0.01;
            const formatted = formatStepValue(param.value, param.step);
            return (
              <div key={param.property} className="flight-panel__fc-param">
                <div className="flight-panel__fc-param-head">
                  <label className="flight-panel__fc-param-label" htmlFor={`fc-${param.property}`}>
                    {param.label}
                  </label>
                  <div className="flight-panel__fc-param-value">
                    <input
                      type="number"
                      className="flight-panel__fc-number"
                      min={param.min}
                      max={param.max}
                      step={param.step}
                      value={formatted}
                      aria-label={`${param.label}${param.unit ? ` (${param.unit})` : ""}`}
                      onChange={event => {
                        const next = Number(event.target.value);
                        if (Number.isFinite(next)) {
                          setFlightControllerParameter(aircraftId, param.property, next);
                        }
                      }}
                    />
                    {param.unit && <span className="flight-panel__fc-unit">{param.unit}</span>}
                    {isModified && (
                      <button
                        type="button"
                        className="flight-panel__fc-reset"
                        title={`Reset ${param.label} to ${formatStepValue(param.default, param.step)}${param.unit ? ` ${param.unit}` : ""}`}
                        aria-label={`Reset ${param.label} to default`}
                        onClick={() => setFlightControllerParameter(aircraftId, param.property, param.default)}
                      >
                        <RotateCcw size={12} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
                <input
                  id={`fc-${param.property}`}
                  type="range"
                  className="flight-panel__fc-range"
                  min={param.min}
                  max={param.max}
                  step={param.step}
                  value={param.value}
                  onChange={event => {
                    const next = Number(event.target.value);
                    if (Number.isFinite(next)) {
                      setFlightControllerParameter(aircraftId, param.property, next);
                    }
                  }}
                />
                {param.description && <p className="flight-panel__hint">{param.description}</p>}
              </div>
            );
          })}
        </fieldset>
      ))}
    </div>
  );
}
