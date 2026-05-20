export type LibreOfficePdfTarget = "docx" | "odt" | "pptx" | "odp";

export type LibreOfficePdfFilter = {
  extension: LibreOfficePdfTarget;
  inputFilter: "writer_pdf_import" | "impress_pdf_import";
  outputFilter:
    | "Office Open XML Text"
    | "writer8"
    | "Impress Office Open XML"
    | "impress8";
};

export const PDF_INPUT_EXTS = [".pdf"] as const;

export const LIBREOFFICE_PDF_FILTERS: Record<LibreOfficePdfTarget, LibreOfficePdfFilter> = {
  docx: {
    extension: "docx",
    inputFilter: "writer_pdf_import",
    outputFilter: "Office Open XML Text",
  },
  odt: {
    extension: "odt",
    inputFilter: "writer_pdf_import",
    outputFilter: "writer8",
  },
  pptx: {
    extension: "pptx",
    inputFilter: "impress_pdf_import",
    outputFilter: "Impress Office Open XML",
  },
  odp: {
    extension: "odp",
    inputFilter: "impress_pdf_import",
    outputFilter: "impress8",
  },
};

export function getLibreOfficePdfFilter(target: string): LibreOfficePdfFilter {
  const normalized = target.replace(/^\./, "").toLowerCase();
  if (normalized !== "docx" && normalized !== "odt" && normalized !== "pptx" && normalized !== "odp") {
    throw new Error("Unsupported LibreOffice PDF target format.");
  }
  return LIBREOFFICE_PDF_FILTERS[normalized];
}
