import { createContext } from "react";
import type { Node } from "@xyflow/react";
import type { Shape } from "../runtime/evaluate";
import type { NodeFacts, NodeStatus, Params } from "../runtime/types";

export type ToolNodeData = { type: string; params: Params };
export type ToolFlowNode = Node<ToolNodeData, "tool">;

/** What the window knows about each node's last run. */
export interface NodeRuntime {
  status: NodeStatus | "running";
  ms?: number;
  error?: string;
  bitmap?: ImageBitmap;
  size?: { width: number; height: number };
  /** Text output (possibly cut short). */
  text?: string;
  fileInfo?: { name: string; bytes: number };
  /** What a Syphon Out node is sending. */
  live?: string;
  /** Where a Save node last wrote its file. */
  savedTo?: string;
  /** Video, audio or document summary. */
  info?: string;
  /** What the node found when it last ran, for the inspector. */
  facts?: NodeFacts;
  /** While running: 0–1, or -1 when unknown. */
  progress?: number;
  progressLabel?: string;
}

export const RuntimeContext = createContext<Record<string, NodeRuntime>>({});

/** What each output carries, by "nodeId:port", so mapped nodes can show video handles. */
export const ShapesContext = createContext<ReadonlyMap<string, Shape>>(new Map());

export interface Actions {
  setNodeFile(nodeId: string, file: File): void;
  setNodeFiles(nodeId: string, files: File[]): void;
  /** Shows this node's output behind the graph, or stops showing it. */
  togglePreview(nodeId: string): void;
  /** Renders what feeds a Save node and saves it. */
  saveNode(nodeId: string): void;
  /** Renders what feeds a job node, without writing files. */
  runNode(nodeId: string): void;
  /** Plays or pauses a node's sound (shown behind the graph while it plays). */
  play?(nodeId: string): void;
}

export const ActionsContext = createContext<Actions>({ setNodeFile: () => {}, setNodeFiles: () => {}, togglePreview: () => {}, saveNode: () => {}, runNode: () => {} });

/** The node whose output fills the background, if any. */
export const PreviewContext = createContext<string | undefined>(undefined);

/** The node playing, if any. */
export const PlayingContext = createContext<string | undefined>(undefined);
