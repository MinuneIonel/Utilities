// Pure serialization, inference, and validation layer for user-pinned custom Simple View tools.
// Kept free of React / Vite-only imports so Node unit tests run directly.
import type { Graph, ParamDef } from "./runtime/types";
import {
  formProblems,
  INPUT_PARAM,
  LOOK_PARAMS,
  type FormNodeDef,
  type InputKind,
  type Topic,
  type WorkflowForm,
} from "./simple-form.ts";

export const CUSTOM_WORKFLOWS_STORE = "toolbox.custom-workflows.v1";

export interface CustomWorkflowRecord {
  id: string;
  title: string;
  blurb: string;
  topic: Topic;
  action: string;
  graph: Graph;
  form: WorkflowForm;
  createdAt: number;
}

export interface ExposableField {
  node: number;
  nodeTitle: string;
  param: string;
  defaultLabel: string;
  def: ParamDef;
}

export interface InferredForm {
  input: WorkflowForm["input"] | null;
  topic: Topic;
  action: string;
  candidates: ExposableField[];
  errors: string[];
}

const INPUT_KIND_MAP: Record<string, { kind: InputKind; accept?: string; label: string; topic: Topic }> = {
  "input.file": { kind: "file", accept: "image/*,.heic,.heif", label: "Your image", topic: "image" },
  "input.images": { kind: "files", accept: "image/*,.heic,.heif", label: "Your images", topic: "image" },
  "input.video": { kind: "file", accept: "video/*,.mkv", label: "Your video", topic: "video" },
  "input.videos": { kind: "files", accept: "video/*,.mkv", label: "Your videos", topic: "video" },
  "input.audio": { kind: "file", accept: "audio/*", label: "Your sound", topic: "sound" },
  "input.audios": { kind: "files", accept: "audio/*", label: "Your sounds", topic: "sound" },
  "input.pdf": { kind: "file", accept: "application/pdf,.pdf", label: "Your PDF", topic: "pdf" },
  "input.pdfs": { kind: "files", accept: "application/pdf,.pdf", label: "Your PDFs", topic: "pdf" },
  "input.folder": { kind: "folder", label: "Your folder", topic: "image" },
  "input.download": { kind: "link", label: "Link", topic: "link" },
  "input.text": { kind: "text", label: "Your text", topic: "text" },
  "input.qr": { kind: "text", label: "Link or text", topic: "link" },
  "input.webcam": { kind: "camera", label: "Your camera", topic: "camera" },
};

const VALID_TOPICS = new Set<Topic>(["video", "sound", "image", "pdf", "text", "link", "camera"]);

/** Strips dropped file assets, local paths, and saved output history from a graph before pinning it. */
export function sanitizeCustomGraph(g: Graph): Graph {
  return {
    version: 1,
    nodes: g.nodes.map((n) => {
      const params = { ...n.params };
      if ("assetId" in params) params.assetId = "";
      if ("assetIds" in params) params.assetIds = [];
      if ("path" in params) params.path = "";
      if ("paths" in params) params.paths = [];
      if ("names" in params) params.names = [];
      if ("lastSaved" in params) delete params.lastSaved;
      if (n.type === "output.save-file" && "folder" in params) params.folder = "";
      if (n.type === "input.download" && "url" in params) params.url = "";
      return { ...n, params };
    }),
    edges: g.edges.map((e) => ({ ...e })),
  };
}

/** Generates a stable URL-safe custom workflow id (`custom-<slug>-<short>`). */
export function makeCustomId(title: string, now = Date.now()): string {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || "tool";
  const short = (now % 1679616).toString(36).padStart(4, "0");
  return `custom-${slug}-${short}`;
}

/** Infers default Simple Form metadata and lists exposable params for a user's graph. */
export function inferFormDefaults(
  graph: Graph,
  defOf: (type: string) => (FormNodeDef & { title?: string }) | undefined,
): InferredForm {
  const errors: string[] = [];
  const types = graph.nodes.map((n) => n.type);
  const saveCount = types.filter((t) => defOf(t)?.saves).length;
  if (saveCount !== 1) errors.push(`A Simple tool needs exactly one Save node; this graph has ${saveCount}.`);

  const inputIndex = graph.nodes.findIndex((n) => n.type in INPUT_KIND_MAP);
  let input: WorkflowForm["input"] | null = null;
  let topic: Topic = "image";
  if (inputIndex < 0) {
    errors.push("Add an input node (Image, Video, Audio, PDF, Text, Link, or Folder) to pin this graph.");
  } else {
    const inpNode = graph.nodes[inputIndex];
    const info = INPUT_KIND_MAP[inpNode.type];
    input = { node: inputIndex, kind: info.kind, label: info.label, ...(info.accept ? { accept: info.accept } : {}) };
    topic = info.topic;
    if (inpNode.type === "input.folder") {
      const k = String(inpNode.params.kind ?? "images");
      topic = k === "videos" ? "video" : k === "sounds" ? "sound" : k === "pdfs" ? "pdf" : "image";
    }
  }

  // Refine topic and action verb from processing nodes in the graph.
  let action = "Process";
  if (types.includes("input.download")) action = "Download";
  else if (types.includes("input.webcam")) action = "Record";
  else if (types.some((t) => t.startsWith("pdf."))) {
    topic = "pdf";
    action = "Export PDF";
  } else if (types.some((t) => t === "media.encode" || t === "audio.convert" || t === "video.encode")) {
    action = "Convert";
  } else if (types.includes("image.removebg")) {
    action = "Remove background";
  } else if (types.includes("dither.recipe")) {
    action = "Apply";
  }

  const inputParam = input ? INPUT_PARAM[input.kind] : undefined;
  const candidates: ExposableField[] = [];
  graph.nodes.forEach((n, idx) => {
    const def = defOf(n.type);
    if (!def || def.saves) return;
    for (const p of def.params) {
      if (idx === inputIndex && p.key === inputParam) continue;
      if (p.kind === "custom" && !LOOK_PARAMS.has(`${n.type}:${p.key}`)) continue;
      candidates.push({
        node: idx,
        nodeTitle: def.title ?? n.type,
        param: p.key,
        defaultLabel: p.label,
        def: p,
      });
    }
  });

  return { input, topic, action, candidates, errors };
}

/** Validates a candidate CustomWorkflowRecord against `formProblems()`. */
export function validateCustomRecord(
  record: CustomWorkflowRecord,
  defOf: (type: string) => FormNodeDef | undefined,
): string[] {
  const problems: string[] = [];
  if (!record.title.trim()) problems.push("Give the tool a title.");
  if (!VALID_TOPICS.has(record.topic)) problems.push("Pick a valid category icon.");
  const types = record.graph.nodes.map((n) => n.type);
  problems.push(...formProblems(record.form, types, defOf));
  return problems;
}

export function readCustomWorkflows(text: string | null | undefined): CustomWorkflowRecord[] {
  if (!text) return [];
  try {
    const raw = JSON.parse(text);
    if (!Array.isArray(raw)) return [];
    return raw.filter((item): item is CustomWorkflowRecord => {
      if (!item || typeof item !== "object") return false;
      const r = item as Partial<CustomWorkflowRecord>;
      return (
        typeof r.id === "string" &&
        r.id.length > 0 &&
        typeof r.title === "string" &&
        r.title.length > 0 &&
        typeof r.action === "string" &&
        VALID_TOPICS.has(r.topic as Topic) &&
        !!r.graph &&
        Array.isArray(r.graph.nodes) &&
        Array.isArray(r.graph.edges) &&
        !!r.form &&
        typeof r.form.input === "object"
      );
    });
  } catch {
    return [];
  }
}

export function saveCustomWorkflow(list: CustomWorkflowRecord[], record: CustomWorkflowRecord): CustomWorkflowRecord[] {
  const clean: CustomWorkflowRecord = { ...record, graph: sanitizeCustomGraph(record.graph) };
  const idx = list.findIndex((x) => x.id === clean.id);
  if (idx >= 0) return list.map((x, i) => (i === idx ? clean : x));
  return [clean, ...list];
}

export function deleteCustomWorkflow(list: CustomWorkflowRecord[], id: string): CustomWorkflowRecord[] {
  return list.filter((x) => x.id !== id);
}

export function renameCustomWorkflow(list: CustomWorkflowRecord[], id: string, title: string): CustomWorkflowRecord[] {
  const clean = title.trim();
  if (!clean) return list;
  return list.map((x) => (x.id === id ? { ...x, title: clean } : x));
}

/** Exports a custom Simple tool as a shareable `.toolbox` JSON payload. */
export function exportCustomWorkflow(record: CustomWorkflowRecord): string {
  return JSON.stringify(
    {
      toolboxCustomTool: 1,
      id: record.id,
      title: record.title,
      blurb: record.blurb,
      topic: record.topic,
      action: record.action,
      graph: sanitizeCustomGraph(record.graph),
      form: record.form,
      createdAt: record.createdAt,
    },
    null,
    2,
  );
}

/** Parses a shared custom Simple tool JSON payload, returning null if invalid. */
export function importCustomWorkflow(text: string): CustomWorkflowRecord | null {
  try {
    const raw = JSON.parse(text);
    if (!raw || typeof raw !== "object" || raw.toolboxCustomTool !== 1) return null;
    const list = readCustomWorkflows(JSON.stringify([raw]));
    if (!list.length) return null;
    return { ...list[0], graph: sanitizeCustomGraph(list[0].graph) };
  } catch {
    return null;
  }
}

/** Rebuilds a CustomWorkflowRecord's graph with fresh node/edge IDs so each launch is isolated. */
export function cloneCustomGraph(g: Graph, makeId: (prefix: string) => string): Graph {
  const ids = new Map(g.nodes.map((n) => [n.id, makeId("n")]));
  return {
    version: 1,
    nodes: g.nodes.map((n) => ({
      ...n,
      id: ids.get(n.id)!,
      params: structuredClone(n.params),
      position: { ...n.position },
    })),
    edges: g.edges
      .filter((e) => ids.has(e.source) && ids.has(e.target))
      .map((e) => ({
        ...e,
        id: makeId("e"),
        source: ids.get(e.source)!,
        target: ids.get(e.target)!,
      })),
  };
}
