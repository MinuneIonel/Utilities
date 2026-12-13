import { defaultParams, stepDef, type ParamValue, type StepContext } from "./steps.ts";

export interface Step {
  id: string;
  type: string;
  enabled: boolean;
  params: Record<string, ParamValue>;
}

export interface Recipe {
  version: 1;
  name: string;
  /** Size of one output pixel in source pixels. */
  pixelSize: number;
  steps: Step[];
}

let nextId = 1;
export function newStep(type: string, params?: Record<string, ParamValue>): Step {
  return {
    id: `s${Date.now().toString(36)}${(nextId++).toString(36)}`,
    type,
    enabled: true,
    params: { ...defaultParams(type), ...params },
  };
}

export function defaultRecipe(): Recipe {
  return {
    version: 1,
    name: "Untitled",
    pixelSize: 2,
    steps: [newStep("adjust"), newStep("dither")],
  };
}

export interface RenderResult {
  rgba: Uint8ClampedArray;
  indices?: Uint8Array;
  palette?: string[];
  ms: number;
}

// Hosts like Photoshop's UXP may not provide `performance`.
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** Runs every enabled step over an RGBA image already scaled to working size. */
export function render(src: Uint8ClampedArray, w: number, h: number, recipe: Recipe, frame = 0): RenderResult {
  const t0 = now();
  const n = w * h;
  const rgb = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    rgb[i * 3] = src[i * 4];
    rgb[i * 3 + 1] = src[i * 4 + 1];
    rgb[i * 3 + 2] = src[i * 4 + 2];
  }
  const out = renderFrom(rgb, src, w, h, recipe.steps, frame);
  return { ...out, ms: now() - t0 };
}

/**
 * Runs `steps` over float RGB that earlier steps already worked on (the GPU
 * renderer hands over here when it reaches a step it can't run), then packs
 * the result with the source's alpha.
 */
export function renderFrom(rgb: Float32Array, src: Uint8ClampedArray, w: number, h: number, steps: Step[], frame = 0, hadDither = false): RenderResult {
  const t0 = now();
  const n = w * h;
  const ctx: StepContext = { w, h, frame, source: src };
  let dithered = hadDither;
  for (const step of steps) {
    if (!step.enabled) continue;
    const def = stepDef(step.type);
    if (!def) continue;
    def.run(rgb, ctx, { ...defaultParams(step.type), ...step.params });
    if (step.type === "dither") dithered = true;
    // A later non-dither step changes the colors, so indices no longer describe the image.
    else ctx.indices = undefined;
  }
  const rgba = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    rgba[i * 4] = rgb[i * 3];
    rgba[i * 4 + 1] = rgb[i * 3 + 1];
    rgba[i * 4 + 2] = rgb[i * 3 + 2];
    rgba[i * 4 + 3] = dithered ? (src[i * 4 + 3] >= 128 ? 255 : 0) : src[i * 4 + 3];
  }
  return { rgba, indices: ctx.indices, palette: ctx.indices ? ctx.palette : undefined, ms: now() - t0 };
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

function sanitizeStepParams(type: string, raw: unknown): Record<string, ParamValue> {
  const def = stepDef(type);
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: Record<string, ParamValue> = {};
  for (const p of def?.params ?? []) {
    const v = src[p.key];
    if (p.kind === "range") {
      const n = Number(v);
      out[p.key] = v !== undefined && Number.isFinite(n) ? Math.max(p.min, Math.min(p.max, n)) : p.default;
    } else if (p.kind === "toggle") {
      out[p.key] = typeof v === "boolean" ? v : p.default;
    } else if (p.kind === "select") {
      out[p.key] = typeof v === "string" && p.options.some((o) => o.value === v) ? v : p.default;
    } else if (p.kind === "colors") {
      const list = Array.isArray(v)
        ? v.filter((c): c is string => typeof c === "string" && HEX_COLOR.test(c.trim())).map((c) => c.trim().toLowerCase()).slice(0, 256)
        : [];
      out[p.key] = list.length >= 2 ? list : [...p.default];
    }
  }
  return out;
}

/** Validates and normalises an imported recipe, dropping unknown steps. */
export function parseRecipe(json: unknown): Recipe {
  const r = json as Partial<Recipe>;
  if (!r || typeof r !== "object" || !Array.isArray(r.steps)) throw new Error("Not a dither recipe");
  return {
    version: 1,
    name: typeof r.name === "string" ? r.name.slice(0, 120) : "Imported",
    pixelSize: Math.max(1, Math.min(32, Number(r.pixelSize) || 1)),
    steps: r.steps
      .filter((s) => s && typeof s.type === "string" && stepDef(s.type))
      .map((s) => ({ ...newStep(s.type, sanitizeStepParams(s.type, s.params)), enabled: s.enabled !== false })),
  };
}

/**
 * What a recipe means, as a string to compare. parseRecipe gives every step a fresh id, so ids are
 * left out: comparing them makes two copies of the same recipe look different.
 */
export function recipeKey(r: Recipe): string {
  return JSON.stringify({ ...r, steps: r.steps.map(({ type, enabled, params }) => ({ type, enabled, params })) });
}

export function encodeRecipe(r: Recipe): string {
  const slim = { ...r, steps: r.steps.map(({ type, enabled, params }) => ({ type, enabled, params })) };
  const bytes = new TextEncoder().encode(JSON.stringify(slim));
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeRecipe(s: string): Recipe {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return parseRecipe(JSON.parse(new TextDecoder().decode(bytes)));
}
