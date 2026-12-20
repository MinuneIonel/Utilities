// Simple view's rules, kept apart from React and the nodes so they can be tested on their own: what
// a workflow's form declares, whether it fits the workflow's graph, which view a launch opens in,
// and what a form remembers between launches (settings and folder, never files or links).
import { withoutSecrets } from "./graph-file.ts";
import type { ParamDef, Params } from "./runtime/types";

/** What the person gives a workflow: a file, several, a folder (desktop app), a link, some text, the camera, or nothing. */
export type InputKind = "file" | "files" | "folder" | "link" | "text" | "camera" | "none";

/** File-based input modes a unified workflow can switch between without duplicating tiles. */
export type InputMode = "file" | "files" | "folder";

/** Alternate input node swapped into `input.node` when the user drops multiple files or switches to a folder. */
export interface InputVariant {
  type: string;
  params?: Params;
  /** Override for the Save node's `name` param in this mode (e.g. "" so batch files keep their names). */
  saveName?: string;
}

/** What a workflow is about, for the icon on its tile. */
export type Topic = "video" | "sound" | "image" | "pdf" | "text" | "link" | "camera";

/** A workflow shown as a form in Simple view. Nodes are counted by their place in the chain, from 0. */
export interface WorkflowForm {
  /** Which node takes the person's input, and what kind. `label` heads the input area. */
  input: {
    node: number;
    kind: InputKind;
    label?: string;
    accept?: string;
    /** Alternate input modes (e.g. 1 file ↔ several files ↔ desktop folder) supported by this workflow. */
    variants?: Partial<Record<InputMode, InputVariant>>;
  };
  /** Settings shown on the form: a node's param under a friendlier label. At most 4. */
  fields: { node: number; param: string; label?: string }[];
  /** The node whose output is shown as the preview (default: the last node that runs live). */
  preview?: number;
  /** Button text: "Download", "Convert", "Make PDF"… */
  action: string;
  topic: Topic;
  /** The tile's text, when the workflow's description talks about the graph. */
  blurb?: string;
}

export const MAX_FIELDS = 4;

/** The param each input kind writes into its node. */
export const INPUT_PARAM: Record<InputKind, string | undefined> = {
  file: "assetId",
  files: "assetIds",
  folder: "folder",
  link: "url",
  text: "text",
  camera: undefined,
  none: undefined,
};

/** Custom params a form can still show: Dither's effect stack, as a pick of its ready-made looks. */
export const LOOK_PARAMS = new Set(["dither.recipe:recipe"]);

/** What the checks need to know about a node type (a NodeDef fits). */
export interface FormNodeDef {
  kind: "frame" | "job";
  params: ParamDef[];
  defaults(): Params;
  visible?(key: string, params: Params): boolean;
  saves?: boolean;
  previewParams?: string[];
}

/** Max number of `fields` on one node that can appear at the same time, using `def.visible` when present. */
function maxVisibleOnNode(def: FormNodeDef | undefined, params: string[]): number {
  if (!def?.visible) return params.length;
  const shown = new Set(params);
  const toggles = def.params.filter((d) => shown.has(d.key) && (d.kind === "select" || d.kind === "toggle"));
  let states: Params[] = [def.defaults()];
  for (const t of toggles) {
    const vals: unknown[] = t.kind === "toggle" ? [false, true] : t.kind === "select" ? t.options.map((o) => o.value) : [];
    if (!vals.length || states.length * vals.length > 64) break;
    states = states.flatMap((s) => vals.map((v) => ({ ...s, [t.key]: v })));
  }
  let best = 0;
  for (const s of states) {
    let n = 0;
    for (const k of params) if (def.visible(k, s)) n++;
    if (n > best) best = n;
  }
  return best;
}

/** One sentence per thing in `form` that doesn't fit the workflow's chain of node types. Empty when it all fits. */
export function formProblems(form: WorkflowForm, types: string[], defOf: (type: string) => FormNodeDef | undefined): string[] {
  const problems: string[] = [];
  const nodeAt = (i: number, what: string) => {
    if (!Number.isInteger(i) || i < 0 || i >= types.length) {
      problems.push(`${what} points at node ${i}, but the chain has ${types.length}.`);
      return undefined;
    }
    const def = defOf(types[i]);
    if (!def) problems.push(`${what} points at ${types[i]}, which isn't a node type.`);
    return def;
  };
  for (const t of types) if (!defOf(t)) problems.push(`The chain has ${t}, which isn't a node type.`);

  const input = nodeAt(form.input.node, "The input");
  const param = INPUT_PARAM[form.input.kind];
  if (input && param && !(param in input.defaults())) problems.push(`The ${form.input.kind} input needs ${types[form.input.node]} to have ${param}.`);
  if (form.input.kind === "camera" && input && types[form.input.node] !== "input.webcam") problems.push("The camera input must be a Webcam node.");
  if (form.input.variants) {
    for (const [mode, v] of Object.entries(form.input.variants) as [InputMode, InputVariant | undefined][]) {
      if (!v) continue;
      const vDef = defOf(v.type);
      if (!vDef) problems.push(`The ${mode} variant points at ${v.type}, which isn't a node type.`);
      else {
        const vp = INPUT_PARAM[mode];
        if (vp && !(vp in vDef.defaults())) problems.push(`The ${mode} variant needs ${v.type} to have ${vp}.`);
      }
    }
  }

  const byNode = new Map<number, string[]>();
  for (const f of form.fields) byNode.set(f.node, [...(byNode.get(f.node) ?? []), f.param]);
  let maxVisible = 0;
  for (const [node, list] of byNode) maxVisible += maxVisibleOnNode(Number.isInteger(node) && node >= 0 && node < types.length ? defOf(types[node]) : undefined, list);
  if (maxVisible > MAX_FIELDS) problems.push(`${maxVisible} fields; a form shows at most ${MAX_FIELDS}.`);
  const seen = new Set<string>();
  for (const f of form.fields) {
    const def = nodeAt(f.node, `The field ${f.param}`);
    if (!def) continue;
    const key = `${f.node}.${f.param}`;
    if (seen.has(key)) problems.push(`The field ${key} is there twice.`);
    seen.add(key);
    const p = def.params.find((d) => d.key === f.param);
    if (!p) problems.push(`${types[f.node]} has no setting ${f.param}.`);
    else if (p.kind === "custom" && !LOOK_PARAMS.has(`${types[f.node]}:${f.param}`)) problems.push(`${types[f.node]}'s ${f.param} has its own panel, which a form can't show.`);
    if (f.node === form.input.node && f.param === param) problems.push(`The field ${f.param} is the input itself.`);
  }
  if (form.preview !== undefined) nodeAt(form.preview, "The preview");
  if (!form.action.trim()) problems.push("The button has no text.");
  const saves = types.filter((t) => defOf(t)?.saves).length;
  if (saves !== 1) problems.push(`A form saves through exactly one Save node; this chain has ${saves}.`);
  return problems;
}

/** The node the preview shows: the form's choice, or the last one that runs live. */
export function previewNode(form: WorkflowForm, types: string[], defOf: (type: string) => FormNodeDef | undefined): number | undefined {
  if (form.preview !== undefined) return form.preview;
  for (let i = types.length - 1; i >= 0; i--) if (defOf(types[i])?.kind === "frame") return i;
  return undefined;
}

/** Closing the form stops its worker, so leave a tray drop staged until the job finishes. */
export function trayDropAction(pending: boolean, rendering: boolean, recording: boolean) {
  if (!pending) return "none";
  return rendering || recording ? "wait" : "show";
}

/** Preview text can be truncated. Only report success for a complete result written to the clipboard. */
export async function copyResultText(
  client: { copyText(nodeId: string): Promise<string> },
  nodeId: string,
  write: (text: string) => Promise<boolean>,
): Promise<boolean> {
  try {
    return await write(await client.copyText(nodeId));
  } catch {
    return false;
  }
}

/** Why the button can't run yet, in plain words, or undefined when the input is there. */
export function inputProblem(kind: InputKind, params: Params | undefined, link = ""): string | undefined {
  const p = params ?? {};
  switch (kind) {
    case "file":
      return p.assetId ? undefined : "Choose a file first.";
    case "files":
      return Array.isArray(p.assetIds) && p.assetIds.length ? undefined : "Choose your files first.";
    case "folder":
      return typeof p.folder === "string" && p.folder ? undefined : "Choose a folder first.";
    case "link": {
      const t = link.trim();
      if (!t) return "Paste a link first.";
      return /^https?:\/\/\S+$/i.test(t) ? undefined : "That doesn't look like a link. It starts with https://";
    }
    case "text":
      return String(p.text ?? "").trim() ? undefined : "Type or paste some text first.";
    default:
      return undefined;
  }
}

/** Whether `v` is a value this param can take, so a remembered setting can't break the node. */
export function validValue(def: ParamDef, v: unknown): boolean {
  switch (def.kind) {
    case "number":
      return typeof v === "number" && Number.isFinite(v) && v >= def.min && v <= def.max;
    case "time":
      return typeof v === "number" && Number.isFinite(v) && v >= 0;
    case "select":
      return def.options.some((o) => o.value === v);
    case "toggle":
      return typeof v === "boolean";
    case "text":
    case "camera":
    case "microphone":
      return typeof v === "string";
    case "custom":
      return !!v && typeof v === "object";
  }
}

// ------------------------------------------------------------ what a form remembers

/**
 * Per workflow in localStorage: the fields' values by "node.param", the folder to save in if one was
 * picked, and for a folder workflow the folder it reads (so next week it's the same folder again).
 */
export interface SimpleSettings {
  fields: Record<string, unknown>;
  folder?: string;
  input?: string;
}

export const settingsKey = (workflowId: string) => `toolbox.simple.${workflowId}`;

export function readSettings(text: string | null | undefined): SimpleSettings {
  try {
    const raw = text ? JSON.parse(text) : undefined;
    if (!raw || typeof raw !== "object") return { fields: {} };
    const fields = raw.fields && typeof raw.fields === "object" && !Array.isArray(raw.fields) ? raw.fields : {};
    const out: SimpleSettings = { fields: withoutSecrets(fields) };
    if (typeof raw.folder === "string" && raw.folder) out.folder = raw.folder;
    if (typeof raw.input === "string" && raw.input) out.input = raw.input;
    return out;
  } catch {
    return { fields: {} };
  }
}

/** What to remember: the current value of each field. */
export function settingsOf(form: WorkflowForm, paramsAt: (node: number) => Params | undefined, folder?: string, activeKind?: InputKind, defAt?: (node: number, key: string) => ParamDef | undefined): SimpleSettings {
  const fields: Record<string, unknown> = {};
  for (const f of form.fields) {
    const def = defAt?.(f.node, f.param);
    if (def?.kind === "text" && def.secret) continue;
    const v = paramsAt(f.node)?.[f.param];
    if (v !== undefined) fields[`${f.node}.${f.param}`] = v;
  }
  const out: SimpleSettings = { fields: withoutSecrets(fields) };
  if (folder) out.folder = folder;
  const kind = activeKind ?? form.input.kind;
  const input = kind === "folder" ? paramsAt(form.input.node)?.folder : undefined;
  if (typeof input === "string" && input) out.input = input;
  return out;
}

/**
 * Remembered values to put back, as param patches by node index. Only the form's own fields come
 * back, and only values their param can take: a stale or edited entry is dropped, not applied.
 */
export function settingsPatches(form: WorkflowForm, saved: SimpleSettings, paramDef: (node: number, key: string) => ParamDef | undefined): Map<number, Params> {
  const patches = new Map<number, Params>();
  for (const f of form.fields) {
    const key = `${f.node}.${f.param}`;
    if (!(key in saved.fields)) continue;
    const def = paramDef(f.node, f.param);
    const v = withoutSecrets({ [key]: saved.fields[key] })[key];
    if (!def || (def.kind === "text" && def.secret) || !validValue(def, v)) continue;
    patches.set(f.node, { ...patches.get(f.node), [f.param]: v });
  }
  return patches;
}

/** Which file/folder input modes this workflow offers on the current platform. */
export function availableInputModes(form: WorkflowForm, desktop: boolean): InputMode[] {
  const set = new Set<InputMode>();
  if (form.input.kind === "file" || form.input.kind === "files" || form.input.kind === "folder") set.add(form.input.kind);
  for (const k of Object.keys(form.input.variants ?? {}) as InputMode[]) {
    if (form.input.variants?.[k]) set.add(k);
  }
  if (!desktop) set.delete("folder");
  return (["file", "files", "folder"] as InputMode[]).filter((m) => set.has(m));
}

/** Which view opens */

export type ViewMode = "simple" | "graph";

export const MODE_STORE = "toolbox.mode";

/** New people start in Simple view; someone who already has a graph (an autosave) stays in Graph view. */
export function startMode(stored: string | null | undefined, hasAutosave: boolean): ViewMode {
  if (stored === "simple" || stored === "graph") return stored;
  return hasAutosave ? "graph" : "simple";
}

// ------------------------------------------------------------ Simple home preferences (pinned, recent, hidden)

export interface SimplePrefs {
  pinned: string[];
  recent: string[];
  hidden: string[];
}

export const PREFS_STORE = "toolbox.simple.prefs";
export const MAX_RECENT = 6;

const uniqueStrings = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && x.length > 0))] : [];

export function readPrefs(text: string | null | undefined): SimplePrefs {
  try {
    const raw = text ? JSON.parse(text) : undefined;
    if (!raw || typeof raw !== "object") return { pinned: [], recent: [], hidden: [] };
    return {
      pinned: uniqueStrings(raw.pinned),
      recent: uniqueStrings(raw.recent).slice(0, MAX_RECENT),
      hidden: uniqueStrings(raw.hidden),
    };
  } catch {
    return { pinned: [], recent: [], hidden: [] };
  }
}

export function recordRecent(prefs: SimplePrefs, id: string): SimplePrefs {
  return { ...prefs, recent: [id, ...prefs.recent.filter((x) => x !== id)].slice(0, MAX_RECENT) };
}

export function togglePin(prefs: SimplePrefs, id: string): SimplePrefs {
  const has = prefs.pinned.includes(id);
  return { ...prefs, pinned: has ? prefs.pinned.filter((x) => x !== id) : [...prefs.pinned, id] };
}

export function toggleHide(prefs: SimplePrefs, id: string): SimplePrefs {
  const has = prefs.hidden.includes(id);
  return {
    ...prefs,
    hidden: has ? prefs.hidden.filter((x) => x !== id) : [...prefs.hidden, id],
    pinned: has ? prefs.pinned : prefs.pinned.filter((x) => x !== id),
  };
}
