import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import {
  Layers,
  AlignLeft,
  FileCode2,
  FileText,
  Image as ImageIcon,
  Loader2,
  FolderOpen,
  CheckCircle2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { useDocumentFileState } from "@/hooks/useDocumentFileState";
import { useProcessing } from "@/context/useProcessing";
import { cn, showErrorToast } from "@/lib/utils";

type OutputFormat = "text" | "html" | "docx" | "odt" | "pptx" | "odp" | "images";

const OUTPUT_OPTIONS: { id: OutputFormat; label: string; ext: string; icon: React.ElementType; hint?: string }[] = [
  { id: "text", label: "Text", ext: ".txt", icon: AlignLeft },
  { id: "html", label: "HTML", ext: ".html", icon: FileCode2 },
  { id: "docx", label: "Word", ext: ".docx", icon: FileText, hint: "Best effort" },
  { id: "odt", label: "ODT", ext: ".odt", icon: FileText, hint: "Best effort" },
  { id: "pptx", label: "PowerPoint", ext: ".pptx", icon: Layers, hint: "Slides" },
  { id: "odp", label: "ODP", ext: ".odp", icon: Layers, hint: "Slides" },
  { id: "images", label: "Images", ext: ".zip", icon: ImageIcon, hint: "Pages → ZIP" },
];

const VALID_FORMATS = OUTPUT_OPTIONS.map((o) => o.id);
const OFFICE_FORMATS = new Set<OutputFormat>(["docx", "odt", "pptx", "odp"]);
const OFFICE_LIMITATION =
  "Best-effort reconstruction from PDF. Original layout, editability, reading order, tables, forms, annotations, and fonts may not be preserved. Scanned PDFs usually remain images unless OCR was already present.";
const LIBREOFFICE_DOWNLOAD_URL = "https://www.libreoffice.org/download";
const LIBREOFFICE_LATEST_VERSION = "26.2.3";

export function PdfConverterPage() {
  const [searchParams] = useSearchParams();
  const [outputFormat, setOutputFormat] = useState<OutputFormat>(() => {
    const p = searchParams.get("to") as OutputFormat | null;
    return p && VALID_FORMATS.includes(p) ? p : "text";
  });
  const [status, setStatus] = useState<"idle" | "processing" | "success" | "error">("idle");
  const [outputPath, setOutputPath] = useState<string | null>(null);
  const [libreOfficeStatus, setLibreOfficeStatus] = useState<LibreOfficeStatus | null>(null);
  const [showRuntimePrompt, setShowRuntimePrompt] = useState(false);
  const [isDownloadingRuntime, setIsDownloadingRuntime] = useState(false);
  const { setIsProcessing } = useProcessing();

  const { files, setFiles, isDragOver, handlePickFiles, handleDragOver, handleDragLeave, handleDrop } =
    useDocumentFileState("pdf", false);

  const usesLibreOffice = OFFICE_FORMATS.has(outputFormat);

  useEffect(() => {
    if (!usesLibreOffice) return;
    let cancelled = false;
    window.api.document.libreOfficeStatus()
      .then((result) => {
        if (!cancelled) {
          setLibreOfficeStatus(result);
          setShowRuntimePrompt(result.needsDownload);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLibreOfficeStatus({ available: false, source: "missing", needsDownload: true, runtimeDownloadAllowed: false });
          setShowRuntimePrompt(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [usesLibreOffice]);

  const handleDownloadRuntime = async () => {
    setIsDownloadingRuntime(true);
    try {
      const result = await window.api.document.downloadLibreOfficeRuntime();
      if (result.status === "BLOCKED") {
        showErrorToast(result.reason ?? "LibreOffice runtime download is not available yet.");
        return;
      }
      const nextStatus = await window.api.document.libreOfficeStatus();
      setLibreOfficeStatus(nextStatus);
      setShowRuntimePrompt(nextStatus.needsDownload);
    } catch (err) {
      showErrorToast(err, "LibreOffice runtime download failed.");
    } finally {
      setIsDownloadingRuntime(false);
    }
  };

  const handleOpenOfficialLibreOffice = async () => {
    try {
      await window.api.openExternal(LIBREOFFICE_DOWNLOAD_URL);
    } catch (err) {
      showErrorToast(err, "Could not open the LibreOffice download page.");
    }
  };

  const handleRun = async () => {
    if (files.length === 0) {
      showErrorToast("Select a PDF file first.");
      return;
    }
    if (usesLibreOffice) {
      const runtime = libreOfficeStatus ?? await window.api.document.libreOfficeStatus();
      setLibreOfficeStatus(runtime);
      if (!runtime.available) {
        setShowRuntimePrompt(true);
        return;
      }
    }
    setStatus("processing");
    setIsProcessing(true);
    setOutputPath(null);
    try {
      let result: string;
      switch (outputFormat) {
        case "text": result = await window.api.document.pdfToText(files[0].id); break;
        case "html": result = await window.api.document.pdfToHtml(files[0].id); break;
        case "docx": result = (await window.api.document.pdfToDocxLibreOffice(files[0].id)).outputPath; break;
        case "odt": result = (await window.api.document.pdfToOdtLibreOffice(files[0].id)).outputPath; break;
        case "pptx": result = (await window.api.document.pdfToPptxLibreOffice(files[0].id)).outputPath; break;
        case "odp": result = (await window.api.document.pdfToOdpLibreOffice(files[0].id)).outputPath; break;
        case "images": result = await window.api.document.pdfToImages(files[0].id); break;
      }
      setOutputPath(result);
      setStatus("success");
    } catch (err: unknown) {
      setStatus("error");
      showErrorToast(err, "Conversion failed.");
    } finally {
      setIsProcessing(false);
    }
  };

  const activeOpt = OUTPUT_OPTIONS.find((o) => o.id === outputFormat)!;
  const ActiveIcon = activeOpt.icon;
  const filename = files[0]?.name;
  const outputFilename = outputPath?.split(/[/\\]/).pop();
  const handleShowInFolder = async () => {
    if (!outputPath) return;
    try {
      await window.api.document.showInFolder(outputPath);
    } catch (err) {
      showErrorToast(err);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      className="container mx-auto flex max-w-6xl flex-col items-center justify-center px-4 py-16"
    >
      <Card className="w-full bg-card/40 border-border/50 shadow-2xl backdrop-blur-md overflow-hidden">
        <CardHeader className="border-b border-border/50 bg-muted/5 pb-6">
          <CardTitle className="flex items-center gap-3 text-4xl font-black tracking-tighter uppercase italic text-primary">
            <Layers className="h-9 w-9" />
            PDF Converter
          </CardTitle>
          <CardDescription className="text-base font-medium italic mt-1">
            Convert a PDF to text, HTML, editable office files, slide decks, or page images.
          </CardDescription>
        </CardHeader>

        <CardContent className="pt-8 pb-8 space-y-6">
          {/* Format selector */}
          <div className="flex gap-2">
            {OUTPUT_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const isActive = outputFormat === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setOutputFormat(opt.id);
                    setOutputPath(null);
                    setStatus("idle");
                  }}
                  disabled={status === "processing"}
                  className={cn(
                    "flex-1 flex flex-col items-center justify-center gap-1.5 px-2 py-3 rounded-2xl border transition-all duration-200 text-center",
                    isActive
                      ? "bg-primary/10 border-primary/40 text-primary shadow-lg shadow-primary/10"
                      : "bg-card/30 border-border/40 text-muted-foreground hover:text-foreground hover:bg-muted/30",
                    status === "processing" && "opacity-50 cursor-not-allowed",
                  )}
                >
                  <Icon className="h-5 w-5 shrink-0" />
                  <span className="text-[10px] font-black uppercase tracking-wider leading-tight">
                    {opt.label}
                  </span>
                  {opt.hint && (
                    <span className="text-[9px] text-muted-foreground leading-tight">{opt.hint}</span>
                  )}
                </button>
              );
            })}
          </div>

          {usesLibreOffice && (
            <div className="rounded-md border border-amber-500/25 bg-amber-500/10 p-4 text-sm text-muted-foreground">
              <p>{OFFICE_LIMITATION}</p>
              {showRuntimePrompt && (
                <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-xs">
                    LibreOffice was not found. A signed KitBox runtime manifest must be configured before this app can download a verified LibreOffice runtime.
                  </p>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={handleOpenOfficialLibreOffice}
                    >
                      Get LibreOffice {LIBREOFFICE_LATEST_VERSION}
                    </Button>
                    {libreOfficeStatus?.runtimeDownloadAllowed !== false && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={handleDownloadRuntime}
                      disabled={isDownloadingRuntime}
                      className="shrink-0"
                    >
                      {isDownloadingRuntime ? "Verifying..." : "Download Runtime"}
                    </Button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Drop zone */}
          <div
            className={cn(
              "flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed cursor-pointer min-h-80 transition-all duration-200",
              isDragOver
                ? "border-primary bg-primary/5 scale-[1.01]"
                : "border-border/50 hover:border-primary/40 hover:bg-muted/10",
              files.length > 0 && !isDragOver && "border-primary/30 bg-primary/3",
              status === "processing" && "pointer-events-none opacity-60",
            )}
            onClick={status !== "processing" ? handlePickFiles : undefined}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            {files.length === 0 ? (
              <>
                <div className="rounded-2xl bg-muted/30 p-4">
                  <Layers className="h-10 w-10 text-muted-foreground/40" />
                </div>
                <div className="text-center">
                  <p className="text-sm font-bold text-muted-foreground">Drop .pdf here</p>
                  <p className="text-xs text-muted-foreground/60 mt-1">or click to browse</p>
                </div>
              </>
            ) : (
              <div className="flex flex-col items-center gap-3 py-4">
                <div className="rounded-2xl bg-primary/10 p-4">
                  <Layers className="h-10 w-10 text-primary" />
                </div>
                <div className="text-center px-6">
                  <p className="text-sm font-bold break-all line-clamp-2">{filename}</p>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setFiles([]);
                      setOutputPath(null);
                      setStatus("idle");
                    }}
                    className="text-xs text-muted-foreground hover:text-destructive transition-colors mt-2"
                  >
                    Remove
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Success state */}
          <AnimatePresence>
            {status === "success" && outputPath && (
              <motion.div
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 6 }}
                className="flex items-start gap-3 p-4 rounded-2xl bg-primary/5 border border-primary/20"
              >
                <CheckCircle2 className="h-5 w-5 text-primary shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-black uppercase tracking-wider text-primary">Done!</p>
                  <p className="text-[11px] text-muted-foreground mt-0.5 truncate">{outputFilename}</p>
                  <button
                    type="button"
                    onClick={handleShowInFolder}
                    className="flex items-center gap-1 text-[11px] font-bold text-primary hover:underline mt-1.5"
                  >
                    <FolderOpen className="h-3 w-3" />
                    Show in Folder
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Convert button */}
          <Button
            onClick={handleRun}
            disabled={files.length === 0 || status === "processing"}
            size="lg"
            className="w-full h-16 text-xl font-black uppercase italic tracking-tighter shadow-2xl shadow-primary/20 transition-all hover:scale-[1.02] disabled:opacity-50 disabled:hover:scale-100"
          >
            {status === "processing" ? (
              <span className="flex items-center gap-3">
                <Loader2 className="h-6 w-6 animate-spin" />
                {outputFormat === "images" ? "Rendering pages..." : "Converting..."}
              </span>
            ) : (
              <span className="flex items-center gap-3">
                <ActiveIcon className="h-6 w-6" />
                PDF → {activeOpt.label}
              </span>
            )}
          </Button>
        </CardContent>
      </Card>

    </motion.div>
  );
}
