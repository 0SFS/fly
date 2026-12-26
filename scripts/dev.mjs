import { startDevServer } from "foss-earth/dev-server";
import { runningFlyUrl } from "./running-fly.mjs";

// Explicit options (including --no-gkey and --port) always go to Vite.
const existing = process.argv.length === 2 && await runningFlyUrl();
if (existing) {
  console.log(`A Fly development server is already running at ${existing}`);
  console.log("To start a second copy, choose a free port with npm run dev -- --port 7471");
} else {
  await startDevServer();
}
