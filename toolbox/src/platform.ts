// What the Electron preload script exposes. In a plain browser tab it's
// missing, and the functions below fall back to downloads and file pickers.
import { MAX_FIXED_BYTES } from "./custom-workflows.ts";
import type { RunRequest, RunResult } from "./headless-plan";
import { localUrl } from "./nodes/bytes.ts";
import type { Bytes, DiskMedia } from "./runtime/types";

interface ToolboxBridge {
  /** Syphon works here: the desktop app on a Mac. */
  syphon?: boolean;
  /** A graph on screen is sending or receiving: Toolbox keeps its pace behind other windows. */
  syphonLive?(on: boolean): void;
  /** `{ fromPath }` copies a result from Toolbox's scratch folder instead of sending its bytes. */
  saveFile(name: string, data: Uint8Array | { fromPath: string }, folder?: string, opts?: SaveOptions): Promise<SaveResult | null>;
  /** Starts a file in the scratch folder, written chunk by chunk; resolves with its path. */
  scratchOpen(id: string, name: string): Promise<string>;
  /** Writes a chunk at `position`; chunks may come out of order. */
  scratchWrite(id: string, chunk: Uint8Array, position: number): Promise<void>;
  scratchClose(id: string): Promise<{ path: string; size: number }>;
  /** Deletes scratch files nothing holds any more (paths outside the scratch folder are ignored). */
  scratchDelete(paths: string[]): Promise<void>;
  chooseFolder(): Promise<string | null>;
  /** The system's Downloads folder, where Simple view saves until another is picked. */
  defaultFolder(): Promise<string>;
  /** A folder to read files from ("Folder of files"); choosing it lets the window list and read it. */
  chooseInputFolder(): Promise<string | null>;
  /** What's in a folder chosen with chooseInputFolder (or agreed to when a graph named it). */
  listFolder(req: FolderRequest): Promise<FolderListing>;
  /** The files a "Folder of files" node already did (path -> modified time), under its key. */
  folderRunsGet(key: string): Promise<Record<string, number>>;
  folderRunsAdd(key: string, done: Record<string, number>): Promise<void>;
  /** "Forget what was done". */
  folderRunsClear(key: string): Promise<void>;
  openGraph(): Promise<GraphFile | null>;
  /** Asks where to save; resolves with the path, or null if cancelled. */
  saveGraph(text: string, suggestedName: string): Promise<string | null>;
  /** Saves over a graph file opened or saved before, without asking. Rejects for any other path. */
  saveGraphTo(path: string, text: string): Promise<void>;
  /** Graph files opened from outside the window: Open Recent, a double-click in the Finder or Explorer. */
  onOpenFile(handler: (file: GraphFile) => void): void;
  /** Media files or folders opened via Finder "Open With" or dropped on the macOS Dock / menu bar icon. */
  onOpenMediaFiles?(handler: (payload: { paths: string[]; isDir: boolean }) => void): () => void;
  /** Desktop OS integration preferences (tray icon, opt-in global shortcut). */
  getPrefs?(): Promise<DesktopPrefs>;
  setPrefs?(patch: Partial<DesktopPrefs>): Promise<DesktopPrefs>;
  /** Updates the top 5 recent tools shown in the system tray menu. */
  setRecentTools?(tools: { id: string; title: string }[]): void;
  /** Opens a specific Simple View workflow picked from the system tray menu. */
  onOpenTool?(handler: (id: string) => void): () => void;
  /** A question in a system dialog; resolves with the index of the button pressed (the last one is Cancel). */
  ask(message: string, detail: string, buttons: string[]): Promise<number>;
  reveal(path: string): Promise<void>;
  openPath(path: string): Promise<string>;
  /** Copies a Toolbox-written image or text file straight to the system clipboard. */
  copyOutput(path: string): Promise<{ kind: "image" | "text" }>;
  /** Starts a native OS drag-out of a Toolbox-written output file. */
  startDrag(path: string): void;
  /** Runs an Edit menu command in the focused text field. */
  editText(command: string): Promise<void>;
  /** A newer Toolbox on GitHub, if there is one. Offline it says there isn't, unless `strict`, which rejects. */
  checkUpdate(strict?: boolean): Promise<UpdateInfo | null>;
  /** Downloads the update found by checkUpdate and gets it ready; resolves with its version. */
  downloadUpdate(): Promise<string>;
  /** Quits, puts the downloaded update in place and opens Toolbox again. */
  installUpdate(): Promise<void>;
  /** Download progress, 0–1, or -1 while it's unpacked and checked. */
  onUpdateProgress(handler: (fraction: number) => void): void;
  /** Where a dropped or chosen file is on disk, or "" if it isn't a file on disk. */
  pathForFile(file: File | DiskMedia): string;
  /** Lets the autosaved graphs' files come back on the first launch that checks which files may be read. */
  adoptAutosave(texts: string[]): Promise<void>;
  onMenu(handler: (command: string) => void): void;
  toolsInfo(): Promise<ToolsInfo>;
  /** With `keep`, the new files are moved into the scratch folder and come back as `{ path, size }`. */
  runTool(id: string, tool: NativeTool, args: string[], files: Record<string, ToolFile>, opts?: { keep?: boolean }): Promise<ToolResult>;
  /** Like runTool, but the process reads stdin from writeTool until endTool. */
  openTool(id: string, tool: NativeTool, args: string[], files: Record<string, ToolFile>, opts?: { keep?: boolean }): Promise<ToolResult>;
  writeTool(id: string, bytes: Uint8Array): Promise<void>;
  endTool(id: string): Promise<void>;
  cancelTool(id: string): Promise<void>;
  /** A model file kept in Toolbox's folder, downloaded (with progress under `id`) the first time. */
  getModel(id: string, file: string): Promise<Uint8Array>;
  onToolProgress(handler: (id: string, fraction: number, label?: string) => void): void;
  /** A run from the command line (Toolbox --run): the hidden window gets the graph to run here. */
  onHeadlessRun?(handler: (req: RunRequest) => void): void;
  /** A progress line for the command line. */
  headlessLog(line: string): void;
  /** The run is over; the main process prints the result and exits. */
  headlessDone(result: RunResult): void;
}

export interface DesktopPrefs {
  quickLaunchShortcut: string;
  showTray: boolean;
}

/** A graph file's text, its file name, and (desktop app) where it is. */
export interface GraphFile {
  name: string;
  text: string;
  path?: string;
}

export interface UpdateInfo {
  version: string;
  /** The release page, for downloading by hand. */
  url: string;
  /** Whether this copy can update itself (not when it runs from the .dmg, say). */
  canInstall: boolean;
}

/** What a Save node does when its file is already in the folder. */
export type ExistsPolicy = "replace-own" | "number" | "skip";

export interface SaveOptions {
  exists?: ExistsPolicy;
  /** Files this Save node wrote before: the only ones it may replace. */
  own?: string[];
  /** This Render already wrote the requested name. */
  usedBase?: boolean;
  /** A sub-folder of the folder to save in ("2024/beach"); it can't lead out of the folder. */
  sub?: string;
}

/** What a "Folder of files" node asks to list. */
export interface FolderRequest {
  folder: string;
  kind: string;
  pattern: string;
  recursive: boolean;
}

/** A folder's files, sorted by name; `name` is relative to the folder, with "/" between sub-folders. */
export interface FolderListing {
  entries: { path: string; name: string; size: number; mtimeMs: number }[];
  /** There were more files than a listing holds. */
  more: boolean;
  missing?: boolean;
  /** Toolbox wasn't given this folder. */
  refused?: boolean;
}

export interface SaveResult {
  /** Where the file is (a path on desktop, the name in a browser). */
  path: string;
  /** The file was already there and was left as it was ("Skip it"). */
  kept: boolean;
  /** An outside edit was kept and the new file was numbered. */
  edited?: boolean;
}

export type NativeTool = "ffmpeg" | "yt-dlp" | "sips";

/** A file for a tool's temp folder: its bytes, or where it already is on disk. */
export type ToolFile = Uint8Array | { path: string };

export interface ToolsInfo {
  ffmpeg: boolean;
  ytdlp: boolean;
  sips?: boolean;
  /** ffmpeg's encoders and hardware decoders, e.g. prores_videotoolbox and videotoolbox. */
  encoders?: string[];
  hwaccels?: string[];
}

export interface ToolResult {
  code: number;
  files: Record<string, Uint8Array | { path: string; size: number }>;
  log: string;
}

const native = (globalThis as unknown as { toolbox?: ToolboxBridge }).toolbox;
// webUtils only knows real drops. A File made from a local response has no native path.
const reopened = new WeakMap<File | DiskMedia, string>();
export const bridge: ToolboxBridge | undefined = native && {
  ...native,
  pathForFile: (file) => reopened.get(file) ?? native.pathForFile(file),
};

export const isDesktop = !!bridge;
export const hasSyphon = !!bridge?.syphon;

/** Graphs know the input type. For a Dock drop, use the same video extensions as the drop bar. */
export async function reopenFile(path: string, name: string, video = /\.(mp4|m4v|mov|webm|mkv|avi)$/i.test(path)): Promise<File | DiskMedia | null> {
  if (!bridge || !path) return null;
  try {
    const url = localUrl(path);
    const res = await fetch(url, video ? { headers: { Range: "bytes=0-0" } } : undefined);
    if (!res.ok) return null;
    name ||= path.split(/[\\/]/).pop() || "file";
    let file: File | DiskMedia;
    if (video) {
      // As for folder videos, the worker's video codec reads ranges from this URL.
      const size = Number(res.headers.get("content-range")?.match(/^bytes 0-0\/(\d+)$/i)?.[1]);
      await res.body?.cancel();
      if (res.status !== 206 || !Number.isSafeInteger(size) || size <= 0) return null;
      // Small secondary inputs can be pinned to a workflow, which needs a real File.
      if (size <= MAX_FIXED_BYTES) {
        const small = await fetch(url, { headers: { Range: `bytes=0-${size - 1}` } });
        if (small.status !== 206) return null;
        const blob = await small.blob();
        if (blob.size !== size) return null;
        file = new File([blob], name, { type: blob.type });
      } else {
        file = { kind: "disk", path, size, name, type: res.headers.get("content-type") ?? "", url };
      }
    } else {
      const blob = await res.blob();
      file = new File([blob], name, { type: blob.type });
    }
    reopened.set(file, path);
    return file;
  } catch {
    return null; // moved or deleted since
  }
}

function download(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/**
 * Saves a file and returns where it went, or null if cancelled. A result on disk (desktop app) is
 * copied there by the main process, so its bytes never pass through the window.
 */
export async function saveFile(name: string, mime: string, data: Bytes, folder?: string, opts?: SaveOptions): Promise<SaveResult | null> {
  if (bridge) return bridge.saveFile(name, data.in === "disk" ? { fromPath: data.path } : data.bytes, folder || undefined, opts);
  // A browser tab never makes files on disk.
  if (data.in === "disk") throw new Error("This file is on disk, which only the desktop app can save");
  download(new Blob([data.bytes as Uint8Array<ArrayBuffer>], { type: mime }), name);
  return { path: name, kept: false };
}

export async function saveGraphFile(text: string, suggestedName: string): Promise<string | null> {
  if (bridge) return bridge.saveGraph(text, suggestedName);
  download(new Blob([text], { type: "application/json" }), suggestedName);
  return suggestedName;
}

export function openGraphFile(): Promise<GraphFile | null> {
  if (bridge) return bridge.openGraph();
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".toolbox,.json,application/json";
    input.onchange = async () => {
      const f = input.files?.[0];
      resolve(f ? { name: f.name, text: await f.text() } : null);
    };
    input.click();
  });
}

const COPY_IMG_RE = /\.(png|jpe?g|webp)$/i;
const COPY_TXT_RE = /\.(txt|json|svg|md|csv|css|html)$/i;

/** Whether a saved output can be copied to the clipboard. */
export function copyKindForName(nameOrPath: string): "image" | "text" | null {
  if (COPY_IMG_RE.test(nameOrPath)) return "image";
  if (COPY_TXT_RE.test(nameOrPath)) return "text";
  return null;
}

/** Browser-mode cache of recent output blobs (keyed by OutputEntry.id) so Copy works without disk paths. */
const outputBlobs = new Map<string, Blob>();

export function rememberOutputBlob(id: string, blob: Blob) {
  outputBlobs.set(id, blob);
  if (outputBlobs.size > 30) {
    const oldest = outputBlobs.keys().next().value;
    if (oldest) outputBlobs.delete(oldest);
  }
}

/** Copies a saved output (image or text) to the clipboard on desktop or browser. */
export async function copyOutputItem(entry: { id: string; name: string; savedTo: string }): Promise<boolean> {
  if (bridge) {
    await bridge.copyOutput(entry.savedTo);
    return true;
  }
  const blob = outputBlobs.get(entry.id);
  const kind = copyKindForName(entry.name);
  if (!blob || !kind || !navigator.clipboard) return false;
  if (kind === "text") {
    await navigator.clipboard.writeText(await blob.text());
    return true;
  }
  if (typeof ClipboardItem === "undefined") return false;
  // Browsers reliably accept image/png in ClipboardItem; transcode non-PNG images via canvas.
  let pngBlob = blob;
  if (blob.type !== "image/png") {
    const bmp = await createImageBitmap(blob);
    try {
      const c = document.createElement("canvas");
      c.width = bmp.width;
      c.height = bmp.height;
      c.getContext("2d")?.drawImage(bmp, 0, 0);
      pngBlob = await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("Couldn't copy image"))), "image/png"));
    } finally {
      bmp.close();
    }
  }
  await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
  return true;
}

/** Copies plain text to the clipboard. */
export async function copyPlainText(text: string): Promise<boolean> {
  if (!navigator.clipboard?.writeText) return false;
  await navigator.clipboard.writeText(text);
  return true;
}
