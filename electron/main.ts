import { app, BrowserWindow, ipcMain, Menu, protocol, shell } from "electron";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { registerConverterHandlers } from "./handlers/converter/index.js";
import { registerDownloaderHandlers } from "./handlers/downloader.js";
import { registerDialogHandlers } from "./handlers/dialogs.js";
import { registerWindowHandlers } from "./handlers/window.js";
import { registerDocumentHandlers } from "./handlers/document/index.js";
import {
  createVideoPreviewProtocolHandler,
  registerVideoToolHandlers,
  VIDEO_PREVIEW_SCHEME,
  clearAllVideoPreviewTokens,
  cleanupAllVideoTrimPreviewFiles,
} from "./handlers/videoTools.js";
import {
  createAudioPreviewProtocolHandler,
  registerAudioToolHandlers,
  AUDIO_PREVIEW_SCHEME,
  clearAllAudioPreviewTokens,
  cleanupAllAudioTrimPreviewFiles,
} from "./handlers/audioTools.js";
import { registerAudioDenoiseHandlers } from "./handlers/audioDenoise.js";
import { isAllowedExternalUrl } from "./utils/security.js";
import { registerFilePath } from "./utils/fileRegistry.js";
import { cancelForSender } from "./utils/cancellationRegistry.js";
import fs from "fs";
import os from "os";

/**
 * Removes any leftover trim-preview temp files from prior runs that were not
 * cleaned up (crash / OS kill / unhandled rejection). Without this sweep, every
 * abnormal exit leaves user media fragments in the system tmp dir indefinitely
 * — possible disclosure on shared / multi-user machines.
 */
function sweepStaleTrimPreviewFiles(): void {
  const tmpDir = os.tmpdir();
  const STALE_AFTER_MS = 6 * 60 * 60 * 1000; // 6 hours
  const PREFIXES = ["eazyconvert_trim_preview_", "eazyconvert_audio_trim_preview_"];
  try {
    const now = Date.now();
    for (const entry of fs.readdirSync(tmpDir)) {
      if (!PREFIXES.some((p) => entry.startsWith(p))) continue;
      const full = path.join(tmpDir, entry);
      try {
        const stat = fs.statSync(full);
        if (!stat.isFile()) continue;
        if (now - stat.mtimeMs < STALE_AFTER_MS) continue;
        fs.unlinkSync(full);
      } catch {
        // Best-effort sweep; ignore per-file failures.
      }
    }
  } catch {
    // tmp dir unreadable — nothing actionable.
  }
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let mainWindow: BrowserWindow | null = null;
let splashWindow: BrowserWindow | null = null;
let videoPreviewProtocolRegistered = false;
let audioPreviewProtocolRegistered = false;

// The "Made by Mallen" splash holds for at least this long so its intro
// animation can play out even when the main window is ready almost instantly.
// While the app is still loading past this point the splash keeps pinging.
const SPLASH_MIN_VISIBLE_MS = 2600;
// Hard ceiling: however startup goes — slow renderer, a load failure — the
// splash is force-dismissed after this so it can never trap the screen.
const SPLASH_MAX_VISIBLE_MS = 12000;
let splashShownAt = 0;
let splashDismissed = false;

protocol.registerSchemesAsPrivileged([
  {
    scheme: VIDEO_PREVIEW_SCHEME,
    privileges: {
      secure: true,
      standard: true,
      stream: true,
      supportFetchAPI: true,
    },
  },
  {
    scheme: AUDIO_PREVIEW_SCHEME,
    privileges: {
      secure: true,
      standard: true,
      stream: true,
      supportFetchAPI: true,
    },
  },
]);

function registerVideoPreviewProtocol() {
  if (videoPreviewProtocolRegistered) return;
  protocol.handle(VIDEO_PREVIEW_SCHEME, createVideoPreviewProtocolHandler());
  videoPreviewProtocolRegistered = true;
}

function registerAudioPreviewProtocol() {
  if (audioPreviewProtocolRegistered) return;
  protocol.handle(AUDIO_PREVIEW_SCHEME, createAudioPreviewProtocolHandler());
  audioPreviewProtocolRegistered = true;
}

/**
 * Creates the startup splash window ("Made by Mallen"). It shows once per app
 * launch — every cold start, never persisted — and is desktop-only: the web
 * landing build never loads electron/main.ts. The window hosts a fully static,
 * sandboxed local page (no preload, no IPC, no scripts, strict CSP) so it adds
 * no attack surface.
 *
 * It is a normal, escapable window: maximized to fill the screen, but with the
 * standard minimize / maximize / close controls and a taskbar entry. It is
 * deliberately NOT a borderless always-on-top overlay — that variant could
 * trap the screen if the main window never became ready. Failure here is
 * swallowed: a cosmetic splash must never block the app from starting.
 */
function createSplashWindow(): void {
  try {
    splashWindow = new BrowserWindow({
      width: 1280,
      height: 800,
      minWidth: 400,
      minHeight: 300,
      show: false,
      backgroundColor: "#020617", // dark blue — no white flash before paint
      alwaysOnTop: true, // covers the main window during the brief handoff
      title: "KitBox",
      // Same hidden title bar + window-controls overlay as the main window, so
      // the splash always has working minimize / maximize / close buttons.
      titleBarStyle: "hidden",
      titleBarOverlay: {
        color: "#020617",
        symbolColor: "#94a3b8",
        height: 40,
      },
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        devTools: false,
      },
    });

    // Static local content only: deny every navigation, popup and webview.
    splashWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    splashWindow.webContents.on("will-navigate", (event) => event.preventDefault());
    splashWindow.webContents.on("will-attach-webview", (event) => event.preventDefault());

    splashWindow.once("ready-to-show", () => {
      splashShownAt = Date.now();
      splashWindow?.maximize(); // fill the screen, respecting the taskbar
      splashWindow?.show();
    });
    splashWindow.on("closed", () => {
      splashWindow = null;
      // If the splash is closed manually before the handoff, don't strand the
      // user on a still-hidden main window.
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
        mainWindow.show();
        mainWindow.focus();
      }
    });

    void splashWindow.loadFile(path.join(__dirname, "../splash/splash.html"));
  } catch {
    // Splash is purely cosmetic — never let its failure abort startup.
    splashWindow = null;
  }
}

/**
 * Dismisses the splash and reveals the main window. Idempotent and safe to call
 * with no splash present. Invoked from three places — the main window becoming
 * ready, a renderer load failure, and a hard timeout — so the splash can never
 * outlive startup and trap the screen.
 */
function dismissSplash(): void {
  if (splashDismissed) return;
  splashDismissed = true;

  if (mainWindow && !mainWindow.isDestroyed()) {
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  }

  if (!splashWindow || splashWindow.isDestroyed()) return;
  const splash = splashWindow;
  const FADE_MS = 420;
  const STEP_MS = 28;
  const steps = Math.max(1, Math.ceil(FADE_MS / STEP_MS));
  let step = 0;
  const timer = setInterval(() => {
    step += 1;
    if (splash.isDestroyed()) {
      clearInterval(timer);
      return;
    }
    splash.setOpacity(Math.max(0, 1 - step / steps));
    if (step >= steps) {
      clearInterval(timer);
      splash.close();
    }
  }, STEP_MS);
}

/**
 * Holds the splash for its minimum visible time once the main window has
 * finished loading, then dismisses it.
 */
function revealMainAfterSplash(): void {
  const elapsed = splashShownAt ? Date.now() - splashShownAt : SPLASH_MIN_VISIBLE_MS;
  setTimeout(dismissSplash, Math.max(0, SPLASH_MIN_VISIBLE_MS - elapsed));
}

function createWindow() {
  const isDevelopment = process.env.NODE_ENV === "development";
  registerVideoPreviewProtocol();
  registerAudioPreviewProtocol();

  mainWindow = new BrowserWindow({
    width: 1920,
    height: 1080,
    minWidth: 400,
    minHeight: 600,
    backgroundColor: "#020617",
    show: false,
    title: "KitBox",
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: "#020617", // Matches your dark background
      symbolColor: "#94a3b8", // Muted slate color for buttons
      height: 40,
    },
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
    autoHideMenuBar: true,
    icon: isDevelopment
      ? path.join(process.cwd(), "public", "icon.ico")
      : path.join(__dirname, "../dist/logo.png"),
  });

  // Apply a strict Content Security Policy (CSP)
  mainWindow.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        "Content-Security-Policy": [
          "default-src 'self'; " +
          (isDevelopment ? "script-src 'self' 'unsafe-inline'; " : "script-src 'self'; ") +
          "style-src 'self' 'unsafe-inline'; " +
          "img-src 'self' data: blob:; " +
          "media-src 'self' blob: app-video-preview: app-audio-preview:; " +
          (isDevelopment
            ? "connect-src 'self' http://localhost:5173 ws://localhost:5173; "
            : "connect-src 'self'; ") +
          "base-uri 'none'; " +
          "object-src 'none'; " +
          "frame-src 'none'; " +
          // pdfjs-dist and @imgly/background-removal-node use Web Workers; allow
          // worker scripts from the bundled app origin and the blob: URLs the
          // libraries construct from their worker source at runtime.
          "worker-src 'self' blob:;"
        ],
      },
    });
  });

  // safety against malicious popups
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });

  // safety against malicious navigation
  const appIndexFileUrl = pathToFileURL(path.join(__dirname, "../dist/index.html")).href;
  mainWindow.webContents.on("will-navigate", (event, url) => {
    const currentUrl = mainWindow?.webContents.getURL() ?? "";
    const allowed =
      (isDevelopment && url.startsWith("http://localhost:5173")) ||
      url === appIndexFileUrl ||
      url === currentUrl;
    if (!allowed) event.preventDefault();
  });
  mainWindow.webContents.on("will-attach-webview", (event) => event.preventDefault());
  mainWindow.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));

  // Register Handlers before loading the renderer so early page effects can invoke IPC safely.
  registerConverterHandlers();
  registerDownloaderHandlers();
  registerDialogHandlers(mainWindow);
  registerWindowHandlers(mainWindow);
  registerDocumentHandlers();
  registerVideoToolHandlers();
  registerAudioToolHandlers();
  registerAudioDenoiseHandlers();

  // Central cancellation dispatcher. Replaces multiple per-handler listeners
  // on the same channel — handlers now register their cancellable processes
  // via cancellationRegistry instead. See utils/cancellationRegistry.ts.
  ipcMain.on("cancel-convert", (event) => cancelForSender(event.sender.id));
  // safety against malicious file access
  ipcMain.handle("file:register", (event, filePath: string) => registerFilePath(event.sender.id, filePath));
  ipcMain.handle("open-external", (_, url: string) => {
    if (!isAllowedExternalUrl(url)) throw new Error("Blocked external URL.");
    return shell.openExternal(url);
  });

  if (isDevelopment) {
    mainWindow.loadURL("http://localhost:5173");
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, "../dist/index.html"));
  }

  mainWindow.maximize();
  mainWindow.once("ready-to-show", () => {
    revealMainAfterSplash();
  });
  // If the renderer fails to load, still tear the splash down rather than
  // leaving it up over a window that will never signal ready.
  mainWindow.webContents.on("did-fail-load", (_event, errorCode, _desc, _url, isMainFrame) => {
    if (isMainFrame && errorCode !== -3) dismissSplash();
  });

  if (isDevelopment) {
    mainWindow.webContents.on("before-input-event", (_, input) => {
      if (input.control && input.shift && input.key.toLowerCase() === "i") {
        mainWindow?.webContents.openDevTools();
      }
    });

    mainWindow.webContents.on("context-menu", (_, params) => {
      if (!mainWindow) return;
      Menu.buildFromTemplate([
        {
          label: "Inspect Element",
          click: () => {
            mainWindow?.webContents.inspectElement(params.x, params.y);
            mainWindow?.webContents.openDevTools();
          },
        },
      ]).popup({ window: mainWindow });
    });
  }
}

app.whenReady().then(() => {
  sweepStaleTrimPreviewFiles();
  createSplashWindow();
  createWindow();
  // Failsafe: whatever happens during startup, never let the splash linger.
  setTimeout(dismissSplash, SPLASH_MAX_VISIBLE_MS);
});

app.on("window-all-closed", () => {
  // Clearing preview tokens unlinks their backing temp files via the
  // PreviewTokenStore eviction callback. We still call the cleanup helpers
  // afterwards as a belt-and-braces sweep for any files registered without an
  // associated token.
  clearAllVideoPreviewTokens();
  clearAllAudioPreviewTokens();
  cleanupAllVideoTrimPreviewFiles();
  cleanupAllAudioTrimPreviewFiles();
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  clearAllVideoPreviewTokens();
  clearAllAudioPreviewTokens();
  cleanupAllVideoTrimPreviewFiles();
  cleanupAllAudioTrimPreviewFiles();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});
