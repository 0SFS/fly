import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openChrome } from "./headless-chrome.mjs";
import { flightProfileForm } from "./profile-flight-form.mjs";
import { prepareFlightProfileOutput } from "./profile-flight-options.mjs";

// This function also runs in the form, where its output is the exact CLI
// preview. Node always reconstructs the arguments from typed choices.
export function flightProfileArguments({ run, seconds, settle, terrain, reuse, headed, mapDetails = false }) {
  const runs = ["webgpu-webgpu", "webgpu-canvas2d", "webgl2-canvas2d", "webgl2-webgl2"];
  if (run !== "all" && !runs.includes(run)) throw new Error("Choose a renderer.");
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 180) throw new Error("Record 1 to 180 whole seconds.");
  if (!Number.isInteger(settle) || settle < 0 || settle > 60) throw new Error("Allow 0 to 60 whole seconds to settle.");
  if (!["default", "mapterhorn", "aws"].includes(terrain)) throw new Error("Choose a map source.");
  if (!Number.isInteger(reuse) || reuse < 0 || reuse > 100000) throw new Error("Choose 0 to 100,000 recent elevation grids.");
  if (typeof headed !== "boolean") throw new Error("Choose whether to show Chrome.");
  if (typeof mapDetails !== "boolean") throw new Error("Choose whether to record map details.");
  const args = ["--runs=" + (run === "all" ? runs.join(",") : run), "--seconds=" + seconds, "--settle=" + settle];
  if (terrain !== "default") args.push("--set=map.source.basemap=usgs-imagery",
    "--set=map.source.elevation=" + (terrain === "aws" ? "aws-terrarium" : terrain), "--set=map.loader.reuseEntries=" + reuse);
  if (headed) args.push("--headed");
  if (mapDetails) args.push("--map-details");
  return args;
}

/** The page only returns data through an inherited Chrome pipe. There is no
 * web endpoint, arbitrary command text, or user-supplied file path. */
export async function chooseFlightProfile(root, open = openChrome) {
  const directory = await prepareFlightProfileOutput(root, path.join(root, "build", "profile-flight", "setup-" + randomUUID()));
  let chrome, stopped = false;
  const stop = () => { stopped = true; };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    chrome = await open(directory, undefined, ["--window-size=800,830"], { headed: true });
    const { targetInfos } = await chrome.send("Target.getTargets");
    const page = targetInfos.find(info => info.type === "page" && info.url === "about:blank");
    if (!page) throw new Error("Chrome did not open the setup page.");
    const { sessionId } = await chrome.send("Target.attachToTarget", { targetId: page.targetId, flatten: true });
    const send = (method, params = {}) => chrome.send(method, params, sessionId);
    let context;
    chrome.onEvent(message => {
      if (message.sessionId !== sessionId) return;
      if (message.method === "Runtime.executionContextCreated" && message.params.context.auxData?.isDefault) {
        context ??= message.params.context.uniqueId;
      }
      if (message.method === "Inspector.detached" || message.method === "Page.frameNavigated") stop();
    });
    await send("Runtime.enable");
    await send("Page.enable");
    const { frameTree } = await send("Page.getFrameTree");
    if (!context || frameTree.frame.url !== "about:blank") throw new Error("Chrome setup page changed.");
    await send("Page.setDocumentContent", { frameId: frameTree.frame.id, html: flightProfileForm(flightProfileArguments) });
    while (!stopped) {
      // Pin the original context. Navigating this tab cannot submit a run.
      const { result, exceptionDetails } = await send("Runtime.evaluate", {
        expression: "window.flightProfileChoice ?? null", uniqueContextId: context, returnByValue: true,
      });
      if (exceptionDetails) throw new Error("Unable to read the flight profile choices.");
      if (stopped || result.value === false) return null;
      if (result.value != null) return flightProfileArguments(result.value);
      await delay(200);
    }
    return null;
  } catch (error) {
    if (stopped || /Chrome (?:exited|is closed)|Session with given id not found/.test(error.message)) return null;
    throw error;
  } finally {
    try { await chrome?.close(); }
    finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      await rm(directory, { recursive: true, force: true });
    }
  }
}
