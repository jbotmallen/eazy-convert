import crypto from "node:crypto";
import fs from "node:fs";

export const LIBREOFFICE_RUNTIME_ALLOWED_HOSTS = ["downloads.kitbox.example"] as const;

export type LibreOfficeRuntimePlatform = "win32" | "darwin" | "linux";
export type LibreOfficeRuntimeArch = "x64" | "arm64";
export type LibreOfficeRuntimePackageType = "zip" | "tar.xz";

export type LibreOfficeRuntimeManifestEntry = {
  name: "libreoffice";
  version: string;
  buildId: string;
  platform: LibreOfficeRuntimePlatform;
  arch: LibreOfficeRuntimeArch;
  packageType: LibreOfficeRuntimePackageType;
  executableRelativePath: string;
  url: string;
  sha256: string;
  sizeBytes: number;
  signature: {
    algorithm: "ed25519";
    keyId: string;
    value: string;
  };
  minAppVersion: string;
  maxAppVersion: string | null;
  minRuntimeVersion: string;
  createdAt: string;
  advisories: Array<{
    id: string;
    status: "not_affected" | "fixed" | "blocked";
    url: string;
  }>;
};

export type RuntimeCompatibilityTarget = {
  platform: NodeJS.Platform | LibreOfficeRuntimePlatform;
  arch: NodeJS.Architecture | LibreOfficeRuntimeArch;
  appVersion: string;
};

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

function sortJson(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(sortJson);
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, sortJson(child)]),
    );
  }

  return value;
}

function withoutSignature(entry: LibreOfficeRuntimeManifestEntry): JsonValue {
  const payload: Partial<LibreOfficeRuntimeManifestEntry> = { ...entry };
  delete payload.signature;
  return payload as JsonValue;
}

function compareVersions(left: string, right: string): number {
  const leftParts = left.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const rightParts = right.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const length = Math.max(leftParts.length, rightParts.length);

  for (let index = 0; index < length; index += 1) {
    const delta = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (delta !== 0) {
      return delta > 0 ? 1 : -1;
    }
  }

  return 0;
}

export function canonicalManifestPayload(entry: LibreOfficeRuntimeManifestEntry): string {
  return JSON.stringify(sortJson(withoutSignature(entry)));
}

export function verifyManifestEntrySignature(
  entry: LibreOfficeRuntimeManifestEntry,
  publicKeysById: Readonly<Record<string, string | Buffer | crypto.KeyObject>>,
): boolean {
  if (entry.signature.algorithm !== "ed25519") {
    return false;
  }

  const publicKey = publicKeysById[entry.signature.keyId];
  if (!publicKey) {
    return false;
  }

  try {
    return crypto.verify(
      null,
      Buffer.from(canonicalManifestPayload(entry)),
      publicKey,
      Buffer.from(entry.signature.value, "base64"),
    );
  } catch {
    return false;
  }
}

export function validateRuntimeArtifactUrl(
  value: string,
  allowedHosts: readonly string[] = LIBREOFFICE_RUNTIME_ALLOWED_HOSTS,
): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && allowedHosts.includes(url.hostname);
  } catch {
    return false;
  }
}

export function isCompatibleRuntimeEntry(
  entry: LibreOfficeRuntimeManifestEntry,
  target: RuntimeCompatibilityTarget,
): boolean {
  if (entry.name !== "libreoffice") {
    return false;
  }

  if (entry.platform !== target.platform || entry.arch !== target.arch) {
    return false;
  }

  if (compareVersions(target.appVersion, entry.minAppVersion) < 0) {
    return false;
  }

  if (entry.maxAppVersion !== null && compareVersions(target.appVersion, entry.maxAppVersion) > 0) {
    return false;
  }

  if (compareVersions(entry.version, entry.minRuntimeVersion) < 0) {
    return false;
  }

  if (entry.advisories.some((advisory) => advisory.status === "blocked")) {
    return false;
  }

  return validateRuntimeArtifactUrl(entry.url);
}

export function selectCompatibleRuntimeEntry(
  entries: readonly LibreOfficeRuntimeManifestEntry[],
  target: RuntimeCompatibilityTarget,
): LibreOfficeRuntimeManifestEntry | null {
  return (
    entries
      .filter((entry) => isCompatibleRuntimeEntry(entry, target))
      .sort((left, right) => compareVersions(right.version, left.version))[0] ?? null
  );
}

export async function sha256Buffer(buffer: Buffer | Uint8Array): Promise<string> {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

export async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);

    stream.on("error", reject);
    hash.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.pipe(hash);
  });
}
