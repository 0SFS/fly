/**
 * Attribution for scripts/profile-flight.mjs: what the frame's work is made of, beyond the profiler's section means.
 *
 * - glCallCounts: the WebGL2 calls a frame, from a wrapper installed before the app loads (--gl-counts).
 * - slowFrameComposition: which sections make the slowest frames slow, from the profiler's per-frame trace
 *   (--trace-frames).
 * - timelineSummary: the main thread's time by kind of work, from a DevTools trace (--timeline), including the work
 *   outside the profiler's sections: garbage collection, style, layout, paint, commits and tasks other than frames.
 *
 * Wrapping every GL call and tracing both slow the frame, so runs with --gl-counts or --timeline attribute work but
 * do not time it.
 */

/**
 * Installed with Page.addScriptToEvaluateOnNewDocument. Counts every WebGL2 method call, separately for the globe's
 * canvas (`.flight-app__canvas`) and any other context, such as the attitude indicator's. bufferSubData is split by
 * target, with bytes, so uniform-buffer uploads stand apart from vertex and index uploads. Frames are counted by a
 * requestAnimationFrame callback of its own.
 */
export const GL_COUNTS_SOURCE = `(() => {
  if (typeof WebGL2RenderingContext === "undefined" || self.__osfsGlCounts) return;
  const proto = WebGL2RenderingContext.prototype, UNIFORM_BUFFER = 0x8A11;
  let counts = { main: Object.create(null), other: Object.create(null) }, frames = 0;
  const bucket = gl => { const c = gl.canvas; return c && c.classList && c.classList.contains("flight-app__canvas") ? counts.main : counts.other; };
  for (const name of Object.getOwnPropertyNames(proto)) {
    const descriptor = Object.getOwnPropertyDescriptor(proto, name);
    if (!descriptor || typeof descriptor.value !== "function" || name === "constructor") continue;
    const original = descriptor.value;
    const wrapped = name === "bufferSubData" ? function (target, offset, data, srcOffset, length) {
      const into = bucket(this), key = target === UNIFORM_BUFFER ? "bufferSubData:uniform" : "bufferSubData:other";
      const size = data && data.BYTES_PER_ELEMENT ? data.BYTES_PER_ELEMENT : 1;
      const bytes = length > 0 ? length * size : (data ? data.byteLength : 0) - (srcOffset > 0 ? srcOffset * size : 0);
      into[key] = (into[key] || 0) + 1;
      into[key + " bytes"] = (into[key + " bytes"] || 0) + bytes;
      return original.apply(this, arguments);
    } : function () {
      const into = bucket(this);
      into[name] = (into[name] || 0) + 1;
      return original.apply(this, arguments);
    };
    Object.defineProperty(proto, name, { ...descriptor, value: wrapped });
  }
  const tick = () => { frames++; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  self.__osfsGlCounts = {
    read: () => JSON.stringify({ frames, main: counts.main, other: counts.other }),
    reset() { counts = { main: Object.create(null), other: Object.create(null) }; frames = 0; },
  };
})();`;

const DRAWS = new Set(["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced", "drawRangeElements"]);
const UNIFORM_SET = /^uniform(?:[1-4][fiu]v?|Matrix[234](?:x[234])?fv)$/;
const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

/** One context's counts a frame: draws, uniform* calls, uploads with bytes, and the busiest methods. */
function perFrame(counts, frames, top) {
  const each = Object.entries(counts).filter(([name]) => !name.endsWith(" bytes"));
  const sum = test => each.filter(([name]) => test(name)).reduce((total, [, count]) => total + count, 0) / frames;
  return {
    calls: round(sum(() => true), 1),
    draws: round(sum(name => DRAWS.has(name)), 1),
    uniformCalls: round(sum(name => UNIFORM_SET.test(name)), 1),
    uniformBufferUploads: round((counts["bufferSubData:uniform"] ?? 0) / frames, 1),
    uniformBufferBytes: Math.round((counts["bufferSubData:uniform bytes"] ?? 0) / frames),
    otherBufferUploads: round((counts["bufferSubData:other"] ?? 0) / frames, 1),
    otherBufferBytes: Math.round((counts["bufferSubData:other bytes"] ?? 0) / frames),
    uniformBufferBinds: round(((counts.bindBufferBase ?? 0) + (counts.bindBufferRange ?? 0)) / frames, 1),
    programs: round((counts.useProgram ?? 0) / frames, 1),
    textureBinds: round((counts.bindTexture ?? 0) / frames, 1),
    busiest: each.sort((a, b) => b[1] - a[1]).slice(0, top).map(([name, count]) => ({ name, perFrame: round(count / frames, 1) })),
  };
}

/** The wrapper's raw counts as calls a frame, for the globe's canvas and for the other contexts. */
export function glCallCounts(raw, { top = 12 } = {}) {
  const { frames, main, other } = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!(frames > 0)) return { frames: 0 };
  return { frames, globe: perFrame(main, frames, top), otherContexts: perFrame(other, frames, top) };
}

const TOP_LEVEL = name => !name.includes("/") && !name.startsWith("gpu");

/**
 * Which sections make the slowest frames slow. Frames are ranked by their top-level sections added up (GPU timer
 * sections left out); for the slowest `share` of them, each section's mean is set beside its mean over all frames.
 * The rows are ordered by how much each section adds in the slow frames.
 */
export function slowFrameComposition(frames, { share = 0.05, rows = 12 } = {}) {
  if (!frames?.length) return null;
  const busy = frame => Object.entries(frame.sections).reduce((total, [name, ms]) => total + (TOP_LEVEL(name) ? ms : 0), 0);
  const ranked = frames.map(frame => ({ frame, busy: busy(frame) })).sort((a, b) => b.busy - a.busy);
  const slow = ranked.slice(0, Math.max(1, Math.round(frames.length * share)));
  const names = new Set(frames.flatMap(frame => Object.keys(frame.sections)));
  const mean = (list, name) => list.reduce((total, { frame }) => total + (frame.sections[name] ?? 0), 0) / list.length;
  const sections = [...names].map(name => {
    const all = mean(ranked, name), slowMean = mean(slow, name);
    return { section: name, meanMs: round(all, 3), slowMeanMs: round(slowMean, 3), addedMs: round(slowMean - all, 3) };
  }).sort((a, b) => b.addedMs - a.addedMs).slice(0, rows);
  const meanBusy = ranked.reduce((total, item) => total + item.busy, 0) / ranked.length;
  const intervals = frames.map(frame => frame.intervalMs).filter(Number.isFinite).sort((a, b) => a - b);
  return {
    frames: frames.length, slowFrames: slow.length,
    busyMeanMs: round(meanBusy, 3), slowBusyMeanMs: round(slow.reduce((total, item) => total + item.busy, 0) / slow.length, 3),
    busyP95Ms: round(ranked[Math.min(ranked.length - 1, Math.floor(ranked.length * 0.05))].busy, 3),
    intervalP95Ms: intervals.length ? round(intervals[Math.min(intervals.length - 1, Math.floor(intervals.length * 0.95))], 3) : null,
    sections,
  };
}

/** The kind of main-thread work a DevTools trace event is, for its own (self) time. */
export function timelineKind(name) {
  if (/^(?:MinorGC|MajorGC|V8\.GC|BlinkGC|CppGC|V8\.Heap|ThreadState::)/.test(name)) return "garbage collection";
  if (/^(?:UpdateLayoutTree|RecalculateStyles|ParseAuthorStyleSheet)$/.test(name)) return "style";
  if (/^(?:Layout|UpdateLayout)$/.test(name)) return "layout";
  if (/^(?:Paint|PrePaint|Layerize|Commit|UpdateLayer|UpdateLayerTree|CompositeLayers|PaintImage|Decode Image|ImageDecodeTask)$/.test(name)) return "paint and commit";
  if (/^(?:v8\.compile|V8\.Compile|v8\.parse|V8\.Parse|CompileScript|CompileCode|v8\.produceCache|v8\.deserializeOnBackground)/.test(name)) return "compile";
  if (/^(?:FunctionCall|EvaluateScript|FireAnimationFrame|TimerFire|EventDispatch|RunMicrotasks|v8\.run|v8\.callFunction|V8\.Execute|HandlePostMessage|FireIdleCallback|XHRReadyStateChange|v8\.execute)/.test(name)) return "script";
  return "other";
}

/**
 * The renderer main thread's time by kind of work, per animation frame. Picks the CrRendererMain thread with the
 * most animation frames, nests its complete (X) and begin/end (B/E) events by time, and gives each event its self
 * time. Style and layout inside an animation-frame callback are forced by script and reported apart.
 */
export function timelineSummary(traceEvents) {
  const events = Array.isArray(traceEvents) ? traceEvents : traceEvents?.traceEvents ?? [];
  const mainThreads = new Set(events.filter(event => event.ph === "M" && event.name === "thread_name" && event.args?.name === "CrRendererMain")
    .map(event => `${event.pid}:${event.tid}`));
  const frameCounts = new Map();
  for (const event of events) {
    const key = `${event.pid}:${event.tid}`;
    if (event.name === "FireAnimationFrame" && mainThreads.has(key)) frameCounts.set(key, (frameCounts.get(key) ?? 0) + 1);
  }
  const thread = [...frameCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!thread) return null;
  // Intervals from complete events and begin/end pairs, on this thread only.
  const intervals = [], open = [];
  for (const event of events) {
    if (`${event.pid}:${event.tid}` !== thread || typeof event.ts !== "number") continue;
    if (event.ph === "X" && event.dur > 0) intervals.push({ name: event.name, start: event.ts, end: event.ts + event.dur });
    else if (event.ph === "B") open.push(event);
    else if (event.ph === "E") {
      const begin = open.pop();
      if (begin && event.ts > begin.ts) intervals.push({ name: begin.name, start: begin.ts, end: event.ts });
    }
  }
  // Longer first at equal starts, so a parent precedes its children.
  intervals.sort((a, b) => a.start - b.start || b.end - a.end);
  const isTask = name => name === "RunTask" || name === "ThreadControllerImpl::RunTask";
  const nodes = [], stack = [];
  for (const interval of intervals) {
    while (stack.length && stack.at(-1).end <= interval.start) stack.pop();
    const parent = stack.at(-1) ?? null;
    // A child that overruns its parent is clipped to it.
    const node = { name: interval.name, start: interval.start, end: parent ? Math.min(interval.end, parent.end) : interval.end,
      children: 0, parent, inFrame: (parent?.inFrame ?? false) || interval.name === "FireAnimationFrame", hasFrame: false };
    node.root = parent ? parent.root : node;
    if (node.name === "FireAnimationFrame") node.root.hasFrame = true;
    if (parent) parent.children += node.end - node.start;
    stack.push(node);
    nodes.push(node);
  }
  const self = new Map(), forced = new Map();
  let busy = 0, frameTasks = 0, otherTasks = 0, otherTaskTime = 0, first = Infinity, last = -Infinity;
  for (const node of nodes) {
    const own = Math.max(0, node.end - node.start - node.children);
    const kind = isTask(node.name) ? "task overhead" : timelineKind(node.name);
    self.set(kind, (self.get(kind) ?? 0) + own);
    if (node.inFrame && (kind === "style" || kind === "layout")) forced.set(kind, (forced.get(kind) ?? 0) + own);
    if (node.parent) continue;
    busy += node.end - node.start;
    first = Math.min(first, node.start); last = Math.max(last, node.end);
    if (node.hasFrame) frameTasks++;
    else { otherTasks++; otherTaskTime += node.end - node.start; }
  }
  const frames = frameCounts.get(thread);
  const seconds = (last - first) / 1e6;
  const perFrameMs = microseconds => round(microseconds / 1000 / frames, 3);
  return {
    frames, seconds: round(seconds, 3),
    busyMsPerFrame: perFrameMs(busy), busyShare: seconds > 0 ? round(busy / 1e6 / seconds, 3) : null,
    frameTasks, otherTasks, otherTaskMsPerFrame: perFrameMs(otherTaskTime),
    selfMsPerFrame: Object.fromEntries([...self.entries()].sort((a, b) => b[1] - a[1]).map(([kind, time]) => [kind, perFrameMs(time)])),
    forcedInFrameMsPerFrame: Object.fromEntries([...forced.entries()].map(([kind, time]) => [kind, perFrameMs(time)])),
  };
}
