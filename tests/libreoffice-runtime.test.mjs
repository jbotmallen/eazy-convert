import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

import {
  canonicalManifestPayload,
  isCompatibleRuntimeEntry,
  sha256Buffer,
  validateRuntimeArtifactUrl,
  verifyManifestEntrySignature,
} from "../dist-electron/services/libreoffice/runtimeManifest.js";
import {
  cleanupStaleRuntimeEntries,
  getRuntimeCachePaths,
  readCurrentRuntime,
  writeCurrentRuntime,
} from "../dist-electron/services/libreoffice/runtimeStore.js";
import {
  downloadRuntimeArtifact,
  validateArchiveRelativePath,
} from "../dist-electron/services/libreoffice/runtimeDownload.js";

function makeEntry(overrides = {}) {
  return {
    name: "libreoffice",
    version: "24.8.4.2",
    buildId: "kitbox-2026-05-19",
    platform: "win32",
    arch: "x64",
    packageType: "zip",
    executableRelativePath: "program/soffice.com",
    url: "https://downloads.kitbox.example/libreoffice/win32-x64.zip",
    sha256: "0".repeat(64),
    sizeBytes: 12,
    signature: {
      algorithm: "ed25519",
      keyId: "test-key",
      value: "",
    },
    minAppVersion: "1.0.0",
    maxAppVersion: "2.0.0",
    minRuntimeVersion: "24.8.0",
    createdAt: "2026-05-19T00:00:00.000Z",
    advisories: [
      {
        id: "CVE-TEST",
        status: "fixed",
        url: "https://downloads.kitbox.example/advisories/CVE-TEST",
      },
    ],
    ...overrides,
  };
}

function signedEntry(entryOverrides = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const entry = makeEntry(entryOverrides);
  const signature = crypto.sign(null, Buffer.from(canonicalManifestPayload(entry)), privateKey).toString("base64");
  return {
    entry: {
      ...entry,
      signature: {
        ...entry.signature,
        value: signature,
      },
    },
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
  };
}

function streamResponse(buffer) {
  return {
    ok: true,
    status: 200,
    body: Readable.from([buffer]),
  };
}

test("manifest signatures verify valid entries and reject tampered or unknown-key entries", () => {
  const { entry, publicKeyPem } = signedEntry();

  assert.equal(verifyManifestEntrySignature(entry, { "test-key": publicKeyPem }), true);
  assert.equal(verifyManifestEntrySignature({ ...entry, version: "24.8.5.0" }, { "test-key": publicKeyPem }), false);
  assert.equal(verifyManifestEntrySignature(entry, { other: publicKeyPem }), false);
});

test("manifest helpers reject incompatible platform and unapproved artifact URLs", () => {
  const entry = makeEntry();

  assert.equal(isCompatibleRuntimeEntry(entry, { platform: "win32", arch: "x64", appVersion: "1.1.0" }), true);
  assert.equal(isCompatibleRuntimeEntry(entry, { platform: "darwin", arch: "x64", appVersion: "1.1.0" }), false);
  assert.equal(validateRuntimeArtifactUrl(entry.url), true);
  assert.equal(validateRuntimeArtifactUrl("http://downloads.kitbox.example/libreoffice/win32-x64.zip"), false);
  assert.equal(validateRuntimeArtifactUrl("https://evil.example/libreoffice/win32-x64.zip"), false);
});

test("runtime store uses override cache root, persists current.json, and removes stale work entries", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "kitbox-runtime-store-"));
  const paths = getRuntimeCachePaths({
    platform: "win32",
    arch: "x64",
    env: { KITBOX_RUNTIME_CACHE_DIR: tempRoot },
  });

  assert.equal(paths.platformDir, path.join(tempRoot, "libreoffice", "win32-x64"));

  const current = {
    version: "24.8.4.2",
    buildId: "kitbox-2026-05-19",
    executablePath: path.join(paths.platformDir, "24.8.4.2", "program", "soffice.com"),
    sha256: "a".repeat(64),
    promotedAt: "2026-05-19T00:00:00.000Z",
  };

  await writeCurrentRuntime(paths, current);
  assert.deepEqual(await readCurrentRuntime(paths), current);

  await fs.mkdir(path.join(paths.downloadsDir, "old.partial"), { recursive: true });
  await fs.writeFile(path.join(paths.downloadsDir, "old.download"), "stale");
  await fs.mkdir(path.join(paths.stagingDir, "old-stage"), { recursive: true });
  await fs.writeFile(path.join(paths.platformDir, "current.json"), JSON.stringify(current));
  await fs.mkdir(path.join(paths.platformDir, "24.8.4.2"), { recursive: true });

  const removed = await cleanupStaleRuntimeEntries(paths);

  assert.equal(removed.length, 3);
  await assert.rejects(fs.stat(path.join(paths.downloadsDir, "old.partial")));
  await assert.rejects(fs.stat(path.join(paths.downloadsDir, "old.download")));
  await assert.rejects(fs.stat(path.join(paths.stagingDir, "old-stage")));
  assert.deepEqual(await readCurrentRuntime(paths), current);
});

test("runtime download rejects hash mismatches and truncated artifacts before extraction", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "kitbox-runtime-download-"));
  const artifact = Buffer.from("hello world!");
  const entry = makeEntry({
    sha256: await sha256Buffer(Buffer.from("different")),
    sizeBytes: artifact.length,
  });
  const paths = getRuntimeCachePaths({
    platform: "win32",
    arch: "x64",
    env: { KITBOX_RUNTIME_CACHE_DIR: tempRoot },
  });

  await assert.rejects(
    downloadRuntimeArtifact(entry, {
      paths,
      approved: true,
      fetch: async () => streamResponse(artifact),
      validateRuntime: async () => true,
    }),
    /SHA-256 mismatch/,
  );

  await assert.rejects(
    downloadRuntimeArtifact(
      makeEntry({ sha256: await sha256Buffer(artifact), sizeBytes: artifact.length + 1 }),
      {
        paths,
        approved: true,
        fetch: async () => streamResponse(artifact),
        validateRuntime: async () => true,
      },
    ),
    /Downloaded size mismatch/,
  );

  await assert.rejects(
    downloadRuntimeArtifact(
      makeEntry({ sha256: await sha256Buffer(artifact), sizeBytes: artifact.length - 1 }),
      {
        paths,
        approved: true,
        fetch: async () => streamResponse(artifact),
        validateRuntime: async () => true,
      },
    ),
    /Downloaded size exceeds manifest sizeBytes/,
  );
});

test("runtime download blocks promotion when archive extraction support is unavailable", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "kitbox-runtime-blocked-"));
  const artifact = Buffer.from("hello world!");
  const paths = getRuntimeCachePaths({
    platform: "win32",
    arch: "x64",
    env: { KITBOX_RUNTIME_CACHE_DIR: tempRoot },
  });

  const result = await downloadRuntimeArtifact(makeEntry({ sha256: await sha256Buffer(artifact), sizeBytes: artifact.length }), {
    paths,
    approved: true,
    fetch: async () => streamResponse(artifact),
    validateRuntime: async () => true,
  });

  assert.equal(result.status, "BLOCKED");
  assert.match(result.reason, /archive extraction dependency/i);
  assert.equal(await readCurrentRuntime(paths), null);
});

test("archive preflight helper rejects traversal, absolute, duplicate, symlink, and oversized entries", () => {
  const seen = new Set();

  assert.equal(validateArchiveRelativePath("program/soffice.com", { seen, sizeBytes: 12 }).ok, true);
  assert.match(validateArchiveRelativePath("../escape", { seen: new Set(), sizeBytes: 1 }).reason, /traversal/);
  assert.match(validateArchiveRelativePath("/absolute", { seen: new Set(), sizeBytes: 1 }).reason, /absolute/);
  assert.match(validateArchiveRelativePath("program/soffice.com", { seen, sizeBytes: 1 }).reason, /duplicate/);
  assert.match(validateArchiveRelativePath("link", { seen: new Set(), sizeBytes: 1, type: "symlink" }).reason, /symlink/);
  assert.match(
    validateArchiveRelativePath("large.bin", { seen: new Set(), sizeBytes: 11, maxEntryBytes: 10 }).reason,
    /oversized/,
  );
});
