// The graph worker's side of Syphon: puts incoming frames into the same feeds webcams use, and
// keeps one live loop per Syphon Out node. Frames go over a port straight to the Syphon process
// (electron/syphon-host.js) and back, so the window never handles them.
import { scaleImage } from "../nodes/image";
import { gridToImage } from "../nodes/ascii";
import { setSyphonSources } from "../nodes/syphon";
import { outputKey, sendSize, sourceLabel, upstream, type FromSyphon, type ToSyphon } from "../syphon-core";
import { AckWindow } from "./pacing";
import { playFrames, sleep } from "./play-frames";
import type { Graph, ImageValue, Value } from "./types";

export interface SyphonDeps {
  /** A frame from a Syphon In node's source. */
  push(id: string, img: ImageValue, t: number): void;
  /** A Syphon In node is gone, or takes another source: forget its last frame. */
  drop(id: string): void;
  /** What a Syphon Out node is fed (`full`: stills at full size instead of preview size). */
  value(graph: Graph, scope: string, id: string, full: boolean): Promise<{ value?: Value; live: boolean; error?: string }>;
  /** Whether a Syphon In node is being recorded: it's kept until that's done, even off screen. */
  recording(id: string): boolean;
  /** Something new to preview: a frame, or other sources to choose from. */
  changed(): void;
  status(scope: string, id: string, text: string): void;
  /** The Syphon process went away. */
  lost(): void;
}

/** One output as the other apps see it. It lasts while its settings and what feeds it change. */
interface Line {
  /** What the Syphon process knows it by: never used twice, so a late answer can't reach another one. */
  wire: string;
  acks: AckWindow;
  since: number;
  frames: number;
  size: string;
  receivers: boolean;
}

interface Out {
  /** Sends a still once more, after Syphon refused it. */
  again?: () => void;
  line: Line;
  scope: string;
  key: string;
  /** Where its video is, in seconds, so a change to the graph carries on from there. */
  t: number;
  abort: AbortController;
}

const RETRY_MS = 400;
const RETRY_FAILED_MS = 1500;
/** The live preview runs at most this often (ms). */
const PREVIEW_MS = 66;

const bytesOf = (img: ImageValue): ArrayBuffer => {
  const { buffer, byteOffset, byteLength } = img.data;
  return (byteOffset === 0 && byteLength === buffer.byteLength ? buffer : img.data.slice().buffer) as ArrayBuffer;
};

export class SyphonLink {
  private port?: MessagePort;
  private outs = new Map<string, Out>();
  private ins = new Map<string, { wire: string; source: string }>();
  private wires = 0;
  private last?: { graph: Graph; scope: string };
  private lastPreview = 0;
  private previewTimer: ReturnType<typeof setTimeout> | undefined;
  private deps: SyphonDeps;

  constructor(deps: SyphonDeps) {
    this.deps = deps;
  }

  connect(port: MessagePort) {
    this.reset();
    this.port = port;
    port.onmessage = (e: MessageEvent<FromSyphon>) => port === this.port && this.handle(e.data);
    port.addEventListener("close", () => {
      if (port !== this.port) return;
      this.reset();
      this.deps.lost();
    });
    port.start();
  }

  private reset() {
    for (const o of this.outs.values()) o.abort.abort();
    for (const id of this.ins.keys()) this.deps.drop(id);
    this.outs.clear();
    this.ins.clear();
    const old = this.port;
    this.port = undefined;
    old?.close();
  }

  private send(m: ToSyphon) {
    this.port?.postMessage(m);
  }

  /** Follows the graph on screen: which Syphon nodes it has, and their settings. */
  sync(graph: Graph, scope: string) {
    this.last = { graph, scope };
    if (!this.port) return;
    const ins = new Map(graph.nodes.filter((n) => n.type === "input.syphon").map((n) => [n.id, String(n.params.source ?? "")]));
    for (const [id, i] of this.ins) {
      if (ins.get(id) === i.source || this.deps.recording(id)) continue;
      this.ins.delete(id);
      this.deps.drop(id);
      this.send({ t: "in-stop", id: i.wire });
    }
    for (const [id, source] of ins) {
      if (this.ins.has(id)) continue;
      const wire = `i${++this.wires}`;
      this.ins.set(id, { wire, source });
      this.send({ t: "in", id: wire, source });
    }

    const wanted = graph.nodes.filter((n) => n.type === "output.syphon" && n.params.on !== false && graph.edges.some((e) => e.target === n.id));
    for (const [id, o] of this.outs) {
      if (wanted.some((n) => n.id === id)) {
        if (o.scope !== scope) this.deps.status(o.scope, id, "");
        continue;
      }
      o.abort.abort();
      this.outs.delete(id);
      this.send({ t: "out-stop", id: o.line.wire });
      this.deps.status(o.scope, id, "");
    }
    for (const n of wanted) {
      const sub = upstream(graph, n.id);
      const key = `${scope}|${outputKey(sub)}`;
      const old = this.outs.get(n.id);
      if (old?.key === key) continue;
      const line = old?.line ?? { wire: `o${++this.wires}`, acks: new AckWindow(), since: performance.now(), frames: 0, size: "", receivers: false };
      this.send({ t: "out", id: line.wire, name: String(n.params.name ?? "").trim() || "Toolbox" });
      const next: Out = { line, scope, key, t: old?.t ?? 0, abort: new AbortController() };
      this.outs.set(n.id, next);
      void this.runOut(next, old, n.id, sub, Number(n.params.max ?? 1920) || 0);
    }
  }

  /** After a recording: lets go of the inputs that were only kept for it. */
  resync() {
    if (this.last) this.sync(this.last.graph, this.last.scope);
  }

  /** Sends one output until it changes. The one before keeps sending until this has its first frame. */
  private async runOut(o: Out, old: Out | undefined, id: string, graph: Graph, max: number) {
    const { signal } = o.abort;
    const { line, scope } = o;
    // Changed again before it had a frame: the one before it goes too.
    signal.addEventListener("abort", () => old?.abort.abort(), { once: true });
    const ready = () => line.acks.ready(signal);
    const show = async (v: Value) => {
      let img = v.kind === "grid" ? gridToImage(v) : v;
      if (img.kind !== "image") throw new Error("Only pictures can be sent");
      const { width, height } = sendSize(img.width, img.height, max);
      img = scaleImage(img, width, height, true);
      if (signal.aborted) return;
      old?.abort.abort();
      old = undefined;
      this.send({ t: "frame", id: line.wire, width, height, data: bytesOf(img) });
      line.acks.sent();
      line.frames++;
      line.size = `${width}×${height}`;
      // A still that became a video counts from here.
      line.since ||= performance.now();
      this.report(o, id);
    };
    while (!signal.aborted) {
      try {
        let { value, live, error } = await this.deps.value(graph, scope, id, false);
        if (signal.aborted) return;
        if (!value) throw new Error(error ?? "Nothing to send yet");
        if (value.kind === "video") {
          if (live) {
            for await (const f of value.frames(signal, { live: true, maxSide: max || undefined })) {
              await ready();
              await show(f.value);
            }
          } else {
            const from = value.duration > 0 ? o.t % value.duration : 0;
            await playFrames(value, {
              signal,
              from,
              maxSide: max || undefined,
              ready,
              show: async (f) => {
                o.t = f.timestamp;
                await show(f.value);
              },
            });
          }
        } else {
          ({ value, error } = await this.deps.value(graph, scope, id, true));
          if (!value) throw new Error(error ?? "Nothing to send yet");
          await ready();
          await show(value);
          line.since = 0;
          o.again = () => void this.runOut(o, undefined, id, graph, max);
          this.report(o, id);
          // The Syphon process keeps announcing it; nothing more to do until the graph changes.
          return;
        }
      } catch (e) {
        if (signal.aborted) return;
        old?.abort.abort();
        old = undefined;
        this.deps.status(scope, id, e instanceof Error ? e.message : String(e));
      }
      await sleep(RETRY_MS, signal);
    }
  }

  private report(o: Out, id: string) {
    const { line } = o;
    const now = performance.now();
    if (line.since && now - line.since < 1000) return;
    const rate = line.since ? `${Math.round((line.frames * 1000) / (now - line.since))} fps` : "still";
    this.deps.status(o.scope, id, `Sending ${line.size} · ${rate}${line.receivers ? "" : " · no app is showing it yet"}`);
    if (line.since) line.since = now;
    line.frames = 0;
  }

  private previewSoon() {
    if (this.previewTimer) return;
    this.previewTimer = setTimeout(() => {
      this.previewTimer = undefined;
      this.lastPreview = performance.now();
      this.deps.changed();
    }, Math.max(0, this.lastPreview + PREVIEW_MS - performance.now()));
  }

  /** The node an answer is for; none if it has another source by now. */
  private inputOf(wire: string) {
    return [...this.ins].find(([, i]) => i.wire === wire)?.[0];
  }

  private handle(m: FromSyphon) {
    if (m.t === "sent" || m.t === "watched") {
      const found = [...this.outs].find(([, o]) => o.line.wire === m.id);
      if (!found) return;
      const [id, o] = found;
      if (m.t === "sent") o.line.acks.acked();
      const still = !o.line.since && o.line.receivers !== m.receivers;
      o.line.receivers = m.receivers;
      if (m.t === "sent" && m.error) {
        this.deps.status(o.scope, id, m.error);
        // A video's next frame tries again by itself; a still has no next one.
        const { again } = o;
        o.again = undefined;
        if (again) setTimeout(() => !o.abort.signal.aborted && again(), RETRY_FAILED_MS);
      }
      else if (still) this.report(o, id);
    } else if (m.t === "in-frame") {
      const id = this.inputOf(m.id);
      if (!id) return;
      this.deps.push(id, { kind: "image", width: m.width, height: m.height, data: new Uint8ClampedArray(m.data) }, performance.now() / 1000);
      this.send({ t: "next", id: m.id });
      this.previewSoon();
    } else if (m.t === "in-state") {
      const id = this.inputOf(m.id);
      if (id && !m.connected) this.deps.drop(id);
      this.previewSoon();
    } else {
      setSyphonSources([...new Set(m.list.map(sourceLabel))], m.list.some((s) => s.app !== "Toolbox"));
      this.previewSoon();
    }
  }
}
