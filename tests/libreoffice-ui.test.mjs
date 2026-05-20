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

const libreOfficeChannels = [
  "document:libreoffice-status",
  "document:libreoffice-download-runtime",
  "document:pdf-to-docx-libreoffice",
  "document:pdf-to-odt-libreoffice",
  "document:pdf-to-pptx-libreoffice",
  "document:pdf-to-odp-libreoffice",
];

test("LibreOffice document handlers define and register the focused IPC surface", () => {
  const handlerSource = readSource("electron/handlers/document/libreoffice.ts");
  const indexSource = readSource("electron/handlers/document/index.ts");

  for (const channel of libreOfficeChannels) {
    assert.match(handlerSource, new RegExp(`ipcMain\\.handle\\("${channel}"`));
  }

  assert.match(indexSource, /registerLibreOfficeHandlers\(\)/);
  assert.match(indexSource, /\.odt/);
  assert.match(indexSource, /\.pptx/);
  assert.match(indexSource, /\.odp/);
});

test("LibreOffice conversion handlers resolve tokens, validate PDFs, serialize per sender, and register output", () => {
  const handlerSource = readSource("electron/handlers/document/libreoffice.ts");

  assert.match(handlerSource, /resolveRegisteredFilePath\(senderId,\s*inputId\)/);
  assert.match(handlerSource, /assertExistingDocumentPath\(inputPath,\s*PDF_EXTS\)/);
  assert.match(handlerSource, /assertDocumentFileWithinLimit\(inputPath\)/);
  assert.match(readSource("electron/services/libreoffice/convert.ts"), /PDFDocument\.load/);
  assert.match(readSource("electron/services/libreoffice/convert.ts"), /MAX_PDF_PAGE_COUNT/);
  assert.match(handlerSource, /activeLibreOfficeConversions\.has\(senderId\)/);
  assert.match(handlerSource, /throw new Error\("LibreOffice conversion already in progress\."\)/);
  assert.match(handlerSource, /convertPdfWithLibreOffice\(\{/);
  assert.match(handlerSource, /targetFormat/);
  assert.match(handlerSource, /registerProducedOutput\(outputPath\)/);
});

test("preload and renderer types expose LibreOffice document APIs", () => {
  const preloadSource = readSource("electron/preload.cts");
  const typesSource = readSource("src/types.d.ts");

  const methodToChannel = {
    libreOfficeStatus: "document:libreoffice-status",
    downloadLibreOfficeRuntime: "document:libreoffice-download-runtime",
    pdfToDocxLibreOffice: "document:pdf-to-docx-libreoffice",
    pdfToOdtLibreOffice: "document:pdf-to-odt-libreoffice",
    pdfToPptxLibreOffice: "document:pdf-to-pptx-libreoffice",
    pdfToOdpLibreOffice: "document:pdf-to-odp-libreoffice",
  };

  for (const [method, channel] of Object.entries(methodToChannel)) {
    assert.match(preloadSource, new RegExp(`${method}:\\s*\\(`));
    assert.match(preloadSource, new RegExp(`ipcRenderer\\.invoke\\('${channel}'`));
    assert.match(typesSource, new RegExp(`${method}:\\s*\\(`));
  }

  assert.match(typesSource, /type LibreOfficeStatus/);
  assert.match(typesSource, /source:\s*'system' \| 'managed' \| 'missing'/);
});

test("PDF converter UI uses LibreOffice office outputs and the required limitation copy", () => {
  const source = readSource("src/pages/documents/PdfConverterPage.tsx");

  for (const option of ["docx", "odt", "pptx", "odp"]) {
    assert.match(source, new RegExp(`id:\\s*"${option}"`));
  }

  for (const method of [
    "pdfToDocxLibreOffice",
    "pdfToOdtLibreOffice",
    "pdfToPptxLibreOffice",
    "pdfToOdpLibreOffice",
    "libreOfficeStatus",
    "downloadLibreOfficeRuntime",
  ]) {
    assert.match(source, new RegExp(`window\\.api\\.document\\.${method}`));
  }

  assert.match(source, /Best-effort reconstruction from PDF\./);
  assert.match(source, /Original layout, editability, reading order, tables, forms, annotations, and fonts may not be preserved\./);
  assert.match(source, /Scanned PDFs usually remain images unless OCR was already present\./);
  assert.match(source, /signed KitBox runtime manifest/);
  assert.match(source, /download a verified LibreOffice runtime/);
  assert.match(source, /LIBREOFFICE_DOWNLOAD_URL = "https:\/\/www\.libreoffice\.org\/download\/Windows"/);
  assert.match(source, /LIBREOFFICE_LATEST_VERSION = "26\.2\.3"/);
  assert.match(source, /window\.api\.openExternal\(LIBREOFFICE_DOWNLOAD_URL\)/);
  assert.match(source, /Get LibreOffice \{LIBREOFFICE_LATEST_VERSION\}/);
  assert.doesNotMatch(source, /xlsx/i);
  assert.doesNotMatch(source, /ods/i);
});
