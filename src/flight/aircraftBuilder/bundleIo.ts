import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import type { OsfsModManifest } from "@0sfs/mods/schema";
import type { AircraftModBundle, BundleFileContent } from "./types";

const TEXT_EXTENSIONS = new Set([".json", ".xml", ".mjs", ".js", ".ts", ".md", ".txt", ".csv", ".css", ".html"]);

function isTextFile(filePath: string): boolean {
  const base = path.basename(filePath);
  if (base === "LICENSE" || base === "NOTICE") return true;
  return TEXT_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function walkFiles(dir: string, prefix = ""): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, rel));
    } else if (entry.isFile()) {
      results.push(rel);
    }
  }
  return results.sort();
}

/**
 * Reads the real licensed 0SFS/C172 aircraft mod, its 0SFS/IO320 engine JSBSim
 * files, and the 0SFS/mod-template-aircraft scaffold directly from the sibling
 * organization checkout.
 */
export function loadWorkspaceC172TemplateBundle(
  orgRoot = path.resolve(process.cwd(), ".."),
): AircraftModBundle {
  const c172Public = path.join(orgRoot, "C172", "public");
  const io320EngineDir = path.join(orgRoot, "IO320", "public", "jsbsim-data", "engine");
  const templateRoot = path.join(orgRoot, "mod-template-aircraft");

  const manifestPath = path.join(c172Public, "0sfs-mod.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing C172 template manifest at ${manifestPath}.`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as OsfsModManifest;
  const files: Record<string, BundleFileContent> = {};

  for (const rel of walkFiles(c172Public)) {
    const full = path.join(c172Public, rel);
    files[rel] = isTextFile(rel) ? readFileSync(full, "utf8") : new Uint8Array(readFileSync(full));
  }

  for (const rel of walkFiles(io320EngineDir)) {
    const full = path.join(io320EngineDir, rel);
    files[`jsbsim-data/engine/${rel}`] = readFileSync(full, "utf8");
  }

  const scaffoldFiles: Record<string, string> = {};
  for (const scaffoldRel of ["scripts/validate-mod.mjs", "package.json", "LICENSE", "README.md"]) {
    const full = path.join(templateRoot, scaffoldRel);
    if (existsSync(full)) {
      scaffoldFiles[scaffoldRel] = readFileSync(full, "utf8");
    }
  }

  return { manifest, files, scaffoldFiles };
}

/** Writes a complete AircraftModBundle (scaffold + public/ tree) to `outputDir`. */
export function writeBundleToDirectory(bundle: AircraftModBundle, outputDir: string): void {
  mkdirSync(outputDir, { recursive: true });
  for (const [rel, content] of Object.entries(bundle.scaffoldFiles ?? {})) {
    const dest = path.join(outputDir, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, content, "utf8");
  }
  const publicDir = path.join(outputDir, "public");
  mkdirSync(publicDir, { recursive: true });
  for (const [rel, content] of Object.entries(bundle.files)) {
    const dest = path.join(publicDir, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    if (typeof content === "string") {
      writeFileSync(dest, content, "utf8");
    } else {
      writeFileSync(dest, content);
    }
  }
}

/** Reads an exported AircraftModBundle directory back from disk for clean reopen/import. */
export function readBundleFromDirectory(inputDir: string): AircraftModBundle {
  const publicDir = path.join(inputDir, "public");
  const manifestPath = path.join(publicDir, "0sfs-mod.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`Cannot reopen aircraft mod bundle: missing ${manifestPath}.`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as OsfsModManifest;
  const files: Record<string, BundleFileContent> = {};
  for (const rel of walkFiles(publicDir)) {
    const full = path.join(publicDir, rel);
    files[rel] = isTextFile(rel) ? readFileSync(full, "utf8") : new Uint8Array(readFileSync(full));
  }
  const scaffoldFiles: Record<string, string> = {};
  for (const scaffoldRel of ["scripts/validate-mod.mjs", "package.json", "LICENSE", "README.md"]) {
    const full = path.join(inputDir, scaffoldRel);
    if (existsSync(full)) {
      scaffoldFiles[scaffoldRel] = readFileSync(full, "utf8");
    }
  }
  return {
    manifest,
    files,
    scaffoldFiles: Object.keys(scaffoldFiles).length ? scaffoldFiles : undefined,
  };
}

export interface TemplateValidatorRunResult {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly scriptPath: string;
}

/**
 * Runs the real `scripts/validate-mod.mjs` (reused from `mod-template-aircraft`)
 * against an exported bundle directory.
 */
export function runTemplateManifestValidator(bundleDir: string): TemplateValidatorRunResult {
  const scriptPath = path.join(bundleDir, "scripts", "validate-mod.mjs");
  try {
    const stdout = execFileSync(process.execPath, [scriptPath], {
      cwd: bundleDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, exitCode: 0, stdout: stdout.trim(), stderr: "", scriptPath };
  } catch (error) {
    const err = error as { status?: number; stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      exitCode: err.status ?? 1,
      stdout: (err.stdout ?? "").trim(),
      stderr: (err.stderr ?? err.message ?? "").trim(),
      scriptPath,
    };
  }
}

export interface StaticModServer {
  readonly baseUrl: string;
  readonly manifestUrl: string;
  close(): Promise<void>;
}

/**
 * Starts an ephemeral loopback HTTP server serving an exported mod's `public/` directory
 * so `ModRegistry` and `downloadModJsbsimFiles` exercise real HTTP fetches.
 */
export async function startStaticModServer(publicDir: string): Promise<StaticModServer> {
  const root = path.resolve(publicDir);
  const server = http.createServer((req, res) => {
    const urlPath = (req.url ?? "/").split("?")[0] ?? "/";
    const rel = decodeURIComponent(urlPath).replace(/^\/+/, "");
    const target = path.resolve(root, rel);
    if (target !== root && !target.startsWith(root + path.sep)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    if (!existsSync(target) || !statSync(target).isFile()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const contentType = target.endsWith(".json")
      ? "application/json"
      : target.endsWith(".xml")
        ? "application/xml"
        : target.endsWith(".png")
          ? "image/png"
          : "application/octet-stream";
    res.writeHead(200, { "content-type": contentType });
    res.end(readFileSync(target));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Failed to bind loopback mod server.");
  }
  const baseUrl = `http://127.0.0.1:${address.port}/`;
  return {
    baseUrl,
    manifestUrl: `${baseUrl}0sfs-mod.json`,
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); }),
  };
}
