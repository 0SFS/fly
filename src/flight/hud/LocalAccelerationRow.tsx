import { HelpTip } from "foss-earth/shell";
import {
  buildLocalAccelerationViewModel,
  type LocalAccelerationReading,
} from "@0sfs/g-forces/localAcceleration";

export interface LocalAccelerationRowProps {
  /** Latest CG local-acceleration reading from an accepted physics step, or null/undefined when unavailable. */
  reading?: LocalAccelerationReading | null;
  /** Decimal digits for formatted `g` values (default `2`). */
  digits?: number;
}

/**
 * Read-only G-forces tab row showing CG earth-relative net acceleration:
 * signed Vertical (positive up) and unsigned Horizontal magnitude.
 *
 * Unavailable data renders as `"—"` (`data-available="false"`), keeping missing
 * telemetry distinct from a valid zero reading (`"+0.00 g"` / `"0.00 g"`).
 * The HUD Pilot G indicator, vision dimming, and pass-out remain on the
 * existing seat-sensor signal.
 */
export function LocalAccelerationRow({ reading, digits = 2 }: LocalAccelerationRowProps) {
  const view = buildLocalAccelerationViewModel(reading, digits);

  return (
    <fieldset
      className="flight-panel__fieldset"
      data-local-acceleration-row=""
      data-available={view.available ? "true" : "false"}
      data-unavailable-reason={view.unavailableReason ?? undefined}
    >
      <legend>Local acceleration</legend>
      <div className="flight-panel__row">
        <div className="flight-panel__metrics" role="group" aria-label="CG local acceleration">
          <div className="flight-panel__metric" data-local-acceleration-metric="vertical">
            <span>Vertical</span>
            <strong data-value="vertical">{view.verticalText}</strong>
          </div>
          <div className="flight-panel__metric" data-local-acceleration-metric="horizontal">
            <span>Horizontal</span>
            <strong data-value="horizontal">{view.horizontalText}</strong>
          </div>
        </div>
        <HelpTip label="Explain local acceleration">
          <p>
            Read-only earth-relative net acceleration at the centre of gravity, after local gravity.
            Level steady flight reads +0.00 g vertical and 0.00 g horizontal.
          </p>
          <p>
            Vertical is signed (positive up, negative down). Horizontal is the unsigned lateral and
            longitudinal magnitude (about 1.73 g in a level 60° banked turn at 2 g normal).
          </p>
          <p>
            Shows — when physics telemetry is unavailable rather than zero. The HUD Pilot G indicator,
            vision dimming, and pass-out stay on the pilot seat load sensor.
          </p>
        </HelpTip>
      </div>
    </fieldset>
  );
}
