import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function readSource(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf-8");
}

test("LibreOffice filters allow only document and presentation targets", () => {
  const source = readSource("electron/services/libreoffice/filters.ts");

  assert.match(source, /docx/);
  assert.match(source, /odt/);
  assert.match(source, /pptx/);
  assert.match(source, /odp/);
  assert.doesNotMatch(source, /xlsx/);
  assert.doesNotMatch(source, /ods/);
  assert.match(source, /writer_pdf_import/);
  assert.match(source, /impress_pdf_import/);
  assert.match(source, /Office Open XML Text/);
  assert.match(source, /Impress Office Open XML/);
});

test("LibreOffice detection validates absolute executable candidates and versions", () => {
  const source = readSource("electron/services/libreoffice/detect.ts");

  assert.match(source, /MIN_LIBREOFFICE_VERSION/);
  assert.match(source, /path\.isAbsolute/);
  assert.match(source, /\.filter\(\(dir\) => dir && path\.isAbsolute\(dir\)\)/);
  assert.match(source, /stat\.isFile\(\)/);
  assert.match(source, /--version/);
  assert.match(source, /setTimeout/);
  assert.match(source, /parseLibreOfficeVersion/);
  assert.match(source, /source:\s*"system"/);
});

test("LibreOffice conversion builds a safe argv-only headless command", () => {
  const source = readSource("electron/services/libreoffice/convert.ts");

  assert.match(source, /import \{ spawn/);
  assert.match(source, /spawnProcess\(options\.libreOfficePath,\s*args,/);
  assert.match(source, /shell:\s*false/);
  assert.match(source, /--headless/);
  assert.match(source, /--outdir/);
  assert.match(source, /--infilter=\$\{filter\.inputFilter\}/);
  assert.match(source, /--convert-to/);
  assert.match(source, /-env:UserInstallation=\$\{profileFileUrl\}/);
  assert.match(source, /pathToFileURL\(profileDir\)\.href/);
  assert.match(source, /kitbox-libreoffice-jobs/);
  assert.match(source, /registerProducedOutput/);
  assert.match(source, /assertExistingDocumentPath\(.*PDF_INPUT_EXTS/s);
  assert.match(source, /assertDocumentFileWithinLimit/);
  assert.match(source, /AbortSignal/);
});
