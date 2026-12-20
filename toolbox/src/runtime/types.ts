// Plain data types shared by the graph runtime, the nodes and the UI.
// Nothing here touches the DOM, so the runtime can run in a worker or in Node.
import type { Grid } from "../../../ascii/src/engine/convert";
import type { Settings as AsciiSettings } from "../../../ascii/src/engine/settings";

/** What a wire carries. */
export type PortType = "image" | "video" | "audio" | "text" | "grid" | "document" | "file";

export interface ImageValue {
  kind: "image";
  width: number;
  height: number;
  /** RGBA, row-major. */
  data: Uint8ClampedArray;
  /** Size relative to the full-size render: below 1 for downscaled preview frames. */
  scale?: number;
  /** Original uploaded image Blob (set on input.file so metadata/EXIF nodes can inspect or strip losslessly). */
  origin?: Blob;
  /** Original filename when available. */
  name?: string;
}

export interface TextValue {
  kind: "text";
  text: string;
  /** What the text is, so a Save node can pick the extension. Plain when absent. */
  format?: "plain" | "html" | "ansi" | "svg" | "json" | "css";
  /** The file name Save gives it when its own is left empty, without the extension ("text" when absent). */
  name?: string;
}

/** An ASCII Lab character grid plus what's needed to draw it again. */
export interface GridValue {
  kind: "grid";
  grid: Grid;
  /** The settings it was converted with (font, colours, mode). */
  settings: AsciiSettings;
  glyphs: string[];
}

/**
 * Where a file's bytes are: in memory, or in Toolbox's scratch folder on disk (desktop app only,
 * for big results such as encoded videos). Helpers in nodes/bytes.ts work with either.
 */
export type Bytes = { in: "memory"; bytes: Uint8Array } | { in: "disk"; path: string; size: number };

/**
 * A video or sound file in the scratch folder (a download, a converted copy, an encoded video),
 * read through the desktop app's `url` a range at a time instead of whole.
 */
export interface DiskMedia {
  kind: "disk";
  path: string;
  size: number;
  name: string;
  /** MIME type. */
  type: string;
  url: string;
}

/** A media file a node reads: a Blob (a dropped file) or a file on disk (see nodes/source.ts). */
export type MediaFile = Blob | DiskMedia;

export interface FileValue {
  kind: "file";
  name: string;
  mime: string;
  data: Bytes;
  /** Every file a Save node writes when it was fed a list (this file is the first of them). */
  batch?: FileValue[];
}

/** One frame of a video, at its place in time (seconds). */
export interface FrameItem {
  value: Value;
  timestamp: number;
  duration: number;
  /** The file it came from, for a list of images, so a batch keeps their names. */
  name?: string;
}

/** How to read a video's frames for playback rather than for Render. */
export interface FrameOptions {
  /** Frames no larger than this on their longest side (with `scale` set), as in the live preview. */
  maxSide?: number;
  /** Start this many seconds in. Timestamps still count from the start of the video. */
  from?: number;
  /**
   * The play clock, in seconds: frames that start before it are already too late to show, so a
   * source may skip them without drawing them (and every frame node after it is spared too).
   */
  skipTo?: () => number;
  /** Shown as it happens (Syphon Out): a live source gives only its newest frame, not every one. */
  live?: boolean;
}

/**
 * A sequence of frames: a video file, a webcam, the pages of a PDF, or any of
 * those after a frame node has been mapped over every frame.
 */
export interface VideoValue {
  kind: "video";
  /** What each frame is. Image for real video; grid or text after e.g. ASCII convert. */
  of: "image" | "grid" | "text" | "file";
  /** Full-size frame size. */
  width: number;
  height: number;
  /** Seconds; 0 while unknown (a webcam that is still recording). */
  duration: number;
  /** Frames per second, 0 when unknown. */
  fps: number;
  /** The frame at the playhead: preview size during live preview. */
  poster: Value;
  /** What the node's card says about it instead of its size and length ("128 images in Holiday"). */
  about?: string;
  /** Where the sound comes from, kept through every frame node so Encode video can add it back. */
  audioSource?: MediaFile;
  /**
   * The part of `origin` and `audioSource` the frames come from (a trimmed Video file), in the file's seconds.
   * Frame timestamps still start at 0.
   */
  range?: { start: number; end: number };
  /** Sound recorded alongside live frames (a webcam's microphone), ready once the frames end. */
  soundLater?: () => Promise<Blob | undefined>;
  /** Set only by input nodes, when frames are still the file's own (lets encoders skip decoding). */
  origin?: MediaFile;
  /**
   * Full-size frames in order. Each call starts from the beginning, or from `opts.from`; sources
   * that can't make smaller frames or skip ahead ignore those options.
   */
  frames(signal?: AbortSignal, opts?: FrameOptions): AsyncIterable<FrameItem>;
  /**
   * Set on a reader's share of frames that other job nodes read at the same time: says this
   * reader won't read them (a cache hit, a missing input, an error), so the others don't wait for it.
   */
  release?(): void;
}

/** Encoded audio (any container ffmpeg reads, including a video file's sound). */
export interface AudioValue {
  kind: "audio";
  name: string;
  mime: string;
  bytes: Uint8Array;
  /** Seconds, when known. */
  duration?: number;
  /** What the node's card says about it instead of its name and length ("12 sounds in Podcasts"). */
  about?: string;
}

export interface DocumentValue {
  kind: "document";
  name: string;
  bytes: Uint8Array;
  pageCount: number;
  /** What the node's card says about it instead of its page count ("8 PDFs in Invoices"). */
  about?: string;
  /** Every document in a multi-PDF input (this document is the previewed one). */
  batch?: DocumentValue[];
}

/** One whole file of an EachValue, opened only when its turn comes. */
export interface EachItem {
  /** Tells files apart across Renders (a path with its size and modified time), for cache keys. */
  id: string;
  /** Relative to the folder, with "/" between sub-folders: Save keeps the sub-folder. */
  name: string;
  load(): Promise<Value>;
  /** Set on Render when the nodes after it failed on this file, so it isn't counted as done. */
  failed?: boolean;
}

/**
 * Whole files one after another (a Folder of videos, sounds or PDFs), only on Render: the runtime
 * runs everything after the node once per file (see evaluateEach), and Save nodes collect one file
 * from each run. In live preview the node gives just the previewed file instead.
 */
export interface EachValue {
  kind: "each";
  /** What each file is. */
  of: "video" | "audio" | "document";
  items: EachItem[];
  about?: string;
}

export type Value = ImageValue | TextValue | GridValue | FileValue | VideoValue | AudioValue | DocumentValue | EachValue;

/** Turns a value of one port type into another, so e.g. a Grid output can feed an Image input. */
export interface Converter {
  from: PortType;
  to: PortType;
  label: string;
  convert(v: Value): Promise<Value>;
}

export type Params = Record<string, unknown>;

export interface PortDef {
  key: string;
  label: string;
  type: PortType;
  /** The node runs without it. */
  optional?: boolean;
  /**
   * Takes a whole video as well as a single value (e.g. Images to PDF makes one
   * page per frame). Without this, a video wired into a frame node maps the node
   * over every frame.
   */
  sequence?: boolean;
}

/**
 * What a node found the last time it ran, so its settings can fit it: the names of the things it
 * previews one of, and the size, length or pages of what it works on. Worked out by the runtime from
 * the node's input (or, for a source node, its own output), plus NodeDef.facts for the names.
 */
export interface NodeFacts {
  /** What a `pick` setting chooses from, in order (playlist videos, files, pages). */
  items?: string[];
  /** Seconds of the video or sound. */
  duration?: number;
  /** Frames in the video (images in a list), when known. */
  frames?: number;
  /** Full-size picture size (not the smaller live-preview frame). */
  width?: number;
  height?: number;
  /** Pages in the document. */
  pages?: number;
}

/** A slider's range for what the node has seen; typed values may still go to the setting's own min and max. */
export interface NumberFit {
  min?: number;
  max?: number;
  /** One-click values (e.g. 720, 1080, Original). */
  picks?: { label: string; value: number }[];
  /** A word on what the value means here ("0:25 each"). */
  note?: string;
}

/** A number setting. Its value stays a plain number whatever the inspector draws for it. */
export interface NumberParam {
  key: string;
  label: string;
  kind: "number";
  min: number;
  max: number;
  step: number;
  /** Picks one of the node's items, counting from 1: shown as a list of their names once known (NodeFacts.items). */
  pick?: boolean;
  /** A % of the way through the video or sound: shown and typed as a time once its length is known. */
  time?: boolean;
  /** The slider moves in proportion (10 → 100 takes as long as 100 → 1000), for wide ranges. A min of 0 stays the first stop. */
  log?: boolean;
  /** The slider's range and quick picks for what the node has seen (its image's size, its video's length). */
  fit?(facts: NodeFacts, params: Params): NumberFit | undefined;
}

/** `advanced` settings sit folded away under Advanced in the inspector. */
export type ParamDef = { advanced?: boolean } & (
  | NumberParam
  | { key: string; label: string; kind: "select"; options: { value: string; label: string }[] }
  /** `commit` applies the value on Enter or blur instead of every keystroke. */
  | { key: string; label: string; kind: "text"; secret?: boolean; multiline?: boolean; commit?: boolean; placeholder?: string }
  | { key: string; label: string; kind: "toggle" }
  /** A number of seconds, typed and shown as m:ss.d (it stays a number, so saved graphs keep working). */
  | { key: string; label: string; kind: "time" }
  /** One of the computer's cameras or microphones, by name; "" lets the system choose (src/cameras.ts). */
  | { key: string; label: string; kind: "camera" | "microphone" }
  /** Edited by a node-specific inspector panel (e.g. Dither Lab's effect stack). */
  | { key: string; label: string; kind: "custom" }
);

export interface RunContext {
  /** "preview" works on small frames and skips job nodes; "render" does everything at full size. */
  mode: "preview" | "render";
  /** Files dropped into the app, by id. */
  assets: ReadonlyMap<string, Blob>;
  /** The node being run. */
  nodeId?: string;
  /** The open graph (tab) being run: node ids are only unique within one. */
  scope?: string;
  /** Live frames from a Webcam node, by node id. */
  cameras?: ReadonlyMap<string, CameraFeed>;
  /** Reports progress of a long job, 0–1. */
  progress?(fraction: number, label?: string): void;
  /** The number of the video frame being made, when the node runs on every frame (for noise that moves). */
  frame?: number;
  /** Aborted when Render is cancelled. */
  signal?: AbortSignal;
  /**
   * The file this run is for, when the nodes after a Folder of videos, sounds or PDFs run once per
   * file: Save names what it writes after it.
   */
  item?: { name: string; index: number };
}

/** The worker's side of a webcam: the newest frame, and a recording to stream from. */
export interface CameraFeed {
  /** Bumped on every new frame, so previews re-run. */
  version: number;
  latest?: ImageValue;
  /** Why there are no frames: the chosen camera isn't connected, say. */
  problem?: string;
  /** Frames from now until the recording stops. */
  record(signal?: AbortSignal, live?: boolean): AsyncIterable<FrameItem>;
  /** The microphone's recording, when this Render records sound; resolves after Stop. */
  sound?: Promise<Blob | undefined>;
}

/** Which params the timeline under the canvas draws as handles, and how. */
export interface NodeTimeline {
  /** Start and End param keys (End 0 = to the end). */
  range?: { start: string; end: string };
  /** A param holding cut times as text, "0:30, 1:15" (Split's Cut at). */
  marks?: string;
  /** A param holding parts as text, "0:10-0:25, 1:00-1:30" (Split's Parts). */
  parts?: string;
  /** The range is taken out rather than kept (Cut audio's Take this part out). */
  remove?: (p: Params) => boolean;
  /** Which of the above these settings use (Split: marks or parts, by its mode); all of them when absent. */
  uses?: (p: Params) => "range" | "marks" | "parts" | "cuts" | undefined;
  /** Cut times worked out from the settings, drawn but not draggable (Split every … seconds, equal parts). */
  cuts?: (p: Params, duration: number) => number[];
}

export interface NodeDef {
  type: string;
  title: string;
  category: "input" | "image" | "video" | "audio" | "text" | "pdf" | "output";
  description: string;
  inputs: PortDef[];
  outputs: PortDef[];
  params: ParamDef[];
  defaults(): Params;
  /** Hides params that don't apply to the current values. */
  visible?(key: string, params: Params): boolean;
  /**
   * The output ports for these settings, when they differ from `outputs` (a Folder of files gives
   * images, videos, sounds or PDFs). Keys stay the same so wires stay put.
   */
  outputsFor?(params: Params): PortDef[];
  /**
   * On Render, outputs whole files one after another (an EachValue) for these settings: the nodes
   * after it run once per file.
   */
  each?(params: Params): boolean;
  /** frame = runs during live preview; job = runs only on Render. */
  kind: "frame" | "job";
  /** A job node that, fed a list (Several images), runs once per item on Render, like a frame node does. */
  perItem?: boolean;
  /** Output nodes whose File result the window writes to disk after Render. */
  saves?: boolean;
  /** Kept so older graphs still open, but no longer offered in the Add node menu. */
  hidden?: boolean;
  /** Only offered in the desktop app (it reads folders on the computer). */
  desktopOnly?: boolean;
  /** Only offered in the desktop app on a Mac (Syphon). */
  macOnly?: boolean;
  /**
   * Output changes on its own (a webcam's newest frame). Its results, and those of
   * every node after it, are never cached: they would only fill the cache with
   * stale frames.
   */
  live?: boolean;
  /**
   * Extra cache-key material for nodes whose output depends on more than
   * params and inputs (a file input's asset id, or the run mode).
   */
  cacheKey?(params: Params, ctx: RunContext): string;
  /**
   * Params that only pick what the live preview shows (a video's playhead, which image or page
   * is previewed). Render's result doesn't depend on them, so changing one never re-renders.
   */
  previewParams?: string[];
  /** True when this job, set like this, does depend on them: it uses the very frame the playhead is on. */
  usesPoster?(params: Params): boolean;
  /**
   * The names a `pick` setting chooses from, and anything else about what the node works on that the
   * runtime can't see in its values (a playlist's titles, a folder's files). Merged over the facts the
   * runtime works out itself; called whether or not the node ran (a cache hit, an error).
   */
  facts?(params: Params, inputs: Record<string, Value | undefined>, ctx: RunContext): Partial<NodeFacts> | undefined;
  /** Time settings the timeline can show and edit, in seconds of this node's input. */
  timeline?: NodeTimeline;
  run(inputs: Record<string, Value | undefined>, params: Params, ctx: RunContext): Promise<Record<string, Value>>;
}

export interface GraphNode {
  id: string;
  type: string;
  params: Params;
  position: { x: number; y: number };
}

export interface GraphEdge {
  id: string;
  source: string;
  sourceHandle: string;
  target: string;
  targetHandle: string;
}

export interface Graph {
  version: 1;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** `stale`: a job node's last render, shown although something before it has changed since. */
export type NodeStatus = "ok" | "cached" | "stale" | "skipped" | "waiting" | "error";

export interface NodeResult {
  status: NodeStatus;
  outputs: Record<string, Value>;
  key?: string;
  /**
   * What Render would make here: the same in preview and render, and blind to preview-only
   * params. Job nodes are cached by it, and a job's last render is stale when it differs.
   */
  renderKey?: string;
  /** Like renderKey, but also different for another playhead: for jobs that use the frame it is on (usesPoster). */
  posterKey?: string;
  ms?: number;
  error?: string;
  /** What the node found, for the inspector (see NodeFacts). */
  facts?: NodeFacts;
}
