# LibreOffice PDF Reverse Conversion Design

## Goal

Add LibreOffice-powered reverse document conversion for PDF input, with security as the primary design constraint.

The first supported conversion set is:

- PDF to DOCX
- PDF to ODT
- PDF to PPTX
- PDF to ODP

XLSX and ODS are intentionally excluded from the MVP. PDF-to-spreadsheet reconstruction is too unreliable because PDF stores fixed-layout presentation, not spreadsheet structure.

## User-Approved Direction

Use approach 1:

1. Detect a valid system LibreOffice installation first.
2. If none is found, ask the user before downloading a bundled runtime.
3. Download only a KitBox-controlled runtime artifact selected through a signed, hash-pinned manifest.

The app must never silently download or execute a fallback runtime.

## Current Architecture Context

The existing Electron app already follows several patterns that this feature must preserve:

- Renderer code receives opaque file tokens instead of native file paths.
- Main-process handlers resolve tokens through `resolveRegisteredFilePath`.
- Document handlers validate absolute paths, extensions, existence, file size, and PDF page count before heavy processing.
- Generated output paths are registered through `registerProducedOutput` before "show in folder" actions can use them.
- Hidden document windows are sandboxed, disable Node integration, and use restrictive CSP when rendering HTML/PDF output.
- Long-running native work uses direct process spawning and cancellable process registries.

LibreOffice will parse attacker-controlled PDFs, so it must be treated as a high-risk native parser process, not as a trusted library.

## Conversion Semantics

PDF reverse conversion is best-effort reconstruction. The UI and docs must avoid promising source recovery or high-fidelity round trips.

Required UI limitation copy:

> Best-effort reconstruction from PDF. Original layout, editability, reading order, tables, forms, annotations, and fonts may not be preserved. Scanned PDFs usually remain images unless OCR was already present.

DOCX and ODT should be described as best-effort editable documents. PPTX and ODP should be described as best-effort slide reconstruction, usually closer to one PDF page per slide.

## LibreOffice Invocation

LibreOffice must be launched from the Electron main process with `child_process.spawn` or `execFile`, never `exec`, never `shell: true`, and never command strings.

Use argv arrays only:

```ts
[
  `-env:UserInstallation=${profileFileUrl}`,
  "--headless",
  "--nologo",
  "--nodefault",
  "--norestore",
  `--infilter=${inputFilter}`,
  "--convert-to",
  `${extension}:${outputFilter}`,
  "--outdir",
  outputDir,
  inputPdfPath,
]
```

Recommended filter mapping:

| Target | Input filter | Output filter |
| --- | --- | --- |
| DOCX | `writer_pdf_import` | `Office Open XML Text` |
| ODT | `writer_pdf_import` | `writer8` |
| PPTX | `impress_pdf_import` | `Impress Office Open XML` |
| ODP | `impress_pdf_import` | `impress8` |

The implementation must include a smoke-test step for the exact supported LibreOffice version. If PPTX output requires a different filter name for the pinned runtime, the smoke test result controls the final mapping.

Spawn options:

```ts
{
  cwd: jobDir,
  shell: false,
  windowsHide: true,
  stdio: ["ignore", "pipe", "pipe"],
  env: minimalEnv,
}
```

Windows should prefer `soffice.com` for CLI diagnostics. `soffice.exe` is acceptable only if diagnostics are still captured adequately.

## Per-Job Isolation

Every conversion gets a new app-owned job directory:

```text
app.getPath("temp")/kitbox-libreoffice-jobs/<job-id>/
  input/input.pdf
  output/
  profile/
```

Rules:

- Copy the selected PDF to `input/input.pdf` before invoking LibreOffice.
- Set `cwd` to the job directory.
- Set `--outdir` to the job output directory.
- Set `-env:UserInstallation` to the per-job profile directory converted with `pathToFileURL(profileDir).href`.
- Do not use the user's normal LibreOffice profile.
- Do not share a LibreOffice profile across jobs.
- Do not enable `--accept` or any UNO listener.
- Do not load user-selected templates, macros, extensions, or remote paths.
- Delete job directories after success, failure, or cancellation.
- Keep failed job directories only behind an explicit debug flag because they can contain private document content.

The conversion handler should allow one active LibreOffice conversion per renderer sender, matching existing native-work concurrency patterns.

## Runtime Detection

System LibreOffice detection runs before fallback runtime lookup.

Detection should check platform-specific executable candidates:

- Windows: `C:\Program Files\LibreOffice\program\soffice.com`, `C:\Program Files\LibreOffice\program\soffice.exe`, `C:\Program Files (x86)\LibreOffice\program\soffice.com`, and PATH candidates.
- macOS: `/Applications/LibreOffice.app/Contents/MacOS/soffice` and PATH candidates.
- Linux: PATH candidates such as `soffice` and `libreoffice`.

Validation requires:

- The candidate path is absolute.
- The executable exists and is a file.
- `--version` exits successfully within a short timeout.
- The parsed version satisfies the app's minimum supported LibreOffice version policy.

If a valid system runtime exists, it wins over any downloaded runtime.

## Managed Runtime Fallback

Downloaded runtimes live in mutable app-owned storage, not `process.resourcesPath`, because the app installer may be per-machine and installed under a read-only location.

Runtime cache shape:

```text
app.getPath("userData")/
  native-runtimes/
    libreoffice/
      <platform>-<arch>/
        <version>/
        current.json
      .downloads/
      .staging/
```

A development override such as `KITBOX_RUNTIME_CACHE_DIR` may exist for CI/local testing, but default development behavior should match packaged behavior.

## Runtime Manifest

The app fetches a KitBox-controlled manifest index over HTTPS, verifies the manifest signature with a public key pinned in the app, then downloads the exact artifact listed for the current platform and architecture.

Manifest fields:

```ts
type LibreOfficeRuntimeManifestEntry = {
  name: "libreoffice";
  version: string;
  buildId: string;
  platform: "win32" | "darwin" | "linux";
  arch: "x64" | "arm64";
  packageType: "zip" | "tar.xz";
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
```

The app must not trust a runtime named "latest." Selection is by signed manifest entry and explicit compatibility policy.

## Runtime Download And Promotion Flow

1. User requests runtime download after system detection fails.
2. App fetches the manifest index over HTTPS.
3. App verifies the manifest signature using a pinned public key.
4. App selects a compatible platform/architecture/app-version entry.
5. App downloads the artifact to `.downloads/<version>.<uuid>.partial`.
6. App enforces `sizeBytes` while downloading.
7. App computes SHA-256 after download.
8. App rejects the artifact if the hash differs from manifest `sha256`.
9. App extracts to `.staging/<version>-<uuid>`.
10. Extraction rejects absolute paths, `..` traversal, unexpected symlinks, duplicate paths, and oversized archive entries.
11. App validates that `executableRelativePath` exists under staging.
12. App validates the runtime by running `--version` within timeout.
13. App runs a small conversion smoke check before marking the runtime current.
14. App atomically promotes staging into the versioned runtime directory.
15. App writes `current.json` only after promotion and validation.
16. App preserves the last known-good runtime until a replacement has passed validation.
17. App cleans stale partial downloads and staging directories on startup.

Rollback rule: if the current downloaded runtime fails startup validation, mark it bad and use system LibreOffice or the previous known-good downloaded runtime.

## IPC Surface

Add a focused LibreOffice document IPC surface instead of expanding the generic converter handler:

- `document:libreoffice-status`
- `document:libreoffice-download-runtime`
- `document:pdf-to-docx-libreoffice`
- `document:pdf-to-odt-libreoffice`
- `document:pdf-to-pptx-libreoffice`
- `document:pdf-to-odp-libreoffice`

Renderer preload exposes these under `window.api.document`.

Status result shape:

```ts
type LibreOfficeStatus = {
  available: boolean;
  source: "system" | "managed" | "missing";
  version?: string;
  needsDownload: boolean;
  runtimeDownloadAllowed: boolean;
};
```

Conversion result shape:

```ts
type DocumentConversionResult = {
  success: true;
  outputPath: string;
};
```

`PdfConverterPage.tsx` uses the LibreOffice-powered DOCX handler for the Word option. The existing text-only `document:pdf-to-docx` IPC handler remains in the codebase for backward compatibility during the first implementation pass, but it is not presented as the primary Word conversion path in the PDF converter UI.

## User Experience

`PdfConverterPage.tsx` adds output choices:

- Word (.docx)
- OpenDocument Text (.odt)
- PowerPoint (.pptx)
- OpenDocument Presentation (.odp)

The page should show a compact limitation notice when one of these outputs is selected. It should not use marketing language.

If LibreOffice is missing:

1. The conversion button opens a runtime-required state instead of failing with a generic error.
2. The UI explains that KitBox can download a verified LibreOffice runtime.
3. The user must explicitly confirm before download.
4. The UI shows download progress and verification state.
5. If download or verification fails, the user sees a specific error and no runtime is executed.

No automatic download should happen during app startup.

## Error Handling

User-facing errors should be specific:

- LibreOffice is not installed.
- Runtime download was cancelled.
- Runtime manifest could not be verified.
- Runtime package hash did not match.
- Runtime package could not be extracted safely.
- Runtime failed validation.
- PDF is too large.
- PDF has too many pages.
- PDF is encrypted or unsupported.
- Conversion timed out.
- Conversion was cancelled.
- LibreOffice produced no valid output file.

Stderr should be captured for diagnostics but sanitized before display. Full native paths and raw command lines should not be shown in normal UI errors.

## Security Requirements

- No shell execution.
- No command string construction.
- No raw native input paths exposed to the renderer.
- Extension allowlist for PDF input and DOCX/ODT/PPTX/ODP output.
- Existing 100 MiB document size limit reused unless an implementation task explicitly lowers it for LibreOffice.
- Existing 500-page PDF limit reused unless an implementation task explicitly lowers it for LibreOffice.
- Timeout for detection, validation, download, extraction, and conversion.
- Cancellation kills the LibreOffice process. On Windows, the implementation should use a process-tree strategy such as Job Objects if practical; otherwise it must document the limitation and include cleanup on next startup.
- Per-job LibreOffice profile.
- Per-job output directory.
- Minimal environment passed to child process.
- Downloaded runtime must be manifest-signed and artifact hash verified before extraction/use.
- No fallback to unsigned, unpinned, or latest upstream downloads.
- License files from the runtime must be preserved.

## Files To Create Or Modify

Likely new files:

- `electron/services/libreoffice/detect.ts`
- `electron/services/libreoffice/filters.ts`
- `electron/services/libreoffice/convert.ts`
- `electron/services/libreoffice/runtimeManifest.ts`
- `electron/services/libreoffice/runtimeDownload.ts`
- `electron/services/libreoffice/runtimeStore.ts`
- `electron/handlers/document/libreoffice.ts`

Likely modified files:

- `electron/handlers/document/index.ts`
- `electron/preload.cts`
- `src/types.d.ts`
- `src/pages/documents/PdfConverterPage.tsx`
- `tests/security.test.mjs`
- `package.json` scripts only if a runtime policy audit command is added
- `scripts/security-audit.mjs` if runtime advisory/min-version checks are integrated into the existing audit

No existing media converter or downloader handlers should be refactored for this feature.

## Testing Strategy

Unit and source-structure tests:

- System runtime detection chooses valid system LibreOffice before managed runtime.
- Detection rejects relative paths, missing executables, and unsupported versions.
- Filter mapping allows only DOCX, ODT, PPTX, and ODP.
- Conversion handler resolves file tokens and validates PDF input before spawning.
- Conversion handler uses `spawn`/`execFile` with `shell: false`.
- Conversion handler passes `-env:UserInstallation`, `--headless`, `--outdir`, and explicit `--infilter`.
- Conversion handler registers produced output before returning it.
- Conversion handler rejects concurrent LibreOffice work from the same sender.
- `document:show-in-folder` output allowlist includes `.odt`, `.pptx`, and `.odp` while still requiring `assertProducedOutput`.
- UI includes limitation wording and excludes XLSX/ODS.

Runtime fallback tests:

- Manifest signature valid, invalid, tampered, and unknown-key cases.
- Artifact SHA-256 match, mismatch, and truncated download cases.
- Size limit enforcement during download.
- Extraction rejects traversal, absolute paths, unexpected symlinks, duplicate paths, and oversized entries.
- Promotion writes `current.json` only after validation.
- Failed validation rolls back to previous known-good runtime.
- Stale partial downloads and staging directories are cleaned on startup.

Manual smoke tests:

- System LibreOffice detected on Windows.
- Missing LibreOffice shows download prompt.
- Verified managed runtime downloads and validates.
- PDF to DOCX creates a file and opens its folder.
- PDF to ODT creates a file and opens its folder.
- PDF to PPTX creates a file and opens its folder.
- PDF to ODP creates a file and opens its folder.
- Cancel stops an active conversion.
- Oversized PDF is rejected before LibreOffice starts.

## Documentation And Notices

The app should include or link to third-party notices for the optional LibreOffice runtime. The installed runtime directory must preserve LibreOffice license and notice files.

Any KitBox-controlled runtime distribution must preserve source/notice obligations and avoid implying LibreOffice or The Document Foundation endorsement.

## External References

- LibreOffice command-line parameters: `--headless`, `--convert-to`, `--outdir`, and `-env:UserInstallation`: https://help.libreoffice.org/latest/en-US/text/shared/guide/start_parameters.html
- LibreOffice filter names for command-line conversion: https://help.libreoffice.org/latest/en-US/text/shared/guide/convertfilters.html
- LibreOffice release notes: https://www.libreoffice.org/release-notes/
- LibreOffice security advisories: https://www.libreoffice.org/about-us/security/advisories/
- LibreOffice licenses: https://www.libreoffice.org/licenses/
