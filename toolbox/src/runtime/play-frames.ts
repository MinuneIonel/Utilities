// Plays a video's frames in time with the clock, round and round, for whoever shows them (the
// window's player, a Syphon output): late frames are skipped, and a graph that can't keep up
// plays slower rather than as a slideshow.
import { LATE_MS, nextAction, PlayClock } from "./pacing.ts";
import type { FrameItem, FrameOptions, VideoValue } from "./types";

/** Waits, but no longer than until `signal` aborts. */
export const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(t);
      // Taken off again: one signal can last for hours of frames.
      signal.removeEventListener("abort", done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });

export interface PlayFrames {
  signal: AbortSignal;
  /** Seconds in, for the first time round. */
  from: number;
  /** Frames no larger than this on their longest side, when the source can make them smaller. */
  maxSide?: number;
  /** Waits until another frame may be shown (the time it takes counts as work). */
  ready(): Promise<void>;
  /** Shows a frame; `rate` is below 1 when the graph can't keep up. */
  show(f: FrameItem, rate: number): Promise<void>;
}

/** Resolves once `signal` aborts; rejects if the frames fail or there are none. */
export async function playFrames(video: VideoValue, p: PlayFrames): Promise<void> {
  const { signal } = p;
  let from = p.from;
  let prev: PlayClock | undefined;
  for (;;) {
    const clock = new PlayClock(from, video.fps, prev);
    prev = clock;
    const opts: FrameOptions = { maxSide: p.maxSide, from, skipTo: () => clock.skipTo(performance.now()) };
    let count = 0;
    let lastPost = performance.now();
    let lastShown = lastPost;
    for await (const f of video.frames(signal, opts)) {
      if (signal.aborted) return;
      count++;
      const got = performance.now();
      if (!clock.started) clock.start(got, f.timestamp);
      const act = nextAction(clock.at(got) * 1000, f.timestamp * 1000, LATE_MS, got - lastShown);
      if (act === "skip") continue;
      if (act === "wait") await sleep(clock.until(got, f.timestamp), signal);
      const waitFrom = performance.now();
      await p.ready();
      const readyMs = performance.now() - waitFrom;
      if (signal.aborted) return;
      await p.show(f, clock.rate);
      const now = performance.now();
      clock.shown(now, got - lastPost + readyMs);
      lastPost = lastShown = now;
    }
    if (signal.aborted) return;
    if (!count && !from) throw new Error("No frames to play");
    // Round again from the start, once the last frame has had its time.
    if (video.duration > 0) await sleep(Math.min(1000, clock.until(performance.now(), video.duration)), signal);
    from = 0;
  }
}
