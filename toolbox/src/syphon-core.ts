// What the Syphon pieces share: the messages between the graph worker and the Syphon process
// (electron/syphon-host.js), and how a source is named. Dependency-free for plain Node tests.
import type { Graph } from "./runtime/types";

export interface SyphonSource {
  uuid: string;
  app: string;
  name: string;
}

/** A source as people see it and as a graph remembers it: ids change every time the other app starts. */
export const sourceLabel = (s: { app: string; name: string }) => (s.app && s.name ? `${s.app}: ${s.name}` : s.app || s.name || "Unnamed");

export type ToSyphon =
  | { t: "out"; id: string; name: string }
  | { t: "frame"; id: string; width: number; height: number; data: ArrayBuffer }
  | { t: "out-stop"; id: string }
  /** `source` is a label, or "" for the first app that isn't Toolbox. */
  | { t: "in"; id: string; source: string }
  /** The last frame was taken in: send the newest one as soon as there is one. */
  | { t: "next"; id: string }
  | { t: "in-stop"; id: string };

export type FromSyphon =
  | { t: "sources"; list: SyphonSource[] }
  | { t: "sent"; id: string; receivers: boolean; error?: string }
  /** A still picture's receivers came or went. */
  | { t: "watched"; id: string; receivers: boolean }
  | { t: "in-frame"; id: string; width: number; height: number; data: ArrayBuffer }
  | { t: "in-state"; id: string; connected: boolean };

/** The node and everything feeding it: the part of a graph one output depends on. */
export function upstream(graph: Graph, id: string): Graph {
  const keep = new Set<string>();
  const stack = [id];
  while (stack.length) {
    const x = stack.pop()!;
    if (keep.has(x)) continue;
    keep.add(x);
    for (const e of graph.edges) if (e.target === x) stack.push(e.source);
  }
  return { ...graph, nodes: graph.nodes.filter((n) => keep.has(n.id)), edges: graph.edges.filter((e) => keep.has(e.target) && keep.has(e.source)) };
}

/** Changes when what an output sends changes, but not when nodes are only moved. */
export const outputKey = (graph: Graph) => JSON.stringify([graph.nodes.map((n) => [n.id, n.type, n.params]), graph.edges.map((e) => [e.source, e.sourceHandle, e.target, e.targetHandle])]);

/** The size to send: no longer than `max` on its longest side (0: as it is). */
export function sendSize(w: number, h: number, max: number): { width: number; height: number } {
  const s = max > 0 ? Math.min(1, max / Math.max(w, h)) : 1;
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}
