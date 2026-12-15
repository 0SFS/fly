import { runAgentPeer } from "foss-earth/agent-peer";

const code = await runAgentPeer(process.argv.slice(2), { defaultLabel: "0sfs-cli", appName: "0SFS" });
if (typeof code === "number") process.exitCode = code;
