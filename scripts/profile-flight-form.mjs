/** Build the local, self-contained form used to configure a profile-flight CLI run. */
export function flightProfileForm(toArgs) {
  if (typeof toArgs !== "function") throw new TypeError("flightProfileForm requires a toArgs function.");
  const serializedToArgs = toArgs.toString().replace(/<\/script/gi, "<\\/script");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Flight profile settings</title>
<style>
:root{color-scheme:light dark;font:16px/1.5 system-ui,sans-serif;--line:color-mix(in srgb,CanvasText 22%,Canvas);--muted:color-mix(in srgb,CanvasText 70%,Canvas);--accent:LinkText}
*{box-sizing:border-box}body{max-width:48rem;margin:0 auto;padding:clamp(1rem,4vw,2rem)}h1{font-size:1.6rem;line-height:1.2;margin:0 0 .5rem}p{margin:.5rem 0 1rem}.intro{color:var(--muted)}form{display:grid;gap:1rem}fieldset{border:1px solid var(--line);border-radius:.7rem;padding:1rem;min-width:0}legend{font-weight:700;padding:0 .3rem}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr));gap:1rem}.field{display:grid;align-content:start;gap:.35rem;min-width:0}label,.label{font-weight:650}select,input[type=number]{font:inherit;color:CanvasText;background:Canvas;border:1px solid var(--line);border-radius:.4rem;min-height:2.7rem;padding:.45rem .6rem;width:100%}input[type=checkbox]{width:1.2rem;height:1.2rem;accent-color:var(--accent)}.check{display:flex;align-items:center;gap:.6rem;min-height:2.7rem}.help{font-size:.9rem;color:var(--muted);margin:0}output{display:block;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;border:1px solid var(--line);border-radius:.45rem;padding:.75rem;background:color-mix(in srgb,CanvasText 5%,Canvas);font: .9rem/1.45 ui-monospace,monospace;min-height:3rem}.error{color:light-dark(#a11212,#ff9c9c);min-height:1.5em;margin:0}.actions{display:flex;flex-wrap:wrap;gap:.75rem}button{font:inherit;font-weight:650;min-height:2.7rem;padding:.45rem 1rem;border:1px solid var(--line);border-radius:.45rem;background:Canvas;color:CanvasText;cursor:pointer}button[type=submit]{background:var(--accent);color:Canvas;border-color:var(--accent)}button:focus-visible,select:focus-visible,input:focus-visible{outline:3px solid var(--accent);outline-offset:2px}:disabled{opacity:.6} .note{border-left:.25rem solid var(--line);padding:.1rem 0 .1rem .8rem;color:var(--muted);margin:0}
body{padding:clamp(.8rem,2vw,1.5rem)}h2{font-size:1rem;margin:0 0 .5rem}
.error:empty{display:none}.error:not(:empty){margin-top:.5rem}
.help{font-size:.82rem}.grid{gap:.8rem 1.1rem}
select{min-width:0}.intro{font-size:.94rem}
</style>
</head>
<body>
<main>
<h1>Flight profile</h1>
<p class="intro">This window closes before the flight contacts map providers. The terminal shows where to open the report in <code>build/profile-flight</code>.</p>
<form id="profile-form" novalidate>
<fieldset><legend>Profile settings</legend>
<div class="grid">
<div class="field"><label for="run">Globe / attitude indicator</label><select id="run" name="run"><option value="webgpu-webgpu" selected>WebGPU / WebGPU</option><option value="webgpu-canvas2d">WebGPU / Canvas 2D</option><option value="webgl2-canvas2d">WebGL2 / Canvas 2D</option><option value="webgl2-webgl2">WebGL2 / WebGL2</option><option value="all">All four combinations</option></select></div>
<div class="field"><label for="terrain">Map and elevation</label><select id="terrain" name="terrain"><option value="default" selected>Flight defaults</option><option value="mapterhorn">USGS + Mapterhorn</option><option value="aws">USGS + AWS Terrarium</option></select></div>
<div class="field"><label for="seconds">Recording time (s)</label><input id="seconds" name="seconds" type="number" min="1" max="180" step="1" value="10" required></div>
<div class="field"><label for="settle">Settling time (s)</label><input id="settle" name="settle" type="number" min="0" max="60" step="1" value="5" required></div>
<div class="field"><label for="reuse">Recent elevation grids</label><input id="reuse" name="reuse" type="number" min="0" max="100000" step="1" value="0" required aria-describedby="reuse-help"><p class="help" id="reuse-help"></p></div>
<div class="field"><span class="label">Options</span><label class="check" for="headed"><input id="headed" name="headed" type="checkbox"> Show browser window</label>
<label class="check" for="mapDetails"><input id="mapDetails" name="mapDetails" type="checkbox"> Map details (adds overhead)</label></div>
</div>
</fieldset>
<section aria-labelledby="preview-title"><h2 id="preview-title">Command preview</h2><output id="preview" aria-live="polite" aria-atomic="true"></output><p class="error" id="error" role="alert"></p></section>
<div class="actions"><button type="submit">Start profiling</button><button type="button" id="cancel">Cancel</button></div>
</form>
</main>
<script>
const toArgs = (${serializedToArgs});
const form = document.querySelector("#profile-form");
const preview = document.querySelector("#preview");
const error = document.querySelector("#error");
const terrain = document.querySelector("#terrain");
const reuse = document.querySelector("#reuse");
const reuseHelp = document.querySelector("#reuse-help");
function readChoice() {
  return {
    run: document.querySelector("#run").value,
    seconds: document.querySelector("#seconds").valueAsNumber,
    settle: document.querySelector("#settle").valueAsNumber,
    terrain: terrain.value,
    reuse: reuse.disabled ? 0 : reuse.valueAsNumber,
    headed: document.querySelector("#headed").checked,
    mapDetails: document.querySelector("#mapDetails").checked,
  };
}
function updateReuseState() {
  const disabled = terrain.value === "default";
  reuse.disabled = disabled;
  reuseHelp.textContent = disabled ? "Select a USGS map to test grid reuse." : "Zero turns reuse off. Try 512 to compare.";
}
function updatePreview() {
  error.textContent = "";
  try {
    const args = toArgs(readChoice());
    if (!Array.isArray(args) || args.some(arg => typeof arg !== "string")) throw new Error("Invalid CLI arguments.");
    preview.textContent = "node scripts/profile-flight.mjs " + args.join(" ");
    return args;
  } catch (reason) {
    preview.textContent = "Command unavailable until the settings are valid.";
    error.textContent = reason instanceof Error ? reason.message : String(reason);
    return null;
  }
}
form.addEventListener("input", () => { updateReuseState(); updatePreview(); });
form.addEventListener("change", () => { updateReuseState(); updatePreview(); });
form.addEventListener("submit", event => {
  event.preventDefault();
  const args = updatePreview();
  if (args) window.flightProfileChoice = readChoice();
});
document.querySelector("#cancel").addEventListener("click", () => { window.flightProfileChoice = false; });
updateReuseState();
updatePreview();
</script>
</body>
</html>`;
}
