// Pure percentage-space crop math for media.transform's cropX/cropY/cropW/cropH (0..100).
// Adapts media/src/ui/crop.ts's aspect-ratio and handle math to percentage coordinates so it
// works identically on downscaled previews and full-resolution renders, and is unit-testable in Node.

export interface CropPercent {
  cropX: number;
  cropY: number;
  cropW: number;
  cropH: number;
}

export type CropHandle = "move" | "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export interface AspectPreset {
  id: string;
  label: string;
  /** Width / height in pixels, or null for freeform crop. */
  ratio: number | null;
}

export const CROP_PRESETS: AspectPreset[] = [
  { id: "free", label: "Free", ratio: null },
  { id: "16:9", label: "16:9", ratio: 16 / 9 },
  { id: "9:16", label: "9:16", ratio: 9 / 16 },
  { id: "4:5", label: "4:5", ratio: 4 / 5 },
  { id: "1:1", label: "1:1", ratio: 1 },
  { id: "4:3", label: "4:3", ratio: 4 / 3 },
  { id: "3:2", label: "3:2", ratio: 3 / 2 },
];

export const FULL_CROP: CropPercent = { cropX: 0, cropY: 0, cropW: 100, cropH: 100 };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function clampCropPercent(c: CropPercent): CropPercent {
  const cropW = clamp(Math.round(c.cropW), 1, 100);
  const cropH = clamp(Math.round(c.cropH), 1, 100);
  const cropX = clamp(Math.round(c.cropX), 0, 100 - cropW);
  const cropY = clamp(Math.round(c.cropY), 0, 100 - cropH);
  return { cropX, cropY, cropW, cropH };
}

export function isFullCrop(c: CropPercent): boolean {
  return c.cropX === 0 && c.cropY === 0 && c.cropW === 100 && c.cropH === 100;
}

/**
 * Re-fits the current percentage crop box to a target pixel aspect ratio (`width / height`),
 * keeping its center inside the image. Uses source dimensions so 1:1 is square in pixels.
 */
export function fitAspectPercent(srcW: number, srcH: number, current: CropPercent, aspect: number | null): CropPercent {
  if (!aspect || !(srcW > 0) || !(srcH > 0)) return clampCropPercent(current);
  const cur = clampCropPercent(current);
  const rx = (cur.cropX / 100) * srcW;
  const ry = (cur.cropY / 100) * srcH;
  const rw = (cur.cropW / 100) * srcW;
  const rh = (cur.cropH / 100) * srcH;
  const cx = rx + rw / 2;
  const cy = ry + rh / 2;

  let w = rw;
  let h = w / aspect;
  if (h > srcH) {
    h = srcH;
    w = h * aspect;
  }
  if (w > srcW) {
    w = srcW;
    h = w / aspect;
  }
  if (cur.cropW === 100 || cur.cropH === 100) {
    w = Math.min(srcW, srcH * aspect);
    h = w / aspect;
  }
  return clampCropPercent({
    cropX: ((cx - w / 2) / srcW) * 100,
    cropY: ((cy - h / 2) / srcH) * 100,
    cropW: (w / srcW) * 100,
    cropH: (h / srcH) * 100,
  });
}

/**
 * Computes the next percentage crop after dragging `handle` by `(dxFrac, dyFrac)` expressed as
 * fractions of the displayed image's width and height.
 */
export function dragCropPercent(
  srcW: number,
  srcH: number,
  start: CropPercent,
  handle: CropHandle,
  dxFrac: number,
  dyFrac: number,
  aspect: number | null,
): CropPercent {
  const sW = srcW > 0 ? srcW : 100;
  const sH = srcH > 0 ? srcH : 100;
  const r0 = {
    x: (start.cropX / 100) * sW,
    y: (start.cropY / 100) * sH,
    w: (start.cropW / 100) * sW,
    h: (start.cropH / 100) * sH,
  };
  const dx = dxFrac * sW;
  const dy = dyFrac * sH;

  if (handle === "move") {
    return clampCropPercent({
      cropX: ((r0.x + dx) / sW) * 100,
      cropY: ((r0.y + dy) / sH) * 100,
      cropW: start.cropW,
      cropH: start.cropH,
    });
  }

  const minW = Math.max(1, sW * 0.01);
  const minH = Math.max(1, sH * 0.01);
  let left = r0.x;
  let top = r0.y;
  let right = r0.x + r0.w;
  let bottom = r0.y + r0.h;

  if (handle.includes("w")) left = clamp(left + dx, 0, right - minW);
  if (handle.includes("e")) right = clamp(right + dx, left + minW, sW);
  if (handle.includes("n")) top = clamp(top + dy, 0, bottom - minH);
  if (handle.includes("s")) bottom = clamp(bottom + dy, top + minH, sH);

  if (aspect) {
    let w = right - left;
    let h = bottom - top;
    if (handle === "n" || handle === "s") w = h * aspect;
    else if (handle === "e" || handle === "w") h = w / aspect;
    else if (Math.abs(dx) > Math.abs(dy) * aspect) h = w / aspect;
    else w = h * aspect;

    const maxW = handle.includes("w")
      ? right
      : handle.includes("e")
        ? sW - left
        : Math.min(r0.x + r0.w / 2, sW - r0.x - r0.w / 2) * 2;
    const maxH = handle.includes("n")
      ? bottom
      : handle.includes("s")
        ? sH - top
        : Math.min(r0.y + r0.h / 2, sH - r0.y - r0.h / 2) * 2;

    if (w > maxW) {
      w = maxW;
      h = w / aspect;
    }
    if (h > maxH) {
      h = maxH;
      w = h * aspect;
    }

    if (handle.includes("w")) left = right - w;
    else if (handle.includes("e")) right = left + w;
    else {
      const cx = r0.x + r0.w / 2;
      left = cx - w / 2;
      right = cx + w / 2;
    }
    if (handle.includes("n")) top = bottom - h;
    else if (handle.includes("s")) bottom = top + h;
    else {
      const cy = r0.y + r0.h / 2;
      top = cy - h / 2;
      bottom = cy + h / 2;
    }
  }

  return clampCropPercent({
    cropX: (left / sW) * 100,
    cropY: (top / sH) * 100,
    cropW: ((right - left) / sW) * 100,
    cropH: ((bottom - top) / sH) * 100,
  });
}
