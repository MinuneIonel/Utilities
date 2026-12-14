// Pure classifier mapping dropped/pasted items (files, folder path, link, plain text) to matching
// Simple View workflows. Kept free of browser/Vite-only imports so Node unit tests run directly.
import type { WorkflowForm } from "./simple-form";

/** Minimal Workflow shape needed for drop matching (real Workflow satisfies this). */
export interface MatchableWorkflow {
  id: string;
  form: WorkflowForm;
}

export type DroppedMediaKind = "image" | "video" | "audio" | "pdf" | "text" | "mixed";

export type DroppedPayload =
  | { kind: "files"; files: File[]; mediaKind: DroppedMediaKind }
  | { kind: "folder"; path: string }
  | { kind: "link"; url: string }
  | { kind: "text"; text: string };

/** Which input node takes a dropped file (single source of truth shared with nodes/index.ts). */
export function inputNodeFor(file: { type: string; name: string }): string | undefined {
  const t = file.type;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (t === "application/pdf" || ext === "pdf") return "input.pdf";
  if (t.startsWith("image/") || ["heic", "heif", "png", "jpg", "jpeg", "webp", "avif", "gif", "bmp", "tif", "tiff"].includes(ext)) return "input.file";
  if (t.startsWith("video/") || ["mp4", "m4v", "mov", "webm", "mkv", "avi"].includes(ext)) return "input.video";
  if (t.startsWith("audio/") || ["mp3", "wav", "flac", "m4a", "ogg", "opus", "aac"].includes(ext)) return "input.audio";
  if (t.startsWith("text/") || ["txt", "md", "csv", "srt"].includes(ext)) return "input.text";
  return undefined;
}

const NODE_TO_MEDIA: Record<string, Exclude<DroppedMediaKind, "mixed">> = {
  "input.file": "image",
  "input.video": "video",
  "input.audio": "audio",
  "input.pdf": "pdf",
  "input.text": "text",
};

const URL_RE = /^https?:\/\/\S+$/i;

/** Classifies a drop or clipboard paste into a typed payload, or null if nothing usable was provided. */
export function classifyDrop(files: File[], text?: string): DroppedPayload | null {
  if (files.length > 0) {
    const kinds = new Set<Exclude<DroppedMediaKind, "mixed">>();
    for (const f of files) {
      const node = inputNodeFor(f);
      if (node && NODE_TO_MEDIA[node]) kinds.add(NODE_TO_MEDIA[node]);
    }
    if (kinds.size === 0) return null;
    const mediaKind: DroppedMediaKind = kinds.size === 1 ? [...kinds][0] : "mixed";
    return { kind: "files", files, mediaKind };
  }
  const raw = text ?? "";
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (URL_RE.test(trimmed)) return { kind: "link", url: trimmed };
  return { kind: "text", text: raw };
}

/** Whether a file-taking workflow accepts a given media kind based on its `accept` filter (or topic fallback). */
function acceptsMedia(form: WorkflowForm, media: Exclude<DroppedMediaKind, "mixed">): boolean {
  const accept = (form.input.accept ?? "").toLowerCase();
  if (accept) {
    if (media === "image") return accept.includes("image/");
    if (media === "video") return accept.includes("video/");
    if (media === "audio") return accept.includes("audio/");
    if (media === "pdf") return accept.includes("pdf");
    return false;
  }
  if (media === "image") return form.topic === "image";
  if (media === "video") return form.topic === "video";
  if (media === "audio") return form.topic === "sound";
  if (media === "pdf") return form.topic === "pdf";
  return false;
}

/** Returns the workflows that can immediately accept `payload`. */
export function matchingWorkflows<T extends MatchableWorkflow>(workflows: T[], payload: DroppedPayload): T[] {
  if (payload.kind === "link") {
    return workflows.filter((w) => w.form.input.kind === "link" || w.id === "qr-code");
  }
  if (payload.kind === "text") {
    return workflows.filter((w) => w.form.input.kind === "text");
  }
  if (payload.kind === "folder") {
    return workflows.filter((w) => w.form.input.kind === "folder" || !!w.form.input.variants?.folder);
  }
  // payload.kind === "files"
  const count = payload.files.length;
  if (payload.mediaKind === "text") {
    return workflows.filter((w) => w.form.input.kind === "text");
  }
  const presentKinds = new Set<Exclude<DroppedMediaKind, "mixed">>();
  for (const f of payload.files) {
    const n = inputNodeFor(f);
    if (n && NODE_TO_MEDIA[n]) presentKinds.add(NODE_TO_MEDIA[n]);
  }
  return workflows.filter((w) => {
    const inp = w.form.input;
    const takesFiles = inp.kind === "file" || inp.kind === "files" || !!inp.variants?.file || !!inp.variants?.files;
    if (!takesFiles) return false;
    if (count > 1) {
      const takesMany = inp.kind === "files" || !!inp.variants?.files;
      if (!takesMany) return false;
    }
    if (payload.mediaKind === "mixed") {
      for (const k of presentKinds) if (acceptsMedia(w.form, k)) return true;
      return false;
    }
    return acceptsMedia(w.form, payload.mediaKind);
  });
}

/** Plain-English summary shown in the Universal Drop Banner chip bar. */
export function payloadLabel(payload: DroppedPayload): string {
  if (payload.kind === "link") return `Link ready: ${payload.url.length > 48 ? `${payload.url.slice(0, 48)}…` : payload.url}`;
  if (payload.kind === "text") return `Text ready (${payload.text.trim().length} characters)`;
  if (payload.kind === "folder") {
    const base = payload.path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || payload.path;
    return `Folder ready: ${base}`;
  }
  const n = payload.files.length;
  if (n === 1) return `1 file ready: ${payload.files[0].name}`;
  const noun: Record<DroppedMediaKind, string> = {
    image: "images",
    video: "videos",
    audio: "audio files",
    pdf: "PDFs",
    text: "text files",
    mixed: "files",
  };
  return `${n} ${noun[payload.mediaKind]} ready`;
}
