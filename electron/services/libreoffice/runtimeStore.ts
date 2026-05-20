import fs from "node:fs/promises";
import path from "node:path";

export type RuntimeStoreApp = {
  getPath(name: "userData"): string;
};

export type RuntimeCachePathOptions = {
  app?: RuntimeStoreApp;
  env?: Pick<NodeJS.ProcessEnv, "KITBOX_RUNTIME_CACHE_DIR">;
  platform?: NodeJS.Platform | string;
  arch?: NodeJS.Architecture | string;
};

export type RuntimeCachePaths = {
  rootDir: string;
  libreOfficeDir: string;
  platformDir: string;
  downloadsDir: string;
  stagingDir: string;
  currentJsonPath: string;
};

export type CurrentLibreOfficeRuntime = {
  version: string;
  buildId: string;
  executablePath: string;
  sha256: string;
  promotedAt: string;
  bad?: boolean;
};

function runtimeRoot(options: RuntimeCachePathOptions): string {
  const override = options.env?.KITBOX_RUNTIME_CACHE_DIR ?? process.env.KITBOX_RUNTIME_CACHE_DIR;
  if (override) {
    return path.resolve(override);
  }

  if (!options.app) {
    throw new Error("Electron app is required when KITBOX_RUNTIME_CACHE_DIR is not set");
  }

  return path.join(options.app.getPath("userData"), "native-runtimes");
}

export function getRuntimeCachePaths(options: RuntimeCachePathOptions = {}): RuntimeCachePaths {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const rootDir = runtimeRoot(options);
  const libreOfficeDir = path.join(rootDir, "libreoffice");
  const platformDir = path.join(libreOfficeDir, `${platform}-${arch}`);

  return {
    rootDir,
    libreOfficeDir,
    platformDir,
    downloadsDir: path.join(libreOfficeDir, ".downloads"),
    stagingDir: path.join(libreOfficeDir, ".staging"),
    currentJsonPath: path.join(platformDir, "current.json"),
  };
}

export async function ensureRuntimeCacheDirs(paths: RuntimeCachePaths): Promise<void> {
  await Promise.all([
    fs.mkdir(paths.platformDir, { recursive: true }),
    fs.mkdir(paths.downloadsDir, { recursive: true }),
    fs.mkdir(paths.stagingDir, { recursive: true }),
  ]);
}

export async function readCurrentRuntime(paths: RuntimeCachePaths): Promise<CurrentLibreOfficeRuntime | null> {
  try {
    return JSON.parse(await fs.readFile(paths.currentJsonPath, "utf-8")) as CurrentLibreOfficeRuntime;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }

    throw error;
  }
}

export async function writeCurrentRuntime(
  paths: RuntimeCachePaths,
  current: CurrentLibreOfficeRuntime,
): Promise<void> {
  await fs.mkdir(path.dirname(paths.currentJsonPath), { recursive: true });
  const tempPath = `${paths.currentJsonPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tempPath, `${JSON.stringify(current, null, 2)}\n`, "utf-8");
  await fs.rename(tempPath, paths.currentJsonPath);
}

async function removeChildren(parentDir: string, predicate: (name: string) => boolean): Promise<string[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(parentDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }

    throw error;
  }

  const removed: string[] = [];
  for (const entry of entries) {
    if (!predicate(entry)) {
      continue;
    }

    const target = path.join(parentDir, entry);
    await fs.rm(target, { recursive: true, force: true });
    removed.push(target);
  }

  return removed;
}

export async function cleanupStaleRuntimeEntries(paths: RuntimeCachePaths): Promise<string[]> {
  const [downloads, staging] = await Promise.all([
    removeChildren(paths.downloadsDir, (name) => name.endsWith(".partial") || name.endsWith(".download")),
    removeChildren(paths.stagingDir, () => true),
  ]);

  return [...downloads, ...staging];
}
