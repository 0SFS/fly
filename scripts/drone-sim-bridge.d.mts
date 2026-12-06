/** Types for `drone-sim-bridge.mjs`, imported by `vite.config.ts`. */
import type { Plugin } from "vite";

export const BRIDGE_PATH: string;
export const STILLS_PREFIX: string;

export function droneSimBridge(options?: { env?: Record<string, string | undefined> }): Plugin;
