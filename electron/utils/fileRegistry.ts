import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";

export type FileRef = {
  id: string;
  name: string;
};

type RegisteredFile = {
  senderId: number;
  filePath: string;
  expiresAt: number;
};

const FILE_TOKEN_TTL_MS = 60 * 60 * 1000;
// Bounded LRU. Without a cap the map grew unboundedly across a session — a
// compromised or buggy renderer calling `file:register` in a loop would inflate
// it without bound (lazy TTL purge only runs on register/resolve and only
// removes already-expired entries). Mirrors the cap pattern used in
// outputRegistry.ts and previewTokenStore.ts.
const MAX_REGISTERED_FILES = 2048;
const registeredFiles = new Map<string, RegisteredFile>();

function purgeExpiredRegisteredFiles(now = Date.now()): void {
  for (const [id, entry] of registeredFiles) {
    if (entry.expiresAt <= now) registeredFiles.delete(id);
  }
}

export function registerFilePath(senderId: number, filePath: string): FileRef {
  purgeExpiredRegisteredFiles();
  if (!Number.isInteger(senderId)) throw new Error("Invalid file token owner.");
  if (typeof filePath !== "string" || !path.isAbsolute(filePath)) {
    throw new Error("Invalid file path.");
  }
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    throw new Error("File not found.");
  }

  const id = `file_${randomUUID()}`;
  registeredFiles.set(id, {
    senderId,
    filePath,
    expiresAt: Date.now() + FILE_TOKEN_TTL_MS,
  });
  // Evict oldest entries beyond the cap. Map iteration order is insertion
  // order, so `.keys().next()` yields the oldest live entry.
  while (registeredFiles.size > MAX_REGISTERED_FILES) {
    const oldest = registeredFiles.keys().next().value;
    if (oldest === undefined) break;
    registeredFiles.delete(oldest);
  }
  return { id, name: path.basename(filePath) };
}

export function resolveRegisteredFilePath(senderId: number, fileId: string): string {
  purgeExpiredRegisteredFiles();
  if (!Number.isInteger(senderId)) throw new Error("Invalid file token owner.");
  if (typeof fileId !== "string") throw new Error("Invalid file token.");
  const entry = registeredFiles.get(fileId);
  if (!entry || entry.senderId !== senderId) throw new Error("File token is no longer valid.");
  entry.expiresAt = Date.now() + FILE_TOKEN_TTL_MS;
  // Refresh LRU position so actively-used tokens aren't evicted by the cap
  // while idle ones still occupy the head of the map.
  registeredFiles.delete(fileId);
  registeredFiles.set(fileId, entry);
  return entry.filePath;
}
