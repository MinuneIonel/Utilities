// Electron main process: one window, native menus, and the file access a
// browser tab doesn't have. The UI itself is the Vite build in dist/.
import { BrowserWindow, ClipboardItem, Menu, app, clipboard, dialog, globalShortcut, ipcMain, nativeImage, net, protocol, session, shell, systemPreferences } from "electron";
import { constants, existsSync, readFileSync, writeFileSync } from "node:fs";
import { access, copyFile, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { USAGE, commandLinePaths, createRunSaves, findInputs, isRun, parseRunArgs, runAllowList } from "./cli.js";
import { foldersInGraph, isInside, KIND_EXTS, listFolder, runFileName } from "./folder-list.js";
import { createRecent, graphPathsIn, isGraphPath, mediaPathsIn, recentLabel } from "./graph-files.js";
import { consentText, pathsInGraph } from "./local-files.js";
import { registerModels } from "./models.js";
import { createPathSet } from "./path-set.js";
import { serveRange } from "./range.js";
import {
  MAX_COPY_TEXT_BYTES,
  copyKindForPath,
  isAllowedWrittenPath,
  isSafeSaveName,
  isSafeToOpenPath,
  saveTarget,
  saveFoldersInGraph,
  stripUntrustedSignIn,
  subFolder,
} from "./save-policy.js";
import { createScratch } from "./scratch.js";
import { killAllTools, registerTools } from "./tools.js";
import { registerSyphon } from "./syphon.js";
import { createTray } from "./tray.js";
import { registerUpdater } from "./updater.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, "../dist");
const devUrl = app.isPackaged ? undefined : process.env.TOOLBOX_DEV_URL;

// A real origin for the UI (instead of file://) so module workers and wasm load normally.
protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

// WebAssembly threads need SharedArrayBuffer, which a page only gets when it is cross-origin
// isolated. The UI only ever loads its own files, so it's turned on for the whole app: Remove
// background's model then uses every CPU core on computers where it can't use the GPU.
app.commandLine.appendSwitch("enable-features", "SharedArrayBuffer");

// Toolbox --run graph.toolbox: runs the graph in a hidden window and exits (see startRun and cli.js).
const runArgs = isRun(process.argv) ? parseRunArgs(process.argv, process.cwd(), os.homedir()) : null;

// One Toolbox at a time (per profile): opening a graph file while it runs shows it in a tab of
// the running one (see second-instance below) instead of starting another. A --run isn't one:
// it runs beside an open Toolbox, and never asks it to open the graph.
const firstInstance = runArgs ? true : app.requestSingleInstanceLock();
if (!firstInstance) app.quit();

// TOOLBOX_HIDDEN=1: the whole app works, but its window, Dock icon and menu bar icon never show and it
// never comes to the front. The checks in test/e2e use it, so they can run while someone works.
const hidden = process.env.TOOLBOX_HIDDEN === "1";
if (hidden && process.platform === "darwin") app.setActivationPolicy("accessory");

/** No dialogs in a run from the command line: nobody is there to answer them. */
function noDialogs() {
  if (runArgs) throw new Error("Toolbox can't ask anything in a run from the command line");
}

/** Files a run from the command line may read, for that run only: the ones its command line and graph name. */
let runAllowed = (_p) => false;
/** In a --run: the folders it may list (given with --input, or named by the graph's Folder of files nodes). */
let runFolders = [];
/** In a --run: the folders Save nodes may write into (given with --out, --set, or named in the graph). */
let runSaveFolders = [];

/** @type {BrowserWindow | null} */
let win = null;

/** Permissions the UI uses. Anything else a page asks for is refused. */
const ALLOWED = new Set(["media", "fullscreen", "clipboard-sanitized-write"]);

/** Webcam nodes need the camera, and the microphone to record sound; macOS asks the user once for each. */
function allowCamera() {
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => ALLOWED.has(permission));
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    if (!ALLOWED.has(permission)) return callback(false);
    if (permission !== "media" || process.platform !== "darwin") return callback(true);
    const kinds = "mediaTypes" in details && details.mediaTypes?.length ? details.mediaTypes : ["video"];
    Promise.all(kinds.map((k) => systemPreferences.askForMediaAccess(k === "audio" ? "microphone" : "camera"))).then(
      (ok) => callback(ok.every(Boolean)),
      () => callback(false),
    );
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: !hidden,
    title: "Toolbox",
    backgroundColor: "#111214",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    // Centred in the 52 px top bar.
    trafficLightPosition: { x: 18, y: 19 },
    webPreferences: { preload: path.join(here, "preload.cjs"), contextIsolation: true, sandbox: true, backgroundThrottling: !hidden },
  });
  win.loadURL(devUrl ?? "app://toolbox/index.html");
  // Graph files and media drops wait until the page (again, after a reload) says it's listening for them.
  windowListening = false;
  mediaListening = false;
  win.webContents.on("did-start-loading", () => {
    windowListening = false;
    mediaListening = false;
  });
  // A file dropped outside the canvas would otherwise replace the app with that file,
  // losing the graph; links open in the browser instead of a bare window.
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.on("will-attach-webview", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.on("closed", () => (win = null));
}

const send = (command) => win?.webContents.send("menu", command);

function buildMenu() {
  const isMac = process.platform === "darwin";
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const template = [
    ...(isMac ? [{ role: "appMenu" }] : []),
    {
      label: "File",
      submenu: [
        { label: "New Graph", accelerator: "CmdOrCtrl+N", click: () => send("new") },
        { label: "Open Graph…", accelerator: "CmdOrCtrl+O", click: () => send("open") },
        { label: "Open Recent", submenu: recentMenu() },
        { type: "separator" },
        { label: "Save Graph", accelerator: "CmdOrCtrl+S", click: () => send("save") },
        { label: "Save Graph As…", accelerator: "Shift+CmdOrCtrl+S", click: () => send("saveAs") },
        { label: "Save as Simple Tool…", click: () => send("pinTool") },
        { label: "Close Graph", accelerator: "CmdOrCtrl+W", click: () => send("closeTab") },
        { type: "separator" },
        { label: "Render", accelerator: "CmdOrCtrl+R", click: () => send("render") },
        { type: "separator" },
        // ⌘W closes a graph's tab now, so closing the window moves to ⇧⌘W.
        isMac ? { role: "close", accelerator: "Shift+CmdOrCtrl+W" } : { role: "quit" },
      ],
    },
    {
      // The graph has its own undo, copy and paste; text fields keep the usual ones (the window decides which).
      label: "Edit",
      submenu: [
        { label: "Undo", accelerator: "CmdOrCtrl+Z", click: () => send("undo") },
        { label: "Redo", accelerator: isMac ? "Shift+CmdOrCtrl+Z" : "CmdOrCtrl+Y", click: () => send("redo") },
        { type: "separator" },
        { label: "Cut", accelerator: "CmdOrCtrl+X", click: () => send("cut") },
        { label: "Copy", accelerator: "CmdOrCtrl+C", click: () => send("copy") },
        { label: "Paste", accelerator: "CmdOrCtrl+V", click: () => send("paste") },
        { label: "Duplicate", accelerator: "CmdOrCtrl+D", click: () => send("duplicate") },
        { label: "Select All", accelerator: "CmdOrCtrl+A", click: () => send("selectAll") },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload", accelerator: "CmdOrCtrl+Shift+R" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    // Spelled out, as the default one closes the window with Ctrl+W on Windows and Linux.
    { role: "windowMenu", submenu: isMac ? [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "front" }] : [{ role: "minimize" }] },
    {
      role: "help",
      submenu: [
        { label: "Tutorial", click: () => send("tutorial") },
        { label: "Workflows…", click: () => send("workflows") },
        { type: "separator" },
        { label: "Check for Updates…", click: () => send("checkUpdate") },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** File > Open Recent: the last graphs opened or saved. */
function recentMenu() {
  const list = recent().list();
  if (!list.length) return [{ label: "No recent graphs", enabled: false }];
  return [
    ...list.map((p) => ({ label: recentLabel(p, app.getPath("home")), click: () => openFromOutside(p) })),
    { type: "separator" },
    {
      label: "Clear Menu",
      click: () => {
        recent().clear();
        if (process.platform !== "linux") app.clearRecentDocuments();
        buildMenu();
      },
    },
  ];
}

/** `name` in `folder`, or "name (2).ext" and so on when that's taken. */
async function freeName(folder, name) {
  const ext = path.extname(name);
  const stem = path.basename(name, ext);
  for (let n = 1; ; n++) {
    const p = path.join(folder, n === 1 ? name : `${stem} (${n})${ext}`);
    if (!(await exists(p))) return p;
  }
}

const exists = (p) => access(p).then(() => true, () => false);

/** Every file Toolbox wrote. A graph file can name any path in `lastSaved`, so a Save node only replaces one that's also here. */
let written;
const writtenFiles = () => (written ??= createPathSet(path.join(app.getPath("userData"), "written-files.json")));

/** Folders Save nodes may write into: Downloads, folders picked in a dialog, or safe folders named in opened graphs. */
const allowedSaveFile = () => path.join(app.getPath("userData"), "allowed-save-folders.json");
let allowedSaves;
let adoptSaveFolders;
const allowedSaveFolders = () => {
  if (!allowedSaves) {
    adoptSaveFolders = !existsSync(allowedSaveFile());
    allowedSaves = createPathSet(allowedSaveFile(), 500);
  }
  return allowedSaves;
};

/** Where big results wait on disk (see scratch.js); made when the app starts. */
let scratchFolder;
const scratch = () => (scratchFolder ??= createScratch(app.getPath("temp")));

/**
 * Writes a file for a Save node: `data` is its bytes, or `{ fromPath }` for a result waiting in the
 * scratch folder, which is copied (not moved: the same result can feed another Save node, and stays
 * cached). With a folder, `opts.exists` says what happens when the name is taken (see save-policy.js);
 * `opts.own` lists the files this Save node wrote before, the only ones it may replace. `opts.sub` is
 * a sub-folder of `folder` the file goes in (a batch from a folder with sub-folders), never above it.
 * Returns where the file is and whether the old one was kept, or null if cancelled.
 */
ipcMain.handle("save-file", async (_e, name, data, folder, opts = {}) => {
  const from = data && typeof data === "object" && !ArrayBuffer.isView(data) && "fromPath" in data ? data.fromPath : undefined;
  // Only Toolbox's own results are copied by path: the window never names any other file.
  if (from !== undefined && !scratch().inside(from)) throw new Error("Toolbox can only save its own results by path");
  // Another app can take a free name between the check and the write.
  const put = (to, exclusive = false) => from !== undefined
    ? copyFile(from, to, exclusive ? constants.COPYFILE_EXCL : 0)
    : writeFile(to, data, { flag: exclusive ? "wx" : "w" });
  const baseName = path.basename(String(name ?? ""));
  if (!isSafeSaveName(baseName)) throw new Error("Toolbox can't save a file with that name");
  let target;
  let edited = false;
  if (folder) {
    const rootFolder = path.resolve(String(folder));
    if (!allowedSaveFolders().has(rootFolder) && !runSaveFolders.includes(rootFolder)) {
      throw new Error("Choose a folder to save in first");
    }
    folder = subFolder(rootFolder, opts.sub);
    await mkdir(folder, { recursive: true });
    const plan = await saveTarget(folder, baseName, opts, writtenFiles(), exists, freeName);
    target = plan.path;
    if (plan.kept) return plan;
    edited = !!plan.edited;
    if (plan.replace) {
      // Check again after copying: a large video can take a while to write.
      const part = `${target}.${crypto.randomUUID()}.part`;
      try {
        await put(part, true);
        if (!(await writtenFiles().unchanged(target))) {
          edited = true;
          target = await freeName(folder, baseName);
        }
        await rename(part, target);
      } catch (e) {
        await rm(part, { force: true });
        throw e;
      }
    } else {
      await put(target, true);
    }
  } else {
    noDialogs();
    // The system's save dialog asks about replacing by itself.
    const r = await dialog.showSaveDialog(win, { defaultPath: name });
    if (r.canceled || !r.filePath) return null;
    target = r.filePath;
    await put(target);
  }
  await writtenFiles().rememberWrite(target);
  return { path: target, kept: false, ...(edited ? { edited } : {}) };
});

// Results the graph worker streams to disk (an encoded video), written chunk by chunk.
ipcMain.handle("scratch-open", (_e, id, name) => scratch().open(String(id), String(name)));
ipcMain.handle("scratch-write", (_e, id, chunk, position) => scratch().write(String(id), chunk, position));
ipcMain.handle("scratch-close", (_e, id) => scratch().close(String(id)));
// Results the worker no longer holds; paths outside the scratch folder are ignored.
ipcMain.handle("scratch-delete", (_e, paths) => scratch().remove(paths));

// Simple view saves here until a folder is picked.
ipcMain.handle("default-folder", () => {
  const d = app.getPath("downloads");
  allowedSaveFolders().add(d);
  return d;
});

ipcMain.handle("choose-folder", async () => {
  noDialogs();
  const r = await dialog.showOpenDialog(win, { properties: ["openDirectory", "createDirectory"] });
  const chosen = r.canceled ? null : r.filePaths[0];
  if (chosen) allowedSaveFolders().add(chosen);
  return chosen;
});

/**
 * Folders the person chose for a "Folder of files" node, or agreed to when a graph named them: the
 * window may list them and read the files in them (and nothing above them). Kept across restarts.
 */
let allowedDirs;
const allowedFolders = () => (allowedDirs ??= createPathSet(path.join(app.getPath("userData"), "allowed-folders.json"), 500));

// A folder to read files from, chosen in the system's dialog: that choice is what lets the window read it.
ipcMain.handle("choose-input-folder", async () => {
  const r = await dialog.showOpenDialog(win, { properties: ["openDirectory"] });
  const f = r.canceled ? undefined : r.filePaths[0];
  if (!f) return null;
  allowedFolders().add(f);
  return f;
});

/** Whether the window may read `p`: it's inside a folder the person chose (links followed, so none lead out). */
async function inAllowedFolder(p) {
  if (typeof p !== "string" || !path.isAbsolute(p)) return false;
  const real = await realpath(p).catch(() => null);
  if (!real) return false;
  for (const dir of allowedFolders().list()) {
    const realDir = await realpath(dir).catch(() => null);
    if (realDir && isInside(realDir, real)) return true;
  }
  return false;
}

/**
 * What's in a folder the person chose: the files of one kind, filtered by name, sorted. A folder
 * that isn't there is `missing`; one Toolbox wasn't given is `refused`, and listed for nobody.
 */
ipcMain.handle("list-folder", async (_e, req = {}) => {
  const folder = typeof req?.folder === "string" ? req.folder : "";
  if (!folder || !path.isAbsolute(folder)) return { entries: [], more: false, refused: true };
  const realTarget = await realpath(folder).catch(() => null);
  let permitted = allowedFolders().has(folder);
  if (!permitted && realTarget) {
    for (const d of runFolders) {
      const realD = await realpath(d).catch(() => path.resolve(d));
      if (realD === realTarget || isInside(realD, realTarget)) {
        permitted = true;
        break;
      }
    }
  }
  if (!permitted) return { entries: [], more: false, refused: true };
  const s = await stat(folder).catch(() => null);
  if (!s?.isDirectory()) return { entries: [], more: false, missing: true };
  const exts = KIND_EXTS[req.kind] ?? KIND_EXTS.images;
  return listFolder(folder, { exts, pattern: typeof req.pattern === "string" ? req.pattern : "", recursive: !!req.recursive });
});

/**
 * Which files a "Folder of files" node already did, with "Only new files" on (path -> modified
 * time), in userData/folder-runs/: one file per graph (or tab) and node.
 */
const runFile = (key) => path.join(app.getPath("userData"), "folder-runs", runFileName(String(key)));
const readRuns = async (key) => {
  try {
    const done = JSON.parse(await readFile(runFile(key), "utf8"))?.done;
    return done && typeof done === "object" ? done : {};
  } catch {
    return {};
  }
};
ipcMain.handle("folder-runs-get", (_e, key) => readRuns(key));
ipcMain.handle("folder-runs-add", async (_e, key, done) => {
  const next = await readRuns(key);
  for (const [p, t] of Object.entries(done && typeof done === "object" ? done : {})) if (path.isAbsolute(p) && typeof t === "number") next[p] = t;
  const f = runFile(key);
  await mkdir(path.dirname(f), { recursive: true });
  await writeGraph(f, JSON.stringify({ key: String(key), done: next }));
});
ipcMain.handle("folder-runs-clear", (_e, key) => rm(runFile(key), { force: true }));

/**
 * The files the window may read back by path: ones the person dropped or chose, or agreed to when a
 * graph named them. Kept across restarts, so the autosaved graph's files come back.
 */
const allowedFile = () => path.join(app.getPath("userData"), "allowed-files.json");
let allowed;
/** True on the first launch with an allow-list, when the autosaved graph's files are adopted once. */
let adoptAutosave;
const allowedFiles = () => {
  if (!allowed) {
    adoptAutosave = !existsSync(allowedFile());
    allowed = createPathSet(allowedFile());
  }
  return allowed;
};
const isFile = (p) => stat(p).then((s) => s.isFile(), () => false);

// A file dropped or chosen in the window (the preload's pathForFile; only a real drop or dialog makes a File).
ipcMain.on("local-allow", (_e, p) => allowedFiles().add(p));
// Graphs autosaved before Toolbox kept this list: their files were the person's own drops.
// The window sends every open graph (one per tab), or a single one from before tabs.
ipcMain.handle("adopt-autosave", (_e, texts) => {
  allowedFiles();
  allowedSaveFolders();
  const list = (Array.isArray(texts) ? texts : [texts]).filter((t) => typeof t === "string");
  if (adoptAutosave && list.length) {
    adoptAutosave = false;
    allowed.add(...list.flatMap((t) => pathsInGraph(t)));
    // Written even when empty: this happens once, so a graph opened later without its files isn't adopted next launch.
    allowed.save();
  }
  if (adoptSaveFolders && list.length) {
    adoptSaveFolders = false;
    allowedSaves.add(...list.flatMap((t) => saveFoldersInGraph(t)));
    allowedSaves.save();
  }
});

/** Graph files the person picked in an open or save dialog (or opened with Toolbox): the only ones Save writes over without asking. */
let graphFilesSet;
const graphFiles = () => (graphFilesSet ??= createPathSet(path.join(app.getPath("userData"), "graph-files.json")));
/** File > Open Recent. */
let recentList;
const recent = () => (recentList ??= createRecent(path.join(app.getPath("userData"), "recent.json")));

/** A graph file was opened or saved: Save may write over it from now on, and it goes to the top of Open Recent. */
function rememberGraph(p) {
  graphFiles().add(p);
  recent().add(p);
  if (process.platform !== "linux") app.addRecentDocument(p);
  buildMenu();
}

/**
 * Reads a graph file for the window. A graph from someone else can name any file, so this asks
 * before the window may read the ones it doesn't know. Every way of opening a graph comes here:
 * the Open dialog, Open Recent, and files opened with Toolbox from outside.
 */
async function readGraphFile(p) {
  let text = await readFile(p, "utf8");
  const trustedGraph = graphFiles().has(p);
  const named = pathsInGraph(text).filter((f) => !allowedFiles().has(f));
  const wanted = (await Promise.all(named.map(async (f) => ((await isFile(f)) ? f : null)))).filter(Boolean);
  // A "Folder of files" node reads every file in its folder, so a folder is asked about the same way.
  const dirs = foldersInGraph(text).filter((f) => !allowedFolders().has(f));
  const isDir = (f) => stat(f).then((s) => s.isDirectory(), () => false);
  const wantedDirs = (await Promise.all(dirs.map(async (f) => ((await isDir(f)) ? f : null)))).filter(Boolean);
  if (wanted.length || wantedDirs.length) {
    const { response } = await dialog.showMessageBox(win, {
      type: "question",
      ...consentText(wanted, 8, wantedDirs),
      buttons: ["Use them", "Open without files"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) {
      allowedFiles().add(...wanted);
      allowedFolders().add(...wantedDirs);
    }
  }
  allowedSaveFolders().add(...saveFoldersInGraph(text));
  if (!trustedGraph) text = stripUntrustedSignIn(text);
  rememberGraph(p);
  return { name: path.basename(p), path: p, text };
}

ipcMain.handle("open-graph", async () => {
  noDialogs();
  const r = await dialog.showOpenDialog(win, {
    properties: ["openFile"],
    filters: [{ name: "Toolbox graph", extensions: ["toolbox", "json"] }],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  return readGraphFile(r.filePaths[0]);
});

/** Writes a graph file next to its old self first, so a failed write never loses the old one. */
async function writeGraph(p, text) {
  const part = `${p}.${process.pid}.part`;
  try {
    await writeFile(part, text, "utf8");
    await rename(part, p);
  } catch (e) {
    await rm(part, { force: true });
    throw e;
  }
}

ipcMain.handle("save-graph", async (_e, text, suggestedName) => {
  noDialogs();
  const r = await dialog.showSaveDialog(win, {
    defaultPath: suggestedName,
    filters: [{ name: "Toolbox graph", extensions: ["toolbox"] }],
  });
  if (r.canceled || !r.filePath) return null;
  await writeGraph(r.filePath, String(text));
  rememberGraph(r.filePath);
  return r.filePath;
});

// Save over a graph's own file without a dialog: only one the person picked before, never any path the window names.
ipcMain.handle("save-graph-to", async (_e, p, text) => {
  if (typeof p !== "string" || !graphFiles().has(p)) throw new Error("Toolbox can only save over graph files you opened or saved");
  await writeGraph(p, String(text));
  rememberGraph(p);
});

/** A question from the window, with its own answers; resolves with the index of the button pressed. */
ipcMain.handle("ask", async (_e, message, detail, buttons) => {
  noDialogs();
  const list = Array.isArray(buttons) && buttons.length ? buttons.slice(0, 4).map(String) : ["OK"];
  const { response } = await dialog.showMessageBox(win, {
    type: "question",
    message: String(message),
    detail: String(detail ?? ""),
    buttons: list,
    defaultId: 0,
    cancelId: list.length - 1,
  });
  return response;
});

/** Whether the page is ready for graph files from outside; until then they wait in `waiting`. */
let windowListening = false;
let waiting = [];
/** Whether the page is ready for media files dropped on the Dock/tray or opened via Finder; until then they wait here. */
let mediaListening = false;
let waitingMedia = [];
/** One at a time, so their questions about files don't pile up on top of each other. */
let opening = Promise.resolve();

function showAndFocus() {
  if (!win && app.isReady() && !runArgs) createWindow();
  if (!win) return;
  comeForward();
}

function comeForward() {
  if (!win || hidden) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** Routes media files or a folder dropped on the Dock/tray or opened via "Open With" into Simple Home. */
async function openMediaFromOutside(paths) {
  const clean = paths.filter((p) => typeof p === "string" && p.length > 0).map((p) => path.resolve(p));
  if (!clean.length) return;
  const resolvedFiles = [];
  let folderPath = null;
  for (const p of clean) {
    const s = await stat(p).catch(() => null);
    if (!s) continue;
    if (s.isDirectory()) {
      folderPath = p;
      allowedFolders().add(p);
      break;
    }
    if (s.isFile()) {
      allowedFiles().add(p);
      resolvedFiles.push(p);
    }
  }
  const payload = folderPath ? { paths: [folderPath], isDir: true } : resolvedFiles.length ? { paths: resolvedFiles, isDir: false } : null;
  if (!payload) return;
  if (!win || !mediaListening) {
    waitingMedia.push(payload);
    if (app.isReady() && !win && !runArgs) createWindow();
    return;
  }
  showAndFocus();
  win.webContents.send("open-media-files", payload);
}

/** Opens a graph file in a tab: from Open Recent, a double-click in the Finder or Explorer, or the command line. */
function openFromOutside(p) {
  if (!win || !windowListening) {
    waiting.push(p);
    return;
  }
  opening = opening.then(async () => {
    if (!win) return void waiting.push(p);
    comeForward();
    try {
      win.webContents.send("open-file", await readGraphFile(p));
    } catch {
      recent().remove(p);
      buildMenu();
      await dialog.showMessageBox(win, { type: "warning", message: `Couldn't open ${path.basename(p)}`, detail: "It may have been moved or deleted." });
    }
  });
}

ipcMain.handle("open-file-ready", () => {
  windowListening = true;
  const list = waiting;
  waiting = [];
  for (const p of list) openFromOutside(p);
});

ipcMain.handle("open-media-ready", () => {
  mediaListening = true;
  const list = waitingMedia;
  waitingMedia = [];
  for (const payload of list) {
    showAndFocus();
    win?.webContents.send("open-media-files", payload);
  }
});

// macOS hands over files opened with Toolbox (a double-click, or dropped on the Dock icon) this way, even before the app is ready.
const dockMedia = [];
let dockTimer;
app.on("open-file", (e, p) => {
  e.preventDefault();
  if (isGraphPath(p)) openFromOutside(p);
  else {
    // Finder sends a separate event for each file in one drop.
    dockMedia.push(p);
    clearTimeout(dockTimer);
    dockTimer = setTimeout(() => void openMediaFromOutside(dockMedia.splice(0)), 150);
  }
});

// Windows and Linux start a second Toolbox with the file's path; it quits at once and the path arrives here.
app.on("second-instance", (_e, argv, cwd) => {
  comeForward();
  for (const p of graphPathsIn(argv.slice(1), cwd)) openFromOutside(p);
  const media = mediaPathsIn(argv.slice(1), cwd);
  if (media.length) void openMediaFromOutside(media);
});

// ------------------------------------------------------------ Desktop prefs, Tray & opt-in Global Shortcut

const DEFAULT_SHORTCUT = "CommandOrControl+Shift+Space";
const DEFAULT_PREFS = { quickLaunchShortcut: "", showTray: true };
let desktopPrefs = null;
let trayHandle = null;
/** Top 5 recent Simple View tools mirrored into the system tray menu. */
let recentTools = [];

function prefsFile() {
  return path.join(app.getPath("userData"), "prefs.json");
}

function readDesktopPrefs() {
  if (desktopPrefs) return desktopPrefs;
  try {
    const raw = JSON.parse(readFileSync(prefsFile(), "utf8"));
    desktopPrefs = {
      quickLaunchShortcut: typeof raw?.quickLaunchShortcut === "string" ? raw.quickLaunchShortcut : "",
      showTray: typeof raw?.showTray === "boolean" ? raw.showTray : true,
    };
  } catch {
    desktopPrefs = { ...DEFAULT_PREFS };
  }
  return desktopPrefs;
}

function writeDesktopPrefs(patch) {
  const cur = readDesktopPrefs();
  desktopPrefs = {
    quickLaunchShortcut: typeof patch?.quickLaunchShortcut === "string" ? patch.quickLaunchShortcut : cur.quickLaunchShortcut,
    showTray: typeof patch?.showTray === "boolean" ? patch.showTray : cur.showTray,
  };
  try {
    writeFileSync(prefsFile(), JSON.stringify(desktopPrefs, null, 2), "utf8");
  } catch {
    /* ignore */
  }
  applyDesktopPrefs();
  return desktopPrefs;
}

function applyDesktopPrefs() {
  if (runArgs || !app.isReady()) return;
  const prefs = readDesktopPrefs();
  try {
    globalShortcut.unregisterAll();
    if (prefs.quickLaunchShortcut) {
      globalShortcut.register(prefs.quickLaunchShortcut, () => {
        showAndFocus();
        send("quickLaunch");
      });
    }
  } catch {
    /* shortcut may be invalid or unavailable in headless CI */
  }
  if (prefs.showTray && !trayHandle && !hidden) {
    const iconName = process.platform === "darwin" ? "trayTemplate.png" : "icon.png";
    trayHandle = createTray({
      iconPath: path.resolve(here, "../build", iconName),
      onShow: () => showAndFocus(),
      onDropFiles: (files) => void openMediaFromOutside(files),
      getPrefs: readDesktopPrefs,
      getRecentTools: () => recentTools,
      onOpenTool: (id) => {
        showAndFocus();
        win?.webContents.send("open-tool", String(id));
      },
      onToggleShortcut: () => {
        const cur = readDesktopPrefs();
        writeDesktopPrefs({ quickLaunchShortcut: cur.quickLaunchShortcut ? "" : DEFAULT_SHORTCUT });
      },
      onQuit: () => app.quit(),
    });
  } else if (!prefs.showTray && trayHandle) {
    trayHandle.destroy();
    trayHandle = null;
  } else {
    trayHandle?.refreshMenu();
  }
}

ipcMain.handle("get-prefs", () => readDesktopPrefs());
ipcMain.handle("set-prefs", (_e, patch) => writeDesktopPrefs(patch));
ipcMain.on("set-recent-tools", (_e, list) => {
  if (!Array.isArray(list)) return;
  recentTools = list
    .filter((x) => x && typeof x.id === "string" && typeof x.title === "string" && x.id.length > 0 && x.title.length > 0)
    .slice(0, 5)
    .map((x) => ({ id: x.id.slice(0, 80), title: x.title.slice(0, 80) }));
  trayHandle?.refreshMenu();
});

// shell.openPath runs whatever it's given, so only files Toolbox wrote.
ipcMain.handle("reveal", (_e, p) => {
  if (writtenFiles().has(p) && !hidden) shell.showItemInFolder(p);
});
ipcMain.handle("open-path", async (_e, p) => {
  if (!writtenFiles().has(p)) return "Toolbox didn't write that file";
  if (!isSafeToOpenPath(p)) return "Toolbox won't run executable files; use Show in folder instead";
  return shell.openPath(p);
});

// Copy a Toolbox-written image or text output straight to the system clipboard.
ipcMain.handle("copy-output", async (_e, p) => {
  if (!isAllowedWrittenPath(p, (x) => writtenFiles().has(x))) throw new Error("Toolbox didn't write that file");
  const resolved = path.resolve(p);
  if (!existsSync(resolved)) throw new Error("File no longer exists");
  const kind = copyKindForPath(resolved);
  if (kind === "image") {
    const img = nativeImage.createFromPath(resolved);
    if (img.isEmpty()) throw new Error("Couldn't read image for clipboard");
    if (typeof clipboard.writeImage === "function") {
      clipboard.writeImage(img);
    } else {
      await clipboard.write([new ClipboardItem({ "image/png": new Blob([img.toPNG()], { type: "image/png" }) })]);
    }
    return { kind: "image" };
  }
  if (kind === "text") {
    const s = await stat(resolved);
    if (s.size > MAX_COPY_TEXT_BYTES) throw new Error("Text file is too large to copy");
    await clipboard.writeText(await readFile(resolved, "utf8"));
    return { kind: "text" };
  }
  throw new Error("Only image and text outputs can be copied");
});

// Native OS drag-out of a Toolbox-written output file into Figma, Premiere, Finder, etc.
ipcMain.on("start-drag", async (e, p) => {
  if (!isAllowedWrittenPath(p, (x) => writtenFiles().has(x))) return;
  const resolved = path.resolve(p);
  if (!existsSync(resolved)) return;
  let icon;
  try {
    if (copyKindForPath(resolved) === "image") {
      const img = nativeImage.createFromPath(resolved);
      if (!img.isEmpty()) icon = img.resize({ width: 64 });
    }
    if (!icon || icon.isEmpty()) icon = await app.getFileIcon(resolved, { size: "normal" });
  } catch {
    icon = nativeImage.createEmpty();
  }
  if (icon && !icon.isEmpty()) {
    e.sender.startDrag({ file: resolved, icon });
  } else {
    const fallback = nativeImage.createFromPath(path.resolve(here, "../build/icon.png")).resize({ width: 48 });
    e.sender.startDrag({ file: resolved, icon: fallback });
  }
});

/** Edit menu commands for text fields, which the window hands back when one has focus. */
const TEXT_EDITS = new Set(["undo", "redo", "cut", "copy", "paste", "selectAll"]);
ipcMain.handle("edit-text", (e, command) => {
  if (TEXT_EDITS.has(command)) e.sender[command]();
});

const APP_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self' data: blob: https://github.com https://*.githubusercontent.com; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

/** Adds security headers to a Response without consuming its body stream. */
function withHeaders(res, extra) {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/**
 * A file the window was given, read again from disk; anything else is refused. With a Range
 * header only that part is sent, so a long video is read as it's needed rather than whole.
 */
async function readLocal(p, range) {
  if (!allowedFiles().has(p) && !runAllowed(p) && !(await inAllowedFolder(p))) return new Response("Toolbox wasn't given this file", { status: 403 });
  if (!(await isFile(p))) return new Response("Not found", { status: 404 });
  const res = range ? await serveRange(p, range) : await net.fetch(pathToFileURL(p).toString());
  return withHeaders(res, { "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox" });
}

/** A result in the scratch folder, by its file name; nothing outside that folder. */
async function readScratch(name, range) {
  const p = path.join(scratch().dir, name);
  if (!name || name !== path.basename(name) || !scratch().inside(p) || !(await isFile(p))) return new Response("Not found", { status: 404 });
  const res = await serveRange(p, range);
  return withHeaders(res, { "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox" });
}

/** The app's own pages and files, and the files on disk it may read (app://toolbox/…). */
async function serveApp(req) {
  const { pathname } = new URL(req.url);
  // Files dropped into a graph earlier, read again from where they are on disk.
  const range = req.headers.get("range");
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  if (pathname.startsWith("/@local/")) return readLocal(decoded.slice("/@local/".length), range);
  // Big results waiting on disk (an encoded video, a download), read a piece at a time.
  if (pathname.startsWith("/@scratch/")) return readScratch(decoded.slice("/@scratch/".length), range);
  const file = path.normalize(path.join(dist, decoded));
  if (!file.startsWith(dist + path.sep)) return new Response("Not found", { status: 404 });
  const res = await net.fetch(pathToFileURL(file).toString());
  return file.endsWith(".html") ? withHeaders(res, { "Content-Security-Policy": APP_CSP, "X-Content-Type-Options": "nosniff" }) : res;
}

/** Saves now what the app remembers, kills running tools, and removes the scratch folder. */
function cleanUp() {
  try {
    globalShortcut.unregisterAll();
  } catch {
    /* ignore */
  }
  trayHandle?.destroy();
  trayHandle = null;
  killAllTools();
  written?.flush();
  allowed?.flush();
  allowedDirs?.flush();
  allowedSaves?.flush();
  graphFilesSet?.flush();
  scratchFolder?.clear();
}

/** Exits with `code` once what was printed has gone out. */
function exitWith(code) {
  cleanUp();
  process.stdout.write("", () => process.stderr.write("", () => app.exit(code)));
}

/**
 * Toolbox --run: the graph runs in a hidden window (src/headless.ts), which reports progress lines
 * and the result here. Exit code 0 when it worked, 1 when a node failed, 2 for bad arguments or a
 * graph file that can't be read. No menu, no updates, no dialogs.
 */
async function startRun(run) {
  const fail = (message, code) => {
    process.stderr.write(`${message}\n`);
    exitWith(code);
  };
  if ("error" in run) return fail(`${run.error}\n\n${USAGE}`, 2);
  let graphText;
  try {
    graphText = await readFile(run.graph, "utf8");
  } catch {
    return fail(`Can't read ${run.graph}`, 2);
  }
  const checked = findInputs(run.inputs);
  if ("error" in checked) return fail(checked.error, 2);
  const { inputs } = checked;
  // The person chose to run this graph with these files: it may read them, this time only (nothing is added to allowed-files.json).
  // The run may read what its command line names, and what the graph it was told to run names.
  runFolders = [...inputs.filter((i) => i.dir).map((i) => i.path), ...foldersInGraph(graphText)];
  runAllowed = runAllowList([...commandLinePaths(run, inputs), ...pathsInGraph(graphText)], runFolders);
  const setFolders = run.sets.filter((s) => s.param === "folder" && typeof s.value === "string" && path.isAbsolute(s.value)).map((s) => path.resolve(s.value));
  runSaveFolders = [...new Set([run.out, ...saveFoldersInGraph(graphText), ...setFolders].filter(Boolean).map((d) => path.resolve(d)))];
  const saves = createRunSaves(path.join(app.getPath("userData"), "run-saves.json"));
  const request = { graphText, graphPath: run.graph, sets: run.sets, inputs, out: run.out, own: saves.get(run.graph) };

  // Its own session, kept in memory: a run beside an open Toolbox doesn't share (or change) its storage.
  const ses = session.fromPartition("toolbox-run");
  ses.protocol.handle("app", serveApp);
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  win = new BrowserWindow({
    show: false,
    webPreferences: { preload: path.join(here, "preload.cjs"), contextIsolation: true, sandbox: true, session: ses, backgroundThrottling: false },
  });
  const wc = win.webContents;
  wc.on("will-navigate", (e) => e.preventDefault());
  wc.on("will-attach-webview", (e) => e.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.on("render-process-gone", (_e, d) => fail(`Toolbox stopped unexpectedly (${d.reason})`, 1));
  wc.on("did-fail-load", (_e, _code, desc) => fail(`Toolbox couldn't start (${desc})`, 1));
  let sent = false;
  ipcMain.on("headless-ready", (e) => {
    if (e.sender !== wc || sent) return;
    sent = true;
    wc.send("headless-run", request);
  });
  ipcMain.on("headless-log", (e, line) => {
    if (e.sender === wc && !run.quiet) process.stdout.write(`${String(line)}\n`);
  });
  ipcMain.on("headless-done", (e, result) => {
    if (e.sender !== wc) return;
    const files = Array.isArray(result?.files) ? result.files : [];
    for (const f of files) process.stdout.write(f.kept ? `Kept ${f.path} (already there)\n` : `Saved ${f.path}\n`);
    /** @type {Record<string, string[]>} */
    const byNode = {};
    for (const f of files) if (!f.kept) (byNode[f.nodeId] ??= []).push(f.path);
    if (Object.keys(byNode).length) saves.set(run.graph, byNode);
    const code = [0, 1, 2].includes(result?.code) ? result.code : 1;
    if (code !== 0) process.stderr.write(`${result?.error || "The graph didn't run"}\n`);
    exitWith(code);
  });
  win.loadURL(`${devUrl ?? "app://toolbox/index.html"}?headless=1`);
}

app.whenReady().then(() => {
  if (!firstInstance) return;
  scratch();
  // Tools read the files the person gave Toolbox, allowed folders, and Toolbox's own results in the scratch folder.
  registerTools(async (p) => allowedFiles().has(p) || runAllowed(p) || scratch().inside(p) || (await inAllowedFolder(p)), scratch());
  registerModels();
  registerSyphon(() => win);
  if (runArgs) {
    // No Dock icon for a run on a Mac.
    app.dock?.hide();
    return startRun(runArgs);
  }
  allowCamera();
  registerUpdater(() => win);
  protocol.handle("app", serveApp);
  buildMenu();
  createWindow();
  applyDesktopPrefs();
  // Graph or media files Toolbox was started with (Windows and Linux).
  for (const p of graphPathsIn(process.argv.slice(1), process.cwd())) openFromOutside(p);
  const startMedia = mediaPathsIn(process.argv.slice(1), process.cwd());
  if (startMedia.length) void openMediaFromOutside(startMedia);
  app.on("activate", () => {
    if (!win) createWindow();
  });
});

app.on("will-quit", cleanUp);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
