import { agentBridgeMain } from "foss-earth/agent-bridge";

process.exitCode = await agentBridgeMain(process.argv.slice(2), process.env, process.cwd(), undefined, { defaultPort: 7470, appName: "0SFS" });
