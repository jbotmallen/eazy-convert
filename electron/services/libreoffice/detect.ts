import fs from "fs";
import os from "os";
import path from "path";
import { spawn, type ChildProcess } from "child_process";

export const MIN_LIBREOFFICE_VERSION = "7.6.0";
const DEFAULT_VERSION_TIMEOUT_MS = 5_000;

export type LibreOfficeRuntime = {
  source: "system";
  executablePath: string;
  version: string;
  rawVersion: string;
};

type SpawnVersion = (
  command: string,
  args: readonly string[],
  options: {
    shell: false;
    windowsHide: true;
    stdio: ["ignore", "pipe", "pipe"];
  },
) => ChildProcess;

export type DetectSystemLibreOfficeOptions = {
  explicitCandidates?: readonly string[];
  pathCandidates?: readonly string[];
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
  spawnVersion?: SpawnVersion;
};

export function parseLibreOfficeVersion(value: string): string | null {
  const match = value.match(/(?:LibreOffice\s*)?(\d+(?:\.\d+){1,3})/i);
  return match?.[1] ?? null;
}

function compareVersions(left: string, right: string): number {
  const leftParts = left.split(".").map((part) => Number.parseInt(part, 10));
  const rightParts = right.split(".").map((part) => Number.parseInt(part, 10));
  const count = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < count; index += 1) {
    const diff = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function isSupportedLibreOfficeVersion(version: string): boolean {
  return compareVersions(version, MIN_LIBREOFFICE_VERSION) >= 0;
}

function getDefaultExplicitCandidates(platform: NodeJS.Platform): string[] {
  if (platform === "win32") {
    return [
      "C:\\Program Files\\LibreOffice\\program\\soffice.com",
      "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
      "C:\\Program Files (x86)\\LibreOffice\\program\\soffice.com",
      "C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe",
    ];
  }
  if (platform === "darwin") {
    return ["/Applications/LibreOffice.app/Contents/MacOS/soffice"];
  }
  return [];
}

function getDefaultPathCandidates(platform: NodeJS.Platform): string[] {
  // SECURITY: on Windows, PATH-based discovery is a hijacking primitive — any
  // user-level write to HKCU\Environment\PATH (e.g. drive-by installer) can
  // plant a `soffice.exe` ahead of the legitimate `Program Files\LibreOffice`
  // entry and the next conversion silently runs the attacker binary as the
  // user. Real LibreOffice installs land in Program Files and are already
  // covered by `getDefaultExplicitCandidates`, so PATH walking adds nothing
  // beyond risk on Windows. Linux/macOS keep PATH-based discovery because
  // package-manager installs (Homebrew, apt, etc.) place `soffice` on PATH
  // without a single canonical install dir.
  if (platform === "win32") return [];
  return ["soffice", "libreoffice"];
}

function getPathDelimiter(platform: NodeJS.Platform): string {
  return platform === "win32" ? ";" : ":";
}

function resolvePathCandidates(
  pathCandidates: readonly string[],
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string[] {
  const pathValue = env.PATH ?? env.Path ?? "";
  const pathDirs = pathValue
    .split(getPathDelimiter(platform))
    .filter((dir) => dir && path.isAbsolute(dir));
  const resolved: string[] = [];
  for (const candidate of pathCandidates) {
    if (path.isAbsolute(candidate)) {
      resolved.push(candidate);
      continue;
    }
    for (const dir of pathDirs) {
      resolved.push(path.join(dir, candidate));
    }
  }
  return resolved;
}

function isAbsoluteExecutableFile(candidate: string): boolean {
  if (!path.isAbsolute(candidate)) return false;
  try {
    const stat = fs.statSync(candidate);
    return stat.isFile();
  } catch {
    return false;
  }
}

async function readLibreOfficeVersion(
  executablePath: string,
  timeoutMs: number,
  spawnVersion: SpawnVersion,
): Promise<{ version: string; rawVersion: string } | null> {
  return new Promise((resolve) => {
    const child = spawnVersion(executablePath, ["--version"], {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let settled = false;
    let output = "";

    const finish = (result: { version: string; rawVersion: string } | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      child.kill();
      finish(null);
    }, timeoutMs);

    child.stdout?.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.stderr?.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.on("error", () => finish(null));
    child.on("close", (code) => {
      if (code !== 0) {
        finish(null);
        return;
      }
      const rawVersion = output.trim();
      const version = parseLibreOfficeVersion(rawVersion);
      if (!version || !isSupportedLibreOfficeVersion(version)) {
        finish(null);
        return;
      }
      finish({ version, rawVersion });
    });
  });
}

export async function detectSystemLibreOffice(
  options: DetectSystemLibreOfficeOptions = {},
): Promise<LibreOfficeRuntime | null> {
  const platform = options.platform ?? os.platform();
  const env = options.env ?? process.env;
  const explicitCandidates = options.explicitCandidates ?? getDefaultExplicitCandidates(platform);
  const pathCandidates = options.pathCandidates ?? getDefaultPathCandidates(platform);
  const timeoutMs = options.timeoutMs ?? DEFAULT_VERSION_TIMEOUT_MS;
  const spawnVersion = options.spawnVersion ?? spawn;
  const candidates = [
    ...explicitCandidates,
    ...resolvePathCandidates(pathCandidates, env, platform),
  ];

  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate)) continue;
    const executablePath = path.normalize(candidate);
    if (seen.has(executablePath)) continue;
    seen.add(executablePath);
    if (!isAbsoluteExecutableFile(executablePath)) continue;

    const versionResult = await readLibreOfficeVersion(executablePath, timeoutMs, spawnVersion);
    if (versionResult) {
      return {
        source: "system",
        executablePath,
        version: versionResult.version,
        rawVersion: versionResult.rawVersion,
      };
    }
  }

  return null;
}
