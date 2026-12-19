// Blend: one picture over another, all over or only where a mask says. A frame node, so either
// side (and the mask) can be a video, e.g. the original and its dithered copy, with the Mask of
// Remove background deciding where each shows.
import type { ImageValue, NodeDef } from "../runtime/types";
import { blendPixels, fitRect, isBlendMode } from "./blend-core";

/** The last size a still layer was fitted to, so it isn't scaled again for every frame of a video. */
const fitted = new WeakMap<ImageValue, { key: string; data: Uint8ClampedArray }>();

function fitTo(img: ImageValue, w: number, h: number, fit: string): Uint8ClampedArray {
  if (img.width === w && img.height === h) return img.data;
  const key = `${w}x${h}:${fit}`;
  const hit = fitted.get(img);
  if (hit?.key === key) return hit.data;
  const src = new OffscreenCanvas(img.width, img.height);
  src.getContext("2d")!.putImageData(new ImageData(img.data as Uint8ClampedArray<ArrayBuffer>, img.width, img.height), 0, 0);
  const g = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true })!;
  g.imageSmoothingQuality = "high";
  const r = fitRect(img.width, img.height, w, h, fit);
  g.drawImage(src, r.x, r.y, r.w, r.h);
  const { data } = g.getImageData(0, 0, w, h);
  fitted.set(img, { key, data });
  return data;
}

export const blend: NodeDef = {
  type: "image.blend",
  title: "Blend",
  category: "image",
  description:
    "Puts the Layer over the Base. Wire a black and white picture into Mask (such as the Mask of Remove background) and the Layer shows only where it's white: dither just the background, or keep ASCII inside a moving silhouette. Works on videos too; with two videos it ends with the shorter one.",
  inputs: [
    { key: "base", label: "Base", type: "image" },
    { key: "layer", label: "Layer", type: "image" },
    { key: "mask", label: "Mask", type: "image", optional: true },
  ],
  outputs: [{ key: "image", label: "Image", type: "image" }],
  params: [
    {
      key: "mode",
      label: "Mode",
      kind: "select",
      options: [
        { value: "normal", label: "Normal" },
        { value: "screen", label: "Screen" },
        { value: "add", label: "Add" },
        { value: "multiply", label: "Multiply" },
        { value: "overlay", label: "Overlay" },
        { value: "lighten", label: "Lighten" },
        { value: "darken", label: "Darken" },
        { value: "difference", label: "Difference" },
      ],
    },
    { key: "opacity", label: "Opacity %", kind: "number", min: 0, max: 100, step: 1 },
    {
      key: "fit",
      label: "Layer size",
      kind: "select",
      options: [
        { value: "cover", label: "Fill the base (crop)" },
        { value: "contain", label: "Fit inside" },
        { value: "stretch", label: "Stretch" },
      ],
    },
    { key: "invert", label: "Swap the mask's black and white", kind: "toggle" },
  ],
  defaults: () => ({ mode: "normal", opacity: 100, fit: "cover", invert: false }),
  kind: "frame",
  async run(inputs, params) {
    const base = inputs.base as ImageValue;
    const layer = inputs.layer as ImageValue;
    const mask = inputs.mask as ImageValue | undefined;
    const { width, height } = base;
    const data = blendPixels(
      base.data,
      fitTo(layer, width, height, String(params.fit ?? "cover")),
      // The mask belongs to the base, so it always covers exactly that.
      mask && fitTo(mask, width, height, "stretch"),
      { mode: isBlendMode(params.mode) ? params.mode : "normal", opacity: Math.min(1, Math.max(0, Number(params.opacity ?? 100) / 100)), invertMask: !!params.invert },
    );
    return { image: { kind: "image", width, height, data, scale: base.scale } };
  },
};
