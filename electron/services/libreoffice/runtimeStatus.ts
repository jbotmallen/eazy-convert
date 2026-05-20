import { app } from "electron";
import fs from "fs";
import path from "path";
import { detectSystemLibreOffice, type LibreOfficeRuntime as SystemLibreOfficeRuntime } from "./detect.js";
import { getRuntimeCachePaths, readCurrentRuntime } from "./runtimeStore.js";
import { sha256File } from "./runtimeManifest.js";

export type LibreOfficeRuntime =
  | SystemLibreOfficeRuntime
  | {
      source: "managed";
      executablePath: string;
      version: string;
      rawVersion: string;
    };

export type LibreOfficeStatus = {
  available: boolean;
  source: "system" | "managed" | "missing";
  version?: string;
  needsDownload: boolean;
  runtimeDownloadAllowed: boolean;
};

/**
 * Verifies that `candidate` is an absolute path that resolves under `root`
 * (after symlink/relative normalisation) with no `..` escapes. Returns the
 * canonical path on success, or null if the candidate escapes the sandbox.
 *
 * Critical because `current.json` lives in user-writable userData. If any
 * other process (malicious sibling app, profile-restore tool, OneDrive sync
 * of a poisoned profile) drops a `current.json` whose `executablePath` points
 * at e.g. `C:\Windows\Temp\evil.exe`, the unguarded path would happily spawn
 * it as the user. Constraining to the managed `platformDir` removes that
 * primitive.
 */
function resolveWithinDir(candidate: string, root: string): string | null {
  if (typeof candidate !== "string" || !path.isAbsolute(candidate)) return null;
  if (candidate.split(/[\\/]+/).includes("..")) return null;
  const resolvedCandidate = path.resolve(candidate);
  const resolvedRoot = path.resolve(root);
  const rootWithSep = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep;
  if (!resolvedCandidate.startsWith(rootWithSep) && resolvedCandidate !== resolvedRoot) {
    return null;
  }
  return resolvedCandidate;
}

async function getManagedRuntime(): Promise<LibreOfficeRuntime | null> {
  const paths = getRuntimeCachePaths({ app });
  const current = await readCurrentRuntime(paths);
  if (!current || current.bad) return null;

  // SECURITY: `current.json` lives in user-writable userData. Constrain the
  // recorded executable path to live inside the managed platform directory
  // and verify the on-disk SHA-256 matches the value the promotion step
  // committed. Without these checks, a poisoned `current.json` would let an
  // attacker pick the binary kitbox spawns for every PDF→Office conversion.
  const safePath = resolveWithinDir(current.executablePath, paths.platformDir);
  if (!safePath) return null;
  if (!fs.existsSync(safePath) || !fs.statSync(safePath).isFile()) return null;

  const expectedSha256 = typeof current.sha256 === "string" ? current.sha256.toLowerCase() : "";
  if (!/^[0-9a-f]{64}$/.test(expectedSha256)) return null;
  const actualSha256 = (await sha256File(safePath)).toLowerCase();
  if (actualSha256 !== expectedSha256) return null;

  const validated = await detectSystemLibreOffice({
    explicitCandidates: [safePath],
    pathCandidates: [],
  });
  if (!validated) return null;
  return {
    source: "managed",
    executablePath: safePath,
    version: validated.version,
    rawVersion: validated.rawVersion,
  };
}

export async function resolveLibreOfficeRuntime(): Promise<LibreOfficeRuntime> {
  const systemRuntime = await detectSystemLibreOffice();
  if (systemRuntime) return systemRuntime;

  const managedRuntime = await getManagedRuntime();
  if (managedRuntime) return managedRuntime;

  throw new Error("LibreOffice is not installed.");
}

export async function getLibreOfficeRuntimeStatus(): Promise<LibreOfficeStatus> {
  const systemRuntime = await detectSystemLibreOffice();
  if (systemRuntime) {
    return {
      available: true,
      source: "system",
      version: systemRuntime.version,
      needsDownload: false,
      runtimeDownloadAllowed: false,
    };
  }

  const managedRuntime = await getManagedRuntime();
  if (managedRuntime) {
    return {
      available: true,
      source: "managed",
      version: managedRuntime.version,
      needsDownload: false,
      runtimeDownloadAllowed: false,
    };
  }

  return {
    available: false,
    source: "missing",
    needsDownload: true,
    runtimeDownloadAllowed: false,
  };
}
