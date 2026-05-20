import { app } from "electron";
import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";
import { spawn, type ChildProcess } from "child_process";
import { PDFDocument } from "pdf-lib";
import {
  assertDocumentFileWithinLimit,
  assertExistingDocumentPath,
  readFileWithinDocumentLimit,
} from "../../utils/security.js";
import { registerProducedOutput } from "../../utils/outputRegistry.js";
import {
  getLibreOfficePdfFilter,
  PDF_INPUT_EXTS,
  type LibreOfficePdfTarget,
} from "./filters.js";

const DEFAULT_CONVERSION_TIMEOUT_MS = 120_000;
const FORCE_RESOLVE_AFTER_KILL_MS = 5_000;
const MAX_PDF_PAGE_COUNT = 500;
const MAX_STDERR_CHARS = 16_384;

type SpawnProcess = typeof spawn;

export type ConvertPdfWithLibreOfficeOptions = {
  inputPath: string;
  targetFormat: LibreOfficePdfTarget | string;
  libreOfficePath: string;
  jobId?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onPageCount?: (pageCount: number) => void;
  keepJobDirForDebug?: boolean;
  spawnProcess?: SpawnProcess;
};

export type LibreOfficeConversionResult = {
  success: true;
  outputPath: string;
};

function makeJobId(): string {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function minimalLibreOfficeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "Path", "SystemRoot", "WINDIR", "HOME", "TMPDIR", "TMP", "TEMP"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

async function assertPdfPageCount(inputPath: string, onPageCount?: (pageCount: number) => void): Promise<void> {
  const pdf = await PDFDocument.load(readFileWithinDocumentLimit(inputPath));
  const pageCount = pdf.getPageCount();
  onPageCount?.(pageCount);
  if (pageCount > MAX_PDF_PAGE_COUNT) {
    throw new Error(`PDF has too many pages (${pageCount}). Maximum allowed is ${MAX_PDF_PAGE_COUNT}.`);
  }
}

function removeJobDir(jobDir: string, keepJobDirForDebug: boolean | undefined): void {
  if (keepJobDirForDebug) return;
  try {
    fs.rmSync(jobDir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup. Startup cleanup can remove stale job directories.
  }
}

function findProducedOutput(outputDir: string, extension: string): string {
  const expectedExt = `.${extension}`;
  const matches = fs
    .readdirSync(outputDir)
    .filter((name) => path.extname(name).toLowerCase() === expectedExt)
    .map((name) => path.join(outputDir, name));

  if (matches.length !== 1) {
    throw new Error("LibreOffice produced no valid output file.");
  }
  const outputPath = matches[0];
  if (!fs.statSync(outputPath).isFile()) {
    throw new Error("LibreOffice produced no valid output file.");
  }
  return outputPath;
}

function getUniqueOutputPath(inputPath: string, extension: string): string {
  const inputExt = path.extname(inputPath);
  const base = path.basename(inputPath, inputExt);
  const dir = path.dirname(inputPath);
  let candidate = path.join(dir, `${base}.${extension}`);
  let index = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base} (${index}).${extension}`);
    index += 1;
  }
  return candidate;
}

function waitForProcess(
  child: ChildProcess,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ code: number | null; stderr: string; cancelled: boolean; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    let stderr = "";
    let settled = false;
    let cancelled = false;
    let timedOut = false;

    const finish = (result: { code: number | null; stderr: string; cancelled: boolean; timedOut: boolean }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      resolve(result);
    };

    const forceFinishAfterKill = () => {
      setTimeout(() => {
        finish({ code: null, stderr, cancelled, timedOut });
      }, FORCE_RESOLVE_AFTER_KILL_MS).unref();
    };

    const abort = () => {
      cancelled = true;
      child.kill();
      forceFinishAfterKill();
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
      forceFinishAfterKill();
    }, timeoutMs);

    if (signal?.aborted) abort();
    signal?.addEventListener("abort", abort, { once: true });

    child.stderr?.on("data", (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-MAX_STDERR_CHARS);
    });
    child.on("error", (error) => {
      if (settled) return;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(error);
    });
    child.on("close", (code) => {
      finish({ code, stderr, cancelled, timedOut });
    });
  });
}

export async function convertPdfWithLibreOffice(
  options: ConvertPdfWithLibreOfficeOptions,
): Promise<LibreOfficeConversionResult> {
  const filter = getLibreOfficePdfFilter(options.targetFormat);
  assertExistingDocumentPath(options.inputPath, PDF_INPUT_EXTS);
  assertDocumentFileWithinLimit(options.inputPath);
  await assertPdfPageCount(options.inputPath, options.onPageCount);

  if (!path.isAbsolute(options.libreOfficePath)) {
    throw new Error("Invalid LibreOffice executable path.");
  }

  const jobId = options.jobId ?? makeJobId();
  const jobDir = path.join(app.getPath("temp"), "kitbox-libreoffice-jobs", jobId);
  const inputDir = path.join(jobDir, "input");
  const outputDir = path.join(jobDir, "output");
  const profileDir = path.join(jobDir, "profile");
  const inputPdfPath = path.join(inputDir, "input.pdf");
  const profileFileUrl = pathToFileURL(profileDir).href;
  const spawnProcess = options.spawnProcess ?? spawn;

  fs.mkdirSync(inputDir, { recursive: true });
  fs.mkdirSync(outputDir, { recursive: true });
  fs.mkdirSync(profileDir, { recursive: true });
  // Race-free copy: re-read the input through the size-checked fd helper so
  // the file cannot be swapped to an oversized one between the prior
  // statSync-based size check and this copy. The plain copyFileSync above
  // would re-open the path and follow whatever it points to now.
  fs.writeFileSync(inputPdfPath, readFileWithinDocumentLimit(options.inputPath));

  const args = [
    `-env:UserInstallation=${profileFileUrl}`,
    "--headless",
    "--nologo",
    "--nodefault",
    "--norestore",
    `--infilter=${filter.inputFilter}`,
    "--convert-to",
    `${filter.extension}:${filter.outputFilter}`,
    "--outdir",
    outputDir,
    inputPdfPath,
  ];

  try {
    const child = spawnProcess(options.libreOfficePath, args, {
      cwd: jobDir,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: minimalLibreOfficeEnv(),
    });
    child.stdout?.resume();

    const result = await waitForProcess(child, options.timeoutMs ?? DEFAULT_CONVERSION_TIMEOUT_MS, options.signal);
    if (result.cancelled) throw new Error("Conversion was cancelled.");
    if (result.timedOut) throw new Error("Conversion timed out.");
    if (result.code !== 0) throw new Error("LibreOffice conversion failed.");

    const tempOutputPath = findProducedOutput(outputDir, filter.extension);
    const outputPath = getUniqueOutputPath(options.inputPath, filter.extension);
    fs.copyFileSync(tempOutputPath, outputPath);
    return {
      success: true,
      outputPath: registerProducedOutput(outputPath),
    };
  } finally {
    removeJobDir(jobDir, options.keepJobDirForDebug);
  }
}
