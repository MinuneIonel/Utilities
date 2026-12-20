// Media files a node reads: a Blob (a dropped file), or a file in the desktop app's scratch folder
// (a download, a converted copy), which Mediabunny reads through app:// a range at a time.
// No Mediabunny here, so this stays out of the lazily loaded codec chunk; video-codec.ts turns a
// MediaFile into an input source.
import type { Bytes, DiskMedia, MediaFile } from "../runtime/types";
import { fromDisk, scratchUrl } from "./bytes.ts";

export type { DiskMedia, MediaFile };

export const isDisk = (f: MediaFile): f is DiskMedia => !(f instanceof Blob);

export function diskMedia(path: string, size: number, name: string, type: string): DiskMedia {
  return { kind: "disk", path, size, name, type, url: scratchUrl(path) };
}

/** The file's name ("" when a Blob has none). */
export const mediaName = (f: MediaFile | undefined): string => (!f ? "" : isDisk(f) ? f.name : (f as File).name || "");

export const mediaType = (f: MediaFile): string => f.type;

export const mediaSize = (f: MediaFile): number => f.size;

/** A disk file as a file value's bytes (still on disk). */
export const bytesOfDisk = (f: DiskMedia): Bytes => fromDisk(f.path, f.size);

/** Scratch paths are unique. A folder entry can be replaced at the same path. */
export type FolderMedia = DiskMedia & { mtimeMs: number };
const version = (f: DiskMedia & { mtimeMs?: number }) => `${f.size}:${f.mtimeMs ?? ""}`;

/** Something kept per file: a Blob by identity, a disk file by path and version. */
export class MediaCache<V> {
  private blobs = new WeakMap<Blob, V>();
  private paths = new Map<string, { version: string; value: V }>();

  get(f: MediaFile): V | undefined {
    if (!isDisk(f)) return this.blobs.get(f);
    const entry = this.paths.get(f.path);
    return entry?.version === version(f) ? entry.value : undefined;
  }

  set(f: MediaFile, v: V) {
    // Drop old sound and thumbnails when a file is replaced.
    if (isDisk(f)) this.paths.set(f.path, { version: version(f), value: v });
    else this.blobs.set(f, v);
  }

  delete(f: MediaFile) {
    if (!isDisk(f)) this.blobs.delete(f);
    else if (this.paths.get(f.path)?.version === version(f)) this.paths.delete(f.path);
  }
}
