// Serialized into the page by profile-flight.mjs. Read only after the measured
// window closes. A route's accepted physics time can differ from wall time.
export function sessionMeasurements(page, route, startMs, endMs) {
  const streams = page.osfsFrameProfile?.session?.streams;
  const origin = page.performance.timeOrigin;
  const routeStart = route?.startedAtEpochMs;
  const start = route ? (routeStart == null ? null : routeStart - origin) : startMs;
  const end = route?.completedAtEpochMs == null ? endMs : route.completedAtEpochMs - origin;
  const durationMs = Number.isFinite(start) && end > start ? end - start : null;
  const loading = page.osfsLoadingDiagnostics?.();
  const resources = {};
  for (const kind of ["cpu", "gpu", "ram", "vram", "network"]) {
    const stream = streams?.stream(kind);
    if (!stream || !durationMs) continue;
    // Only complete bins. Never prorate a bin that included setup or teardown.
    const indices = Array.from(stream.ends.keys()).filter(i =>
      stream.lengths[i] > 0 && stream.ends[i] - stream.lengths[i] >= start && stream.ends[i] <= end);
    const coveredMs = indices.reduce((sum, i) => sum + stream.lengths[i], 0);
    const stats = values => {
      const sorted = indices.map(i => values[i]).sort((a, b) => a - b);
      return {
        mean: indices.reduce((sum, i) => sum + values[i] * stream.lengths[i], 0) / coveredMs,
        p95: sorted[Math.ceil(sorted.length * .95) - 1],
        peak: sorted.at(-1),
      };
    };
    // The stream exposes availability and notes for its latest bin only.
    const status = stream.unavailable ? "unavailable" : !indices.length ? "no complete samples"
      : !stream.layers.length ? "no recorded owners" : stream.notes.length || streams.problem() ? "partial" : "recorded";
    const row = { status, samples: indices.length, coveredMs };
    if (status === "recorded" || status === "partial") {
      const totals = new Float64Array(stream.ends.length);
      row.owners = stream.layers.map(({ owner, values }) => {
        for (const i of indices) totals[i] += values[i];
        return { owner, ...stats(values) };
      }).sort((a, b) => b.mean - a.mean);
      Object.assign(row, stats(totals));
    }
    resources[kind] = row;
  }
  return {
    durationMs, resources,
    loadingMs: loading?.outcome === "ready" ? loading.elapsedMs : null,
    contentMs: page.performance.getEntriesByName("boot:content", "mark")[0]?.startTime ?? null,
  };
}

// Runs in the page and again on import. Exclude tile IDs, positions, provider
// URLs, event details and the renderer's placeholder byte count.
export function mapMeasurements(snapshot) {
  const pick = (source, fields) => {
    if (!source || typeof source !== "object") return null;
    const values = fields.map(key => [key, Number.isSafeInteger(source[key]) && source[key] >= 0 ? source[key] : null]);
    return values.some(([, value]) => value !== null) ? Object.fromEntries(values) : null;
  };
  const resources = pick(snapshot?.resources, ["adoptedTiles", "cachedTiles", "pendingTiles", "activeDemRequests", "queuedDemRequests",
    "meshBytes", "textureBytes", "retainedDemBytes", "decodedDemBytes", "encodedDemBytes", "decodedDemTiles", "redecodedDemTiles", "reusedDemGrids"]);
  const modelQueues = pick(snapshot?.modelQueues, ["queued", "downloading", "parsing", "waitingToParse", "preparingChildren",
    "cachedTiles", "visibleTiles", "peakWaitingToParse", "samples"]);
  return resources || modelQueues ? { resources, modelQueues } : null;
}

const units = { cpu: "ms/s", gpu: "ms/s", ram: "B", vram: "B", network: "B/s" };
const number = n => Number.isFinite(n) && n >= 0 ? n : null;
const label = s => typeof s === "string" && /^[\w /().+-]{1,100}$/.test(s) && !s.includes("//") ? s : "other";
const timing = row => ({
  meanMs: number(row?.meanMs), p50Ms: number(row?.p50Ms), p95Ms: number(row?.p95Ms),
  p99Ms: number(row?.p99Ms), maxMs: number(row?.maxMs),
});
const stats = row => ({ mean: number(row?.mean), p95: number(row?.p95), peak: number(row?.peak) });

// Strict projection for both saved reports and live runs. No settings,
// exceptions, URLs, page context, operation descriptions or trace payloads.
export function flightProfileReport(input) {
  if (!input?.runs || typeof input.runs !== "object" || Array.isArray(input.runs)) throw new Error("Expected a flight report with runs.");
  const names = new Set();
  const runs = Object.fromEntries(Object.entries(input.runs).map(([name, run]) => {
    const { summary, resources } = run;
    if (!summary?.frame || !Array.isArray(summary.sections)) throw new Error("Expected a frame summary for each run.");
    const frames = number(summary.frames);
    const frame = timing(frames ? summary.frame : null);
    let title = label(name);
    for (let i = 2; names.has(title); i++) title = label(name).slice(0, 90) + " (" + i + ")";
    names.add(title);
    return [title, {
      durationMs: number(run.durationMs), loadingMs: number(run.loadingMs), contentMs: number(run.contentMs),
      map: mapMeasurements(run.map),
      summary: {
        frames, frame, coveredMs: frame.meanMs === null ? null : frames * frame.meanMs,
        sections: summary.sections.map(s => ({ section: label(s.section), activeFrames: number(s.activeFrames), ...timing(s) })),
      },
      resources: Object.fromEntries(Object.entries(units).map(([kind, unit]) => {
        const row = resources?.[kind];
        const status = ["recorded", "partial", "unavailable", "no complete samples", "no recorded owners"].includes(row?.status)
          ? row.status : "not captured";
        const measured = status === "recorded" || status === "partial" ? row : null;
        return [kind, { unit, status, samples: number(row?.samples), coveredMs: number(row?.coveredMs), ...stats(measured),
          owners: (measured?.owners ?? []).map(o => ({ owner: label(o.owner), ...stats(o) })) }];
      })),
    }];
  }));
  return { version: 1, route: input.route ? label(input.route) : null,
    headed: typeof input.headed === "boolean" ? input.headed : null, cpuThrottle: number(input.cpuThrottle),
    attributionOnly: Boolean(input.attributionOnly || input.timeline || input.glCounts || input.mapDetails),
    failed: Boolean(input.failed || input.error || input.interrupted), runs };
}

const esc = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = n => n == null ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const bytes = n => {
  if (n == null) return "—";
  const abs = Math.abs(n);
  const divisor = abs >= 1024 ** 2 ? 1024 ** 2 : abs >= 1024 ? 1024 : 1;
  const unit = divisor === 1024 ** 2 ? "MiB" : divisor === 1024 ? "KiB" : "B";
  return `${fmt(n / divisor)} ${unit}`;
};
const resourceValue = (row, value) => value == null ? "—" : row.unit === "B" ? bytes(value) : row.unit === "B/s" ? `${bytes(value)}/s` : fmt(value);
const table = (headers, rows, className = "") => `<div class="table-scroll" role="region" tabindex="0" aria-label="${esc(headers[0] ?? "Measurements")} table"><table class="${className}"><thead><tr>${headers.map(h => `<th scope="col">${esc(h)}</th>`).join("")}</tr></thead>
<tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
const timingRow = (name, n, t) => [name, ...[n, t.meanMs, t.p50Ms, t.p95Ms, t.p99Ms, t.maxMs].map(fmt)];
const coverage = (ms, duration) => ms == null || !duration ? fmt(ms)
  : `<meter aria-label="Window covered" min="0" max="${duration}" value="${Math.min(ms, duration)}"></meter> ${fmt(ms)}`;
const resourceRow = (name, row, unit) => [esc(name), ...[row.mean, row.p95, row.peak].map(value => resourceValue({ ...row, unit }, value))];

function mapDetails({ resources, modelQueues }) {
  const groups = [];
  if (resources) {
    const r = resources;
    groups.push(table(["2D terrain", "Last sample"], [
      ["Adopted / cached / pending tiles", [r.adoptedTiles, r.cachedTiles, r.pendingTiles].map(fmt).join(" / ")],
      ["Active / queued elevation requests", [r.activeDemRequests, r.queuedDemRequests].map(fmt).join(" / ")],
      ["Mesh / texture estimates", [r.meshBytes, r.textureBytes].map(bytes).join(" / ")],
      ["Terrain height buffers", bytes(r.retainedDemBytes)],
      ["Loader decoded / encoded", [r.decodedDemBytes, r.encodedDemBytes].map(bytes).join(" / ")],
      ["Completed decodes", fmt(r.decodedDemTiles)],
      ["Of those, from kept downloads", fmt(r.redecodedDemTiles)],
      ["Decoded grids reused", fmt(r.reusedDemGrids)],
    ]), "<p>Terrain and decoded loader buffers can overlap. Resource samples are at most once per second. Decode and reuse totals include setup for this loader.</p>");
  }
  if (modelQueues) {
    const m = modelQueues;
    groups.push(table(["3D models", "Last sample"], [
      ["Visible / cached tiles", [m.visibleTiles, m.cachedTiles].map(fmt).join(" / ")],
      ["Queued / downloading", [m.queued, m.downloading].map(fmt).join(" / ")],
      ["Parsing / waiting to parse", [m.parsing, m.waitingToParse].map(fmt).join(" / ")],
      ["Preparing children", fmt(m.preparingChildren)],
      ["Peak waiting to parse", fmt(m.peakWaitingToParse)],
      ["Queue samples", fmt(m.samples)],
    ]), "<p>Peak queue depth covers the visit, including setup. The last sample shows work remaining after the flight window.</p>");
  }
  return `<details open><summary>Map loading</summary>${groups.join("")}</details>`;
}

export function flightProfileHtml(report) {
  const sections = Object.entries(report.runs).map(([name, run]) => {
    const { frames, frame, sections, coveredMs } = run.summary;
    const timings = [run.durationMs != null && fmt(run.durationMs) + " ms window",
      coveredMs != null && coverage(coveredMs, run.durationMs) + " ms of frames",
      run.loadingMs != null && fmt(run.loadingMs) + " ms loading screen",
      run.contentMs != null && fmt(run.contentMs) + " ms navigation to content"].filter(Boolean);
    const resources = Object.entries(run.resources);
    const status = row => `<span class="status status-${row.status === "recorded" ? "ok" : row.status === "partial" ? "partial" : "off"}">${esc(row.status)}</span>`;
    return `<section><h2>${esc(name)}</h2>
<p>${timings.join(" · ")}</p>
${table(["Frame timing (ms)", "Frames", "Mean", "Median", "p95", "p99", "Max"], [timingRow("Interval", frames, frame)])}
${table(["Resource", "Mean", "p95", "Peak", "Samples", "Covered", "Status"], resources.map(([kind, row]) =>
      [esc(kind.toUpperCase()) + ` <span class="unit">(${esc(row.unit)})</span>`, ...[row.mean, row.p95, row.peak].map(value => resourceValue(row, value)), fmt(row.samples), row.coveredMs == null || row.mean == null ? "—" : `${coverage(row.coveredMs, run.durationMs)} ms`, status(row)]), "resources")}
${run.map ? mapDetails(run.map) : ""}
<details><summary>Frame sections</summary>${table(["Section (ms)", "Active frames", "Mean", "Median", "p95", "p99", "Max"],
      sections.map(s => timingRow(esc(s.section), s.activeFrames, s)))}</details>
${resources.filter(([, row]) => row.owners.length).map(([kind, row]) =>
      `<details><summary>${esc(kind.toUpperCase())} owners (${esc(row.unit)})</summary>${table(["Owner", "Mean", "p95", "Peak"],
        row.owners.map(o => resourceRow(o.owner, o, row.unit)))}</details>`).join("")}</section>`;
  });
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>0SFS flight profile</title><style>
 :root{color-scheme:light dark;font:14px/1.45 system-ui;--line:color-mix(in srgb,CanvasText 18%,Canvas);--muted:color-mix(in srgb,CanvasText 68%,Canvas)}
body{max-width:68rem;margin:1.5rem auto;padding:0 1rem}section,details{border:1px solid var(--line);border-radius:.65rem;padding:.65rem;margin:.6rem 0}
h1,h2{margin:0}summary{cursor:pointer;font-weight:600}.table-scroll{max-width:100%;overflow-x:auto;margin:.35rem 0}table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
td,th{padding:.3rem .35rem;text-align:right;border-bottom:1px solid var(--line);white-space:nowrap}td:first-child,th:first-child{text-align:left}
.resources{font-size:.86rem}.resources meter{width:3.2rem}meter{vertical-align:middle}.resources td:nth-child(6){font-variant-numeric:tabular-nums}
.resources td:first-child{font-weight:650}.unit{color:var(--muted);font-weight:400}.status{display:inline-block;border-radius:1rem;padding:.05rem .45rem;background:var(--line)}.status-ok{color:light-dark(#175b2a,#a4e6b2)}.status-partial{color:light-dark(#795000,#ffd478)}.status-off{color:var(--muted)}
tr:hover{background:var(--line)}strong{color:light-dark(#a22,#faa)}@media(max-width:560px){body{margin:.75rem auto;padding:0 .65rem}.resources{min-width:610px}.table-scroll:focus{outline:2px solid LinkText;outline-offset:2px}}
</style><h1>0SFS · ${esc(report.route ?? "Flight profile")}</h1>
${report.headed == null ? "" : report.headed ? "Headed" : "Headless"}${report.cpuThrottle ? " · CPU throttle ×" + esc(report.cpuThrottle) : ""}
${report.attributionOnly ? "<strong>Attribution only. Instrumentation slows these frames.</strong>" : ""}
${report.failed ? "<strong>Run failed or interrupted. Results may be incomplete.</strong>" : ""}
${sections.join("")}
<details><summary>How to read the measurements</summary>
Frame statistics cover the profiler’s retained frames. Resource means weight each complete sample by duration.
Resource p95 ranks samples. CPU and GPU cover instrumented work only. History can be shorter than the run.
Status reflects the latest availability and warnings. A dash means missing data.</details></html>`;
}
