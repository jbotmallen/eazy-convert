import { ipcMain } from "electron";
import { assertDocumentFileWithinLimit, assertExistingDocumentPath } from "../../utils/security.js";
import { resolveRegisteredFilePath } from "../../utils/fileRegistry.js";
import { registerProducedOutput } from "../../utils/outputRegistry.js";
import { registerCancellable } from "../../utils/cancellationRegistry.js";
import { convertPdfWithLibreOffice } from "../../services/libreoffice/convert.js";
import { downloadLibreOfficeRuntime } from "../../services/libreoffice/runtimeDownload.js";
import {
  getLibreOfficeRuntimeStatus,
  resolveLibreOfficeRuntime,
} from "../../services/libreoffice/runtimeStatus.js";

const PDF_EXTS = [".pdf"] as const;

type LibreOfficeTargetFormat = "docx" | "odt" | "pptx" | "odp";

const activeLibreOfficeConversions = new Map<number, AbortController>();

async function convertPdf(event: Electron.IpcMainInvokeEvent, inputId: string, targetFormat: LibreOfficeTargetFormat) {
  const senderId = event.sender.id;
  if (activeLibreOfficeConversions.has(senderId)) {
    throw new Error("LibreOffice conversion already in progress.");
  }

  const inputPath = resolveRegisteredFilePath(senderId, inputId);
  assertExistingDocumentPath(inputPath, PDF_EXTS);
  assertDocumentFileWithinLimit(inputPath);

  const controller = new AbortController();
  activeLibreOfficeConversions.set(senderId, controller);
  const disposeCancel = registerCancellable(senderId, () => controller.abort());

  try {
    const runtime = await resolveLibreOfficeRuntime();
    const result = await convertPdfWithLibreOffice({
      inputPath,
      targetFormat,
      libreOfficePath: runtime.executablePath,
      signal: controller.signal,
    });
    const outputPath = typeof result === "string" ? result : result.outputPath;
    registerProducedOutput(outputPath);
    return { success: true as const, outputPath };
  } finally {
    disposeCancel();
    activeLibreOfficeConversions.delete(senderId);
  }
}

export function registerLibreOfficeHandlers() {
  ipcMain.handle("document:libreoffice-status", async () => getLibreOfficeRuntimeStatus());
  ipcMain.handle("document:libreoffice-download-runtime", async () => downloadLibreOfficeRuntime());
  ipcMain.handle("document:pdf-to-docx-libreoffice", async (event, inputId: string) => convertPdf(event, inputId, "docx"));
  ipcMain.handle("document:pdf-to-odt-libreoffice", async (event, inputId: string) => convertPdf(event, inputId, "odt"));
  ipcMain.handle("document:pdf-to-pptx-libreoffice", async (event, inputId: string) => convertPdf(event, inputId, "pptx"));
  ipcMain.handle("document:pdf-to-odp-libreoffice", async (event, inputId: string) => convertPdf(event, inputId, "odp"));
}
