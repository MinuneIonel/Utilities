// The pixel maths of the Blend node. Dependency-free so plain Node tests can import it.

export type BlendMode = "normal" | "screen" | "add" | "multiply" | "overlay" | "lighten" | "darken" | "difference";

/** How one channel of the layer (`t`) meets the picture under it (`b`), both 0–255. */
const MIX: Record<BlendMode, (b: number, t: number) => number> = {
  normal: (_b, t) => t,
  screen: (b, t) => 255 - ((255 - b) * (255 - t)) / 255,
  add: (b, t) => Math.min(255, b + t),
  multiply: (b, t) => (b * t) / 255,
  overlay: (b, t) => (b < 128 ? (2 * b * t) / 255 : 255 - (2 * (255 - b) * (255 - t)) / 255),
  lighten: (b, t) => Math.max(b, t),
  darken: (b, t) => Math.min(b, t),
  difference: (b, t) => Math.abs(b - t),
};

export const isBlendMode = (m: unknown): m is BlendMode => typeof m === "string" && Object.hasOwn(MIX, m);

export interface BlendOptions {
  mode: BlendMode;
  /** 0–1. */
  opacity: number;
  /** The layer shows where the mask is dark instead of where it's light. */
  invertMask: boolean;
}

/**
 * Puts `top` over `base` (RGBA, straight alpha, the same size). `mask`, when there is one, says
 * where it shows: white fully, black not at all, transparent counts as black.
 */
export function blendPixels(base: Uint8ClampedArray, top: Uint8ClampedArray, mask: Uint8ClampedArray | undefined, opts: BlendOptions): Uint8ClampedArray {
  const out = new Uint8ClampedArray(base.length);
  const mix = MIX[opts.mode];
  const normal = opts.mode === "normal";
  for (let i = 0; i < base.length; i += 4) {
    let a = (top[i + 3] / 255) * opts.opacity;
    if (mask) {
      const m = ((mask[i] * 0.2126 + mask[i + 1] * 0.7152 + mask[i + 2] * 0.0722) / 255) * (mask[i + 3] / 255);
      a *= opts.invertMask ? 1 - m : m;
    }
    const ab = base[i + 3] / 255;
    const ao = a + ab * (1 - a);
    if (a <= 0 || ao <= 0) {
      out[i] = base[i];
      out[i + 1] = base[i + 1];
      out[i + 2] = base[i + 2];
      out[i + 3] = base[i + 3];
      continue;
    }
    for (let c = i; c < i + 3; c++) {
      const b = base[c];
      const t = top[c];
      // Where nothing is under the layer there is nothing to mix with: its own colour shows.
      const mixed = normal ? t : (1 - ab) * t + ab * mix(b, t);
      out[c] = (a * mixed + (1 - a) * ab * b) / ao;
    }
    out[i + 3] = ao * 255;
  }
  return out;
}

/** Where a w × h picture goes in a W × H one: filling it (cropped), inside it, or stretched to it. */
export function fitRect(w: number, h: number, W: number, H: number, fit: string): { x: number; y: number; w: number; h: number } {
  if (fit === "stretch") return { x: 0, y: 0, w: W, h: H };
  const s = fit === "contain" ? Math.min(W / w, H / h) : Math.max(W / w, H / h);
  return { x: (W - w * s) / 2, y: (H - h * s) / 2, w: w * s, h: h * s };
}
