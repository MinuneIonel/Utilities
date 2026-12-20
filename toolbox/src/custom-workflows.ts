// Pinning, storage and sharing for custom Simple View tools.
// Kept free of React / Vite-only imports so Node unit tests run directly.
import { checkGraph, privateText, withoutSecrets } from "./graph-file.ts";
import type { Graph, NodeDef, ParamDef } from "./runtime/types";
import {
  formProblems,
  validValue,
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
  fileKey?: string;
  omitted?: string[];
}

export interface ExposableField {
  node: number;
  nodeTitle: string;
  param: string;
  defaultLabel: string;
  def: ParamDef;
  suggested: boolean;
}

export interface InferredForm {
  input: WorkflowForm["input"] | null;
  topic: Topic;
  action: string;
  candidates: ExposableField[];
  errors: string[];
}

export const INPUT_KIND_MAP: Record<string, { kind: InputKind; accept?: string; label: string; topic: Topic }> = {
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

type Lookup = (type: string) => (FormNodeDef & Partial<Pick<NodeDef, "inputs" | "outputs" | "outputsFor">>) | undefined;

export function sanitizeCustomGraph(g: Graph, input = 0, defOf?: Lookup): Graph {
  return {
    version: 1,
    nodes: g.nodes.map((n, i) => {
      const params = withoutSecrets(n.params, defOf?.(n.type)?.params);
      if ("assetId" in params || "assetIds" in params) delete params.name;
      if (i === input && (n.type === "input.text" || n.type === "input.qr")) params.text = "";
      delete params.signIn;
      if ("assetId" in params) params.assetId = "";
      if ("assetIds" in params) params.assetIds = [];
      if ("path" in params) params.path = "";
      if ("paths" in params) params.paths = [];
      if ("names" in params) params.names = [];
      if ("lastSaved" in params) delete params.lastSaved;
      if ("folder" in params) params.folder = "";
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
  chosenInput?: number,
): InferredForm {
  const errors: string[] = [];
  const types = graph.nodes.map((n) => n.type);
  const saveCount = types.filter((t) => defOf(t)?.saves).length;
  if (saveCount !== 1) errors.push(`A Simple tool needs exactly one Save node; this graph has ${saveCount}.`);

  const inputIndex = chosenInput !== undefined && INPUT_KIND_MAP[types[chosenInput]] ? chosenInput
    : graph.nodes.findIndex((n) => Object.hasOwn(INPUT_KIND_MAP, n.type));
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
      if (p.key === "signIn" || p.key === "url") continue;
      if (p.kind === "custom" && !LOOK_PARAMS.has(`${n.type}:${p.key}`)) continue;
      candidates.push({
        node: idx,
        nodeTitle: def.title ?? n.type,
        param: p.key,
        defaultLabel: p.label,
        def: p,
        suggested: !p.advanced && !def.previewParams?.includes(p.key) && !(p.kind === "number" && (p.time || p.pick))
          && !(idx === inputIndex && ["start", "end"].includes(p.key)) && (def.visible?.(p.key, n.params) ?? true),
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
        !!r.form.input && Array.isArray(r.form.fields)
      );
    }).flatMap((record) => {
      try {
        return [cleanRecord(record)];
      } catch {
        return []; // One damaged tool should not hide the rest.
      }
    });
  } catch {
    return [];
  }
}

function cleanRecord(record: CustomWorkflowRecord): CustomWorkflowRecord {
  const { input, fields, action, topic, blurb, preview } = record.form;
  // Custom forms have one input. Never carry arbitrary variant params over from old storage.
  const form = {
    input: { node: input.node, kind: input.kind, label: input.label, accept: input.accept },
    fields: fields.filter((f) => f.param !== "signIn" && f.param !== "url").map(({ node, param, label }) => ({ node, param, label })),
    action, topic, blurb, preview,
  };
  const { id, title, createdAt, fileKey, omitted } = record;
  return {
    id, title, createdAt, fileKey, omitted, form, graph: sanitizeCustomGraph(record.graph, input.node),
    action: record.action, blurb: record.blurb, topic: record.topic,
  };
}

export function saveCustomWorkflow(list: CustomWorkflowRecord[], record: CustomWorkflowRecord): CustomWorkflowRecord[] {
  const clean = cleanRecord(record);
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

export const MAX_FIXED_BYTES = 10 * 1024 * 1024;
export const MAX_TOOL_BYTES = 15 * 1024 * 1024; // Includes base64 overhead.
const MAX_FILES = 256;
export interface FixedFile {
  node: number;
  file: File;
}

/** Collect secondary inputs before removing session asset ids from the graph. */
export function fixedInputs(graph: Graph, input: number, assets: ReadonlyMap<string, Blob>) {
  const files: FixedFile[] = [];
  const omitted: string[] = [];
  let size = 0;
  graph.nodes.forEach(({ type, params: p }, node) => {
    const kind = INPUT_KIND_MAP[type]?.kind;
    if (node === input || (kind !== "file" && kind !== "files")) return;
    const ids = Array.isArray(p.assetIds) ? p.assetIds : [p.assetId];
    const names = Array.isArray(p.names) ? p.names : [p.name];
    for (let i = 0; i < Math.max(ids.length, names.length); i++) {
      const blob = assets.get(ids[i]);
      const name = String(names[i] || (blob as File | undefined)?.name || "file").split(/[\\/]/).pop() || "file";
      if (!blob || size + blob.size > MAX_FIXED_BYTES || files.length >= MAX_FILES) {
        if (names[i] || ids[i]) omitted.push(name);
        continue;
      }
      size += blob.size;
      files.push({ node, file: new File([blob], name, { type: blob.type }) });
    }
  });
  return { files, omitted };
}

/** Attach to a fresh graph. Each worker needs its own registration for every file. */
export function attachFixedFiles(g: Graph, files: FixedFile[], add: (file: File, nodeId: string) => string) {
  for (const { node, file } of files) {
    const n = g.nodes[node];
    const id = add(file, n.id);
    const p = n.params;
    if (Array.isArray(p.assetIds)) {
      p.assetIds.push(id);
      (p.names as string[]).push(file.name);
      p.name = p.assetIds.length === 1 ? file.name : `${p.assetIds.length} files`;
    } else {
      p.assetId = id;
      p.name = file.name;
    }
  }
}

/** Only an opaque key goes into localStorage. Wait for the bytes to commit before publishing it. */
function fileTransaction<T>(mode: IDBTransactionMode, request: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("toolbox.custom-files", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("files");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction("files", mode);
        const op = request(tx.objectStore("files"));
        tx.oncomplete = () => resolve(op.result);
        tx.onabort = () => reject(tx.error);
      } catch (e) {
        reject(e);
      } finally {
        db.close();
      }
    };
  });
}

export async function storeFixedFiles(files: FixedFile[]) {
  if (!files.length) return undefined;
  const key = crypto.getRandomValues(new Uint32Array(4)).join("-");
  // A File from the chooser can still be backed by the original on disk.
  const copies = await Promise.all(files.map(async ({ node, file }) => ({
    node, file: new File([await file.arrayBuffer()], file.name, { type: file.type }),
  })));
  await fileTransaction("readwrite", (store) => store.add(copies, key));
  return key;
}

export async function loadFixedFiles(key?: string): Promise<FixedFile[]> {
  if (!key) return [];
  const files = await fileTransaction("readonly", (store) => store.get(key));
  if (!files) throw new Error("The files for this tool are missing. Pin it again.");
  return files;
}

export function removeFixedFiles(key: string) {
  return fileTransaction("readwrite", (store) => store.delete(key));
}

interface EmbeddedFile {
  node: number;
  name: string;
  type: string;
  data: string;
}

export async function embedFiles(files: FixedFile[]): Promise<EmbeddedFile[]> {
  return Promise.all(files.map(async ({ node, file }) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return { node, name: file.name, type: file.type, data: btoa(binary) };
  }));
}

const KIND = "toolbox-tool";
const NEWER = "This tool needs a newer version of Toolbox.";
const RESERVED = /^(?:assetIds?|paths?|folder|lastSaved|names|url|signIn|cookies?|__proto__|constructor|prototype)$/i;
const localPath = /^(?:file:|app:|[a-z]:[\\/]|[\\/]|~[\\/]|\.\.?[\\/])/i;
const safeText = (v: unknown): v is string => typeof v === "string" && !localPath.test(v.trim()) && !privateText(v);
const fileName = (s: unknown): s is string => safeText(s) && !!s && s !== "." && s !== ".." && !/[\\/:\x00-\x1f]/.test(s);
const only = (v: unknown, keys: string[]) => !!v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).every((k) => keys.includes(k));

/** Reject local references even inside custom settings such as a dither recipe. */
function portable(v: unknown, depth = 0): boolean {
  if (depth > 20) return false;
  if (typeof v === "string") return safeText(v);
  if (!v || typeof v !== "object") return true;
  return Object.entries(v).every(([k, value]) => !RESERVED.test(k) && portable(value, depth + 1));
}

export function exportCustomWorkflow(record: CustomWorkflowRecord, files: EmbeddedFile[] = [], defOf?: Lookup): string {
  const { title, blurb, topic, action, form, omitted } = cleanRecord(record);
  const graph = sanitizeCustomGraph(record.graph, form.input.node, defOf);
  for (const n of graph.nodes) {
    for (const key of Object.keys(n.params)) if (RESERVED.test(key)) delete n.params[key];
    // Which camera and microphone is this computer's business (and an iPhone's name often says whose it is).
    if (n.type === "input.webcam") for (const key of ["camera", "mic"]) if (n.params[key]) n.params[key] = "";
  }
  if (!portable(graph) || !portable(form) || ![title, blurb, action].every(safeText)) {
    throw new Error("Remove local paths and private text before sharing this tool.");
  }
  const tool = { kind: KIND, version: 1, title, blurb, topic, action, graph, form, omitted, files };
  const text = JSON.stringify(tool);
  if (new Blob([text]).size > MAX_TOOL_BYTES) throw new Error("This tool is too large to share.");
  return text;
}

function readEmbedded(raw: EmbeddedFile[], graph: Graph, input: number): FixedFile[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_FILES) return null;
  const files: FixedFile[] = [];
  let size = 0;
  for (const item of raw) {
    if (!only(item, ["node", "name", "type", "data"])) return null;
    const { node, name, type, data } = item;
    if (!Number.isInteger(node) || node === input || !fileName(name) || typeof type !== "string" || !/^(?:[\w.+-]+\/[\w.+-]+)?$/.test(type)) return null;
    const kind = INPUT_KIND_MAP[graph.nodes[node]?.type]?.kind;
    if (kind !== "files" && (kind !== "file" || files.some((f) => f.node === node))) return null;
    if (typeof data !== "string") return null;
    const binary = atob(data);
    size += binary.length;
    if (size > MAX_FIXED_BYTES || btoa(binary) !== data) return null;
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    files.push({ node, file: new File([bytes], name, { type }) });
  }
  return files;
}

/** The graph reader repairs damaged graphs. Shared tools must pass without any repairs. */
function validGraph(g: Graph, defOf: Lookup): boolean {
  if (!only(g, ["version", "nodes", "edges"]) || g.version !== 1 || !Array.isArray(g.nodes) || !Array.isArray(g.edges)
    || !g.nodes.length || g.nodes.length > 256 || g.edges.length > 1024 || !portable(g)) return false;
  const defs = new Map<string, NonNullable<ReturnType<Lookup>>>();
  for (const n of g.nodes) {
    if (!only(n, ["id", "type", "params", "position"]) || !safeText(n.id) || !n.id || defs.has(n.id) || typeof n.type !== "string"
      || !only(n.position, ["x", "y"]) || !Number.isFinite(n.position.x) || !Number.isFinite(n.position.y)) return false;
    const def = defOf(n.type);
    if (!def) throw new Error(NEWER);
    defs.set(n.id, def);
    const defaults = def.defaults();
    if (!only(n.params, Object.keys(defaults)) || JSON.stringify(withoutSecrets(n.params, def.params)) !== JSON.stringify(n.params)) return false;
    for (const [key, value] of Object.entries(n.params)) {
      const pd = def.params.find((d) => d.key === key);
      if (pd && pd.kind !== "custom") {
        if (!validValue(pd, value)) return false;
      } else if (value === null || Array.isArray(value) || typeof value !== typeof defaults[key]) return false;
      if (key === "name" && value && !fileName(value)) return false;
    }
    n.params = { ...defaults, ...n.params };
  }
  const ids = new Set<string>();
  for (const e of g.edges) {
    if (!only(e, ["id", "source", "target", "sourceHandle", "targetHandle"]) || !safeText(e.id) || !e.id || ids.has(e.id)
      || !safeText(e.sourceHandle) || !safeText(e.targetHandle) || !e.sourceHandle || !e.targetHandle) return false;
    ids.add(e.id);
    const source = defs.get(e.source);
    const target = defs.get(e.target);
    if (!source || !target) return false;
    const outputs = source.outputsFor?.(g.nodes.find((n) => n.id === e.source)!.params) ?? source.outputs;
    if (outputs && !outputs.some((p) => p.key === e.sourceHandle)) return false;
    if (target.inputs && !target.inputs.some((p) => p.key === e.targetHandle)) return false;
  }
  const checked = checkGraph(JSON.stringify(g), () => ({}), () => "");
  return !checked.notes.length && checked.graph.edges.length === g.edges.length;
}

export function importCustomWorkflow(text: string, defOf: Lookup): (CustomWorkflowRecord & { files: FixedFile[] }) | null {
  if (text.length > MAX_TOOL_BYTES || new Blob([text]).size > MAX_TOOL_BYTES) return null;
  try {
    const raw = JSON.parse(text);
    if (raw?.kind !== KIND) return null;
    if (Number.isInteger(raw.version) && raw.version > 1) throw new Error(NEWER);
    if (raw.version !== 1 || !only(raw, ["kind", "version", "title", "blurb", "topic", "action", "graph", "form", "files", "omitted"])) return null;
    const { title, blurb, topic, action, graph, omitted } = raw;
    const form: WorkflowForm = raw.form;
    if (!safeText(title) || !safeText(blurb) || !safeText(action) || !VALID_TOPICS.has(topic)
      || !only(form, ["input", "fields", "action", "topic", "blurb", "preview"]) || form.action !== action || form.topic !== topic
      || (form.blurb !== undefined && !safeText(form.blurb)) || !only(form.input, ["node", "kind", "label", "accept"])
      || (form.input.label !== undefined && !safeText(form.input.label)) || (form.input.accept !== undefined && !safeText(form.input.accept))
      || !Array.isArray(form.fields) || form.fields.length > 32 || !form.fields.every((f) =>
        only(f, ["node", "param", "label"]) && safeText(f.param) && !RESERVED.test(f.param) && (f.label === undefined || safeText(f.label)))
      || (omitted !== undefined && (!Array.isArray(omitted) || !omitted.every(fileName))) || !validGraph(graph, defOf)) return null;
    const input = graph.nodes[form.input.node];
    if (!input || !Object.hasOwn(INPUT_KIND_MAP, input.type) || INPUT_KIND_MAP[input.type].kind !== form.input.kind) return null;
    if (form.input.kind === "text" && input.params.text) return null;
    const files = readEmbedded(raw.files, graph, form.input.node);
    if (!files) return null;
    const record = { title, blurb, topic, action, graph, form, omitted, files, id: makeCustomId(title), createdAt: Date.now() };
    if (validateCustomRecord(record, defOf).length) return null;
    return { ...cleanRecord(record), files };
  } catch (e) {
    if (e instanceof Error && e.message === NEWER) throw e;
    return null;
  }
}
