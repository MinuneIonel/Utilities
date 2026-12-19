// The graph worker's side of Syphon: puts incoming frames into the same feeds webcams use, and
// keeps one live loop per Syphon Out node. Frames go over a port straight to the Syphon process
// (electron/syphon-host.js) and back, so the window never handles them.
import { scaleImage } from "../nodes/image";
import { gridToImage } from "../nodes/ascii";
import { setSyphonSources } from "../nodes/syphon";
import { outputKey, sendSize, sourceLabel, upstream, type FromSyphon, type ToSyphon } from "../syphon-core";
import { AckWindow } from "./pacing";
import { playFrames } from "./play-frames";
import type { Graph, ImageValue, Value } from "./types";

export interface SyphonDeps {
  /** A frame from a Syphon In node's source. */
  push(id: string, img: ImageValue, t: number): void;
  /** A Syphon In node is gone, or takes another source: forget its last frame. */
  drop(id: string): void;
  /** What a Syphon Out node is fed (`full`: stills at full size instead of preview size). */
  value(graph: Graph, scope: string, id: string, full: boolean): Promise<{ value?: Value; live: boolean; error?: string }>;
  /** Something new to preview: a frame, or other sources to choose from. */
  changed(): void;
  status(scope: string, id: string, text: string): void;
  /** The Syphon process went away. */
  lost(): void;
}

interface Out {
  key: string;
  /** Where its video is, in seconds, so a change to the graph carries on from there. */
  t: number;
  abort: AbortController;
}

const RETRY_MS = 400;
/** The live preview runs at most this often (ms). */
const PREVIEW_MS = 66;

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

const bytesOf = (img: ImageValue): ArrayBuffer => {
  const { buffer, byteOffset, byteLength } = img.data;
  return (byteOffset === 0 && byteLength === buffer.byteLength ? buffer : img.data.slice().buffer) as ArrayBuffer;
};

export class SyphonLink {
  private port?: MessagePort;
  private outs = new Map<string, Out>();
  private ins = new Map<string, string>();
  private acks = new Map<string, AckWindow>();
  private stats = new Map<string, { since: number; frames: number; size: string; receivers: boolean }>();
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
    this.acks.clear();
    this.stats.clear();
    const old = this.port;
    this.port = undefined;
    old?.close();
  }

  private send(m: ToSyphon) {
    this.port?.postMessage(m);
  }

  /** Follows the graph on screen: which Syphon nodes it has, and their settings. */
  sync(graph: Graph, scope: string) {
    if (!this.port) return;
    const ins = new Map(graph.nodes.filter((n) => n.type === "input.syphon").map((n) => [`${n.id}`, String(n.params.source ?? "")]));
    for (const [id, source] of this.ins) {
      if (ins.get(id) === source) continue;
      this.ins.delete(id);
      this.deps.drop(id);
      this.send({ t: "in-stop", id });
    }
    for (const [id, source] of ins) {
      if (this.ins.has(id)) continue;
      this.ins.set(id, source);
      this.send({ t: "in", id, source });
    }

    const wanted = graph.nodes.filter((n) => n.type === "output.syphon" && n.params.on !== false && graph.edges.some((e) => e.target === n.id));
    for (const [id, o] of this.outs) {
      if (wanted.some((n) => n.id === id)) continue;
      o.abort.abort();
      this.outs.delete(id);
      this.acks.delete(id);
      this.stats.delete(id);
      this.send({ t: "out-stop", id });
      this.deps.status(scope, id, "");
    }
    for (const n of wanted) {
      const sub = upstream(graph, n.id);
      const key = `${scope}|${outputKey(sub)}`;
      const old = this.outs.get(n.id);
      if (old?.key === key) continue;
      const name = String(n.params.name ?? "").trim() || "Toolbox";
      this.send({ t: "out", id: n.id, name });
      if (!old) this.acks.set(n.id, new AckWindow());
      const next: Out = { key, t: old?.t ?? 0, abort: new AbortController() };
      this.outs.set(n.id, next);
      void this.runOut(next, old, n.id, sub, scope, Number(n.params.max ?? 1920) || 0);
    }
  }

  /** Sends one output until it changes. The one before keeps sending until this has its first frame. */
  private async runOut(o: Out, old: Out | undefined, id: string, graph: Graph, scope: string, max: number) {
    const { signal } = o.abort;
    const acks = this.acks.get(id)!;
    const ready = () => acks.ready(signal);
    const show = async (v: Value) => {
      let img = v.kind === "grid" ? gridToImage(v) : v;
      if (img.kind !== "image") throw new Error("Only pictures can be sent");
      const { width, height } = sendSize(img.width, img.height, max);
      img = scaleImage(img, width, height, true);
      if (signal.aborted) return;
      old?.abort.abort();
      old = undefined;
      this.send({ t: "frame", id, width, height, data: bytesOf(img) });
      acks.sent();
      const s = this.stats.get(id) ?? { since: performance.now(), frames: 0, size: "", receivers: false };
      s.frames++;
      s.size = `${width}×${height}`;
      this.stats.set(id, s);
      this.report(scope, id);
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
          this.stats.get(id)!.since = 0;
          this.report(scope, id);
          // The Syphon process keeps announcing it; nothing more to do until the graph changes.
          return;
        }
      } catch (e) {
        if (signal.aborted) return;
        old?.abort.abort();
        old = undefined;
        this.deps.status(scope, id, e instanceof Error ? e.message : String(e));
      }
      await pause(RETRY_MS, signal);
    }
  }

  private report(scope: string, id: string) {
    const s = this.stats.get(id);
    if (!s) return;
    const now = performance.now();
    const still = s.since === 0;
    if (!still && now - s.since < 1000) return;
    const rate = still ? "still" : `${Math.round((s.frames * 1000) / (now - s.since))} fps`;
    this.deps.status(scope, id, `Sending ${s.size} · ${rate}${s.receivers ? "" : " · no app is showing it yet"}`);
    s.since = now;
    s.frames = 0;
  }

  private previewSoon() {
    if (this.previewTimer) return;
    this.previewTimer = setTimeout(() => {
      this.previewTimer = undefined;
      this.lastPreview = performance.now();
      this.deps.changed();
    }, Math.max(0, this.lastPreview + PREVIEW_MS - performance.now()));
  }

  private handle(m: FromSyphon) {
    if (m.t === "sent") {
      this.acks.get(m.id)?.acked();
      const s = this.stats.get(m.id);
      if (s) s.receivers = m.receivers;
    } else if (m.t === "in-frame") {
      if (!this.ins.has(m.id)) return;
      this.deps.push(m.id, { kind: "image", width: m.width, height: m.height, data: new Uint8ClampedArray(m.data) }, performance.now() / 1000);
      this.send({ t: "next", id: m.id });
      this.previewSoon();
    } else if (m.t === "in-state") {
      if (!m.connected) this.deps.drop(m.id);
      this.previewSoon();
    } else {
      setSyphonSources([...new Set(m.list.map(sourceLabel))], m.list.some((s) => s.app !== "Toolbox"));
      this.previewSoon();
    }
  }
}
