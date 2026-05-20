import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";

import {
  type LibreOfficeRuntimeManifestEntry,
  sha256File,
  validateRuntimeArtifactUrl,
} from "./runtimeManifest.js";
import { ensureRuntimeCacheDirs, type RuntimeCachePaths } from "./runtimeStore.js";

export type RuntimeDownloadStatus = "DONE" | "DONE_WITH_CONCERNS" | "BLOCKED";

export type RuntimeDownloadResult = {
  status: RuntimeDownloadStatus;
  reason?: string;
  artifactPath?: string;
};

export type RuntimeDownloadResponse = {
  ok: boolean;
  status: number;
  body: NodeJS.ReadableStream | ReadableStream<Uint8Array> | AsyncIterable<Uint8Array | Buffer> | null;
};

export type RuntimeDownloadOptions = {
  paths: RuntimeCachePaths;
  approved: boolean;
  fetch?: (url: string) => Promise<RuntimeDownloadResponse>;
  validateRuntime: (runtimeDir: string, executableRelativePath: string) => Promise<boolean>;
  maxEntryBytes?: number;
};

export type ArchiveEntryValidationOptions = {
  seen: Set<string>;
  sizeBytes: number;
  maxEntryBytes?: number;
  type?: "file" | "directory" | "symlink" | "hardlink";
};

export type ArchiveEntryValidationResult = {
  ok: boolean;
  reason?: string;
  normalizedPath?: string;
};

function normalizeArchivePath(entryPath: string): string {
  return entryPath.replaceAll("\\", "/").replace(/^\.\/+/, "");
}

function isWebReadableStream(value: unknown): value is ReadableStream<Uint8Array> {
  return typeof ReadableStream !== "undefined" && value instanceof ReadableStream;
}

function toNodeReadable(
  body: NodeJS.ReadableStream | ReadableStream<Uint8Array> | AsyncIterable<Uint8Array | Buffer>,
): Readable {
  if (isWebReadableStream(body)) {
    return Readable.from((async function* readWebStream() {
      const reader = body.getReader();
      try {
        while (true) {
          const result = await reader.read();
          if (result.done) return;
          yield Buffer.from(result.value);
        }
      } finally {
        reader.releaseLock();
      }
    })());
  }

  if (Symbol.asyncIterator in body && typeof (body as NodeJS.ReadableStream).pipe !== "function") {
    return Readable.from(body as AsyncIterable<Uint8Array | Buffer>);
  }

  return body as Readable;
}

export function validateArchiveRelativePath(
  entryPath: string,
  options: ArchiveEntryValidationOptions,
): ArchiveEntryValidationResult {
  const normalizedPath = normalizeArchivePath(entryPath);

  if (path.posix.isAbsolute(normalizedPath) || /^[A-Za-z]:\//.test(normalizedPath)) {
    return { ok: false, reason: "Archive entry uses an absolute path" };
  }

  if (normalizedPath.split("/").includes("..")) {
    return { ok: false, reason: "Archive entry contains traversal segments" };
  }

  if (options.type === "symlink" || options.type === "hardlink") {
    return { ok: false, reason: "Archive entry contains an unexpected symlink or hardlink" };
  }

  if (options.maxEntryBytes !== undefined && options.sizeBytes > options.maxEntryBytes) {
    return { ok: false, reason: "Archive entry is oversized" };
  }

  const duplicateKey = normalizedPath.toLowerCase();
  if (options.seen.has(duplicateKey)) {
    return { ok: false, reason: "Archive entry has a duplicate path" };
  }

  options.seen.add(duplicateKey);
  return { ok: true, normalizedPath };
}

async function defaultFetch(url: string): Promise<RuntimeDownloadResponse> {
  const response = await fetch(url);
  return {
    ok: response.ok,
    status: response.status,
    body: response.body,
  };
}

async function streamArtifact(
  body: NodeJS.ReadableStream | ReadableStream<Uint8Array> | AsyncIterable<Uint8Array | Buffer>,
  destinationPath: string,
  expectedSizeBytes: number,
): Promise<number> {
  let downloadedBytes = 0;
  const source = toNodeReadable(body);
  const target = fs.createWriteStream(destinationPath, { flags: "wx" });
  const sizeGuard = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      downloadedBytes += chunk.byteLength;
      if (downloadedBytes > expectedSizeBytes) {
        callback(new Error("Downloaded size exceeds manifest sizeBytes"));
        return;
      }
      callback(null, chunk);
    },
  });

  await pipeline(source, sizeGuard, target);
  return downloadedBytes;
}

export async function downloadRuntimeArtifact(
  entry: LibreOfficeRuntimeManifestEntry,
  options: RuntimeDownloadOptions,
): Promise<RuntimeDownloadResult> {
  if (!options.approved) {
    return { status: "BLOCKED", reason: "Runtime download requires caller/user approval" };
  }

  if (!validateRuntimeArtifactUrl(entry.url)) {
    return { status: "BLOCKED", reason: "Runtime artifact URL is not allowed" };
  }

  await ensureRuntimeCacheDirs(options.paths);

  const response = await (options.fetch ?? defaultFetch)(entry.url);
  if (!response.ok || !response.body) {
    throw new Error(`Runtime artifact download failed with status ${response.status}`);
  }

  const partialPath = path.join(options.paths.downloadsDir, `${entry.version}.${randomUUID()}.partial`);

  try {
    const downloadedBytes = await streamArtifact(response.body, partialPath, entry.sizeBytes);
    if (downloadedBytes !== entry.sizeBytes) {
      throw new Error(`Downloaded size mismatch: expected ${entry.sizeBytes}, got ${downloadedBytes}`);
    }

    const actualSha256 = await sha256File(partialPath);
    if (actualSha256.toLowerCase() !== entry.sha256.toLowerCase()) {
      throw new Error(`SHA-256 mismatch: expected ${entry.sha256}, got ${actualSha256}`);
    }

    await fsp.rm(partialPath, { force: true });
    return {
      status: "BLOCKED",
      reason:
        "Runtime archive extraction dependency is not available; promotion is blocked until safe zip/tar.xz extraction is implemented.",
    };
  } catch (error) {
    await fsp.rm(partialPath, { force: true });
    throw error;
  }
}

export async function downloadLibreOfficeRuntime(): Promise<RuntimeDownloadResult> {
  return {
    status: "BLOCKED",
    reason: "LibreOffice runtime download is not configured yet. A signed KitBox runtime manifest is required.",
  };
}
