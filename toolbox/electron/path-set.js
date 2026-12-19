// A set of file paths kept in a JSON file, newest last, capped so it can't grow forever.
// Used for the files Toolbox wrote (only those can be replaced) and the files the person
// gave it (only those can be read through app://toolbox/@local/).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";

async function fingerprint(p) {
  const info = await lstat(p);
  if (!info.isFile()) return null;
  const { size, mtimeMs } = info;
  // Don't read a large video back just to remember a save.
  const hash = size <= 1024 * 1024 ? createHash("sha256").update(await readFile(p)).digest("hex") : undefined;
  return { size, mtimeMs, hash };
}

/**
 * @param {string | null} file where the set is kept, or null for one that lives only this session
 * @param {number} cap the most paths kept; the oldest go first
 */
export function createPathSet(file, cap = 2000) {
  // Insertion order is age. Only written outputs have a fingerprint.
  const paths = new Map();
  if (file) {
    try {
      const list = JSON.parse(readFileSync(file, "utf8"));
      if (Array.isArray(list)) for (const p of list.slice(-cap)) {
        if (typeof p === "string") paths.set(p, null);
        else if (typeof p?.path === "string" && Number.isFinite(p.size) && Number.isFinite(p.mtimeMs)) {
          paths.set(p.path, p);
        }
      }
    } catch {
      // No file yet, or a broken one: start empty.
    }
  }
  let timer = null;
  const persist = () => {
    timer = null;
    if (!file) return;
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      // Written next to it, then renamed, so a crash never leaves half a file.
      const part = `${file}.${process.pid}.part`;
      writeFileSync(part, JSON.stringify([...paths].map(([p, stamp]) => stamp ?? p)));
      renameSync(part, file);
    } catch {
      // Not being able to remember isn't worth stopping for.
    }
  };
  const key = (p) => path.resolve(p);
  return {
    /** Adds paths (moving known ones to the newest end) and saves soon after. */
    add(...list) {
      let changed = false;
      for (const p of list) {
        if (typeof p !== "string" || !p || !path.isAbsolute(p)) continue;
        const k = key(p);
        const stamp = paths.get(k);
        paths.delete(k);
        paths.set(k, stamp);
        changed = true;
      }
      while (paths.size > cap) paths.delete(paths.keys().next().value);
      if (changed && file && !timer) timer = setTimeout(persist, 200);
    },
    async rememberWrite(p) {
      // If the file vanished or can't be checked, never grant replacement by path alone.
      const stamp = await fingerprint(p).catch(() => null);
      this.add(p);
      if (this.has(p)) paths.set(key(p), { path: key(p), ...(stamp ?? { size: -1, mtimeMs: -1 }) });
    },
    async unchanged(p) {
      if (!this.has(p)) return false;
      const before = paths.get(key(p));
      const now = await fingerprint(p).catch(() => null);
      if (!now) return false;
      // Trust an older path-only entry once. Recheck even this file after a long copy.
      if (!before) {
        this.add(p);
        paths.set(key(p), { path: key(p), ...now });
        return true;
      }
      return now.size === before.size && now.mtimeMs === before.mtimeMs && now.hash === before.hash;
    },
    has: (p) => typeof p === "string" && !!p && path.isAbsolute(p) && paths.has(key(p)),
    /** Every path, oldest first. */
    list: () => [...paths.keys()],
    get size() {
      return paths.size;
    },
    /** Saves now, even when nothing changed, so the file exists. */
    save() {
      if (timer) clearTimeout(timer);
      persist();
    },
    /** Saves now what hasn't been saved yet (before quitting). */
    flush() {
      if (!timer) return;
      clearTimeout(timer);
      persist();
    },
  };
}
