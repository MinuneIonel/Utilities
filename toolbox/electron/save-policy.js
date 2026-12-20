import path from "node:path";

// What a Save node does when its file is already in the folder. No Electron here, so the
// tests can run it in plain Node.

/** The Save node's "If the file exists" choices. */
export const POLICIES = ["replace-own", "number", "skip"];

/**
 * - "write":   nothing there yet, write it.
 * - "replace": the file is the one this Save node wrote last time, so it's replaced.
 * - "number":  someone else's file (or the node asked to keep both): write "name (2).ext".
 * - "skip":    leave the file that's there.
 * A Save node never replaces a file it didn't write itself.
 */
export function saveAction(exists, policy, isOwn) {
  if (!exists) return "write";
  if (policy === "skip") return "skip";
  if (policy === "number") return "number";
  return isOwn ? "replace" : "number";
}

/**
 * Which of `own` is `name` with a number added in `folder` ("qr (2).png" for "qr.png"), so a Save
 * node that had to number its file replaces that one next time instead of adding another.
 */
export function numberedOwn(own, folder, name) {
  const ext = path.extname(name);
  const stem = path.basename(name, ext);
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const numbered = new RegExp(`^${escape(stem)} \\(\\d+\\)${escape(ext)}$`);
  const dir = path.resolve(folder);
  return own.find((p) => path.dirname(path.resolve(p)) === dir && numbered.test(path.basename(p)));
}

/**
 * Where a file of a batch goes when it keeps its sub-folder ("2024/beach" from a "Folder of files"
 * node with sub-folders): inside `folder`, never above it. Throws for a sub-folder that would leave
 * it (".." or an absolute path). An empty one is `folder` itself.
 */
export function subFolder(folder, sub) {
  const s = String(sub ?? "").trim();
  if (!s) return folder;
  const parts = s.split(/[\\/]+/).filter(Boolean);
  const leaves = () => new Error("A sub-folder must stay inside the Save folder");
  if (path.isAbsolute(s) || /^[a-zA-Z]:/.test(s) || parts.some((p) => p === ".." || p === "." || p.startsWith("."))) throw leaves();
  const target = path.join(folder, ...parts);
  const r = path.relative(path.resolve(folder), path.resolve(target));
  if (!r || r.startsWith("..") || path.isAbsolute(r)) throw leaves();
  return target;
}

/** A single safe file name for Save: non-empty, not "."/"..", not a hidden dotfile, no control chars. */
export function isSafeSaveName(name) {
  if (typeof name !== "string" || !name || /[\\/]/.test(name)) return false;
  const base = path.basename(name);
  return base === name && base !== "." && base !== ".." && !base.startsWith(".") && !/[\x00-\x1f\x7f]/.test(base);
}

const BLOCKED_DIR_PREFIXES = ["/System", "/etc", "/usr", "/bin", "/sbin", "/private/etc"];
const BLOCKED_DIR_PARTS = [
  /\/Library\/Launch(Agents|Daemons)(\/|$)/i,
  /\/Start Menu\/Programs\/Startup(\/|$)/i,
  /^[a-z]:\/(Windows|Program Files( \(x86\))?)(\/|$)/i,
];

/**
 * Whether a Save folder named in a `.toolbox` graph is safe to allow without risking hidden
 * config directories (`~/.ssh`, `~/.config`), autostart folders, or OS system directories.
 */
export function isSafeSaveFolder(folder) {
  if (typeof folder !== "string" || !folder || !path.isAbsolute(folder) || /[\x00-\x1f\x7f]/.test(folder)) return false;
  const resolved = path.resolve(folder);
  const norm = resolved.replace(/\\/g, "/");
  const noDrive = norm.replace(/^[a-z]:/i, "");
  const segs = noDrive.split("/").filter(Boolean);
  if (segs.some((s) => s.startsWith("."))) return false;
  if (BLOCKED_DIR_PREFIXES.some((p) => noDrive === p || noDrive.startsWith(`${p}/`))) return false;
  if (BLOCKED_DIR_PARTS.some((re) => re.test(norm))) return false;
  return true;
}

/** Every safe Save target folder a graph's `output.save-file` nodes name, once each. */
export function saveFoldersInGraph(text) {
  let g;
  try {
    g = JSON.parse(text);
  } catch {
    return [];
  }
  const found = new Set();
  for (const n of Array.isArray(g?.nodes) ? g.nodes : []) {
    if (n?.type !== "output.save-file") continue;
    const f = n?.params?.folder;
    if (typeof f === "string" && isSafeSaveFolder(f)) found.add(path.resolve(f));
  }
  return [...found];
}

/** Clears `params.signIn` on Download nodes when opening an untrusted `.toolbox` file from outside. */
export function stripUntrustedSignIn(text) {
  let g;
  try {
    g = JSON.parse(text);
  } catch {
    return text;
  }
  let changed = false;
  for (const n of Array.isArray(g?.nodes) ? g.nodes : []) {
    if (n?.type === "input.download" && n?.params && typeof n.params === "object" && n.params.signIn) {
      n.params.signIn = "";
      changed = true;
    }
  }
  return changed ? JSON.stringify(g) : text;
}

const EXECUTABLE_EXT = /\.(app|exe|bat|cmd|com|msi|ps1|vbs|js|cjs|mjs|sh|zsh|bash|command|tool|workflow|desktop|appimage|dmg|pkg|scr|hta|jar|py|rb|pl)$/i;

/** Refuses opening executable/script/installer files via `shell.openPath`. */
export function isSafeToOpenPath(p) {
  return typeof p === "string" && p.length > 0 && !EXECUTABLE_EXT.test(p);
}

const COPY_IMAGE_EXT = /\.(png|jpe?g|webp)$/i;
const COPY_TEXT_EXT = /\.(txt|json|svg|md|csv|css|html)$/i;

/** Whether a saved file can be copied straight to the system clipboard, and as what. */
export function copyKindForPath(p) {
  if (typeof p !== "string" || !p) return null;
  if (COPY_IMAGE_EXT.test(p)) return "image";
  if (COPY_TEXT_EXT.test(p)) return "text";
  return null;
}

/** Max text file size (5 MB) copied to the clipboard via `copy-output`. */
export const MAX_COPY_TEXT_BYTES = 5 * 1024 * 1024;

/**
 * Validates that a file path requested for clipboard copy or native drag-out is an absolute path
 * recorded in Toolbox's written-outputs allow-list (never arbitrary host files).
 */
export function isAllowedWrittenPath(p, hasPath) {
  if (typeof p !== "string" || !p || /[\x00-\x1f\x7f]/.test(p) || !path.isAbsolute(p)) return false;
  return Boolean(hasPath(path.resolve(p)));
}

/** Only a matching name in this folder, still as we wrote it, may be replaced. */
export async function saveTarget(folder, name, opts, written, exists, freeName) {
  const base = path.join(folder, name);
  const taken = await exists(base);
  if (taken && opts.exists === "skip" && !opts.usedBase) return { path: base, kept: true };
  if (saveAction(true, opts.exists, true) === "replace") {
    const own = Array.isArray(opts.own) ? opts.own.filter((p) => written.has(p)).map((p) => path.resolve(p)) : [];
    const mine = own.includes(base) ? base : numberedOwn(own, folder, name);
    if (mine && (await exists(mine))) {
      if (await written.unchanged(mine)) return { path: mine, replace: true };
      return { path: await freeName(folder, name), edited: true };
    }
  }
  return { path: taken ? await freeName(folder, name) : base };
}
