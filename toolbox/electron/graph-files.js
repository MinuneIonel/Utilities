// Graph files the app opens from outside the window: the recent list under File > Open Recent,
// and files handed over on the command line (a double-click on a .toolbox file in Explorer or a
// Linux file manager starts Toolbox with its path). No Electron here, so the tests can run it in plain Node.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * The last graph files opened or saved, newest first, kept in a JSON file.
 * @param {string | null} file where the list is kept, or null for one that lives only this session
 * @param {number} cap how many are kept
 */
export function createRecent(file, cap = 10) {
  /** @type {string[]} */
  let list = [];
  if (file) {
    try {
      const saved = JSON.parse(readFileSync(file, "utf8"));
      if (Array.isArray(saved)) list = saved.filter((p) => typeof p === "string" && path.isAbsolute(p)).slice(0, cap);
    } catch {
      // No list yet, or a broken one: start empty.
    }
  }
  const save = () => {
    if (!file) return;
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      // Written next to it, then renamed, so a crash never leaves half a file.
      const part = `${file}.${process.pid}.part`;
      writeFileSync(part, JSON.stringify(list));
      renameSync(part, file);
    } catch {
      // Not being able to remember isn't worth stopping for.
    }
  };
  return {
    list: () => [...list],
    /** Puts a path at the top (moving it there if it's already listed). */
    add(p) {
      if (typeof p !== "string" || !path.isAbsolute(p)) return;
      list = [p, ...list.filter((x) => x !== p)].slice(0, cap);
      save();
    },
    remove(p) {
      list = list.filter((x) => x !== p);
      save();
    },
    clear() {
      list = [];
      save();
    },
  };
}

/**
 * Graph files named on a command line: arguments ending in .toolbox, made absolute against `cwd`.
 * Switches are skipped, and a --run line names none: that graph runs without the window (cli.js).
 */
export function graphPathsIn(argv, cwd) {
  if (argv.some((a) => a === "--run" || (typeof a === "string" && a.startsWith("--run=")))) return [];
  return argv.filter((a) => typeof a === "string" && !a.startsWith("-") && /\.toolbox$/i.test(a)).map((a) => path.resolve(cwd, a));
}

const MEDIA_OPEN_EXT = /\.(png|jpe?g|webp|avif|gif|heic|heif|bmp|tiff?|mp4|m4v|mov|webm|mkv|avi|mp3|wav|flac|m4a|ogg|opus|aac|pdf|txt|md|csv|srt|toolbox-tool)$/i;

/** Whether a file path opened from Finder/Explorer/Dock is a Toolbox graph file. */
export function isGraphPath(p) {
  return typeof p === "string" && /\.toolbox$/i.test(p);
}

/** Whether a file path opened from Finder/Explorer/Dock is a supported media/document file. */
export function isMediaPath(p) {
  return typeof p === "string" && MEDIA_OPEN_EXT.test(p);
}

/** Non-.toolbox media files passed on the command line (e.g. Explorer "Open With"). */
export function mediaPathsIn(argv, cwd) {
  if (argv.some((a) => a === "--run" || (typeof a === "string" && a.startsWith("--run=")))) return [];
  return argv.filter((a) => typeof a === "string" && !a.startsWith("-") && isMediaPath(a)).map((a) => path.resolve(cwd, a));
}

/** How a recent file is listed in the menu: its name, then the folder it's in (with ~ for the home folder). */
export function recentLabel(p, home = "") {
  const dir = path.dirname(p);
  const shown = home && (dir === home || dir.startsWith(home + path.sep)) ? `~${dir.slice(home.length)}` : dir;
  // A menu label treats & as a shortcut marker; && shows one.
  return `${path.basename(p)} — ${shown}`.replace(/&/g, "&&");
}
