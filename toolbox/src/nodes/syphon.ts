// Syphon (macOS): live pictures to and from other apps on the same Mac, such as TouchDesigner and
// Resolume. The frames themselves travel through runtime/syphon.ts; these are the nodes' settings.
import type { ImageValue, NodeDef, RunContext, VideoValue } from "../runtime/types";
import { PREVIEW_MAX } from "./file";
import { scaleImage } from "./image";

/** What's being sent right now, by label, and whether any of it comes from another app; kept up to date by runtime/syphon.ts. */
let sources: string[] = [];
let others: boolean | undefined;
export const setSyphonSources = (labels: string[], fromOthers: boolean) => {
  sources = labels;
  others = fromOthers;
};

const feedOf = (ctx: RunContext) => ctx.cameras?.get(ctx.nodeId ?? "");

export const syphonIn: NodeDef = {
  type: "input.syphon",
  title: "Syphon In",
  category: "input",
  description:
    "Live pictures from another app on this Mac: TouchDesigner (Syphon Spout Out TOP), Resolume (Output, Syphon), OBS and others. Render records them until you press Stop. Syphon carries no sound.",
  inputs: [],
  outputs: [{ key: "video", label: "Video", type: "video" }],
  params: [{ key: "source", label: "From", kind: "custom" }],
  defaults: () => ({ source: "" }),
  kind: "frame",
  live: true,
  macOnly: true,
  cacheKey: (_p, ctx) => `${ctx.mode}:${feedOf(ctx)?.version ?? 0}`,
  facts: () => ({ items: sources }),
  async run(_inputs, params, ctx) {
    const feed = feedOf(ctx);
    const latest = feed?.latest;
    if (!feed || !latest) {
      const from = String(params.source ?? "");
      const why = others === undefined ? "Looking for Syphon sources…" : from && !sources.includes(from) ? `Waiting for ${from}` : from || others ? "Waiting for a frame…" : "No app is sending Syphon yet";
      throw Object.assign(new Error(why), { waiting: true });
    }
    const s = Math.min(1, PREVIEW_MAX / Math.max(latest.width, latest.height));
    const poster: ImageValue =
      ctx.mode === "preview" && s < 1 ? { ...scaleImage(latest, Math.round(latest.width * s), Math.round(latest.height * s), true), scale: s } : latest;
    const video: VideoValue = { kind: "video", of: "image", width: latest.width, height: latest.height, duration: 0, fps: 30, poster, frames: (signal, opts) => feed.record(signal, opts?.live) };
    return { video };
  },
};

export const syphonOut: NodeDef = {
  type: "output.syphon",
  title: "Syphon Out",
  category: "output",
  description:
    "Sends the picture live to other apps on this Mac: TouchDesigner (Syphon Spout In TOP), Resolume (Sources, Syphon), OBS and others. Videos play in a loop. It sends while this graph is the one on screen; nothing needs to be rendered.",
  inputs: [{ key: "image", label: "Image", type: "image" }],
  outputs: [{ key: "image", label: "Image", type: "image" }],
  params: [
    { key: "on", label: "Send", kind: "toggle" },
    { key: "name", label: "Name in the other app", kind: "text", commit: true, placeholder: "Toolbox" },
    {
      key: "max",
      label: "Largest size",
      kind: "select",
      options: [
        { value: "1280", label: "1280 px" },
        { value: "1920", label: "1920 px" },
        { value: "3840", label: "3840 px" },
        { value: "0", label: "As it is" },
      ],
    },
  ],
  defaults: () => ({ on: true, name: "", max: "1920" }),
  kind: "frame",
  macOnly: true,
  // Renaming, resizing or pausing the output changes nothing about the picture itself.
  previewParams: ["on", "name", "max"],
  run: async (inputs) => ({ image: inputs.image! }),
};
