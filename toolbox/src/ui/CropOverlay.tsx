// Interactive CropBox with aspect-ratio preset pills over a preview ImageBitmap.
import { useEffect, useRef, useState } from "react";
import {
  CROP_PRESETS,
  FULL_CROP,
  clampCropPercent,
  dragCropPercent,
  fitAspectPercent,
  isFullCrop,
  type CropHandle,
  type CropPercent,
} from "../crop-math";
import { Bitmap } from "./ToolNode";

interface CropOverlayProps {
  bitmap: ImageBitmap;
  value: CropPercent;
  onChange: (next: CropPercent) => void;
}

const HANDLES: CropHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

export function CropOverlay({ bitmap, value, onChange }: CropOverlayProps) {
  const [presetId, setPresetId] = useState<string>("free");
  const stageRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ handle: CropHandle; x0: number; y0: number; start: CropPercent; w: number; h: number } | null>(null);
  const crop = clampCropPercent(value);
  const aspect = CROP_PRESETS.find((p) => p.id === presetId)?.ratio ?? null;

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d || !(d.w > 0) || !(d.h > 0)) return;
      const next = dragCropPercent(bitmap.width, bitmap.height, d.start, d.handle, (e.clientX - d.x0) / d.w, (e.clientY - d.y0) / d.h, aspect);
      onChange(next);
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [aspect, bitmap.height, bitmap.width, onChange]);

  const startDrag = (e: React.PointerEvent, handle: CropHandle) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return;
    dragRef.current = { handle, x0: e.clientX, y0: e.clientY, start: crop, w: rect.width, h: rect.height };
  };

  const applyPreset = (id: string, ratio: number | null) => {
    setPresetId(id);
    if (ratio) onChange(fitAspectPercent(bitmap.width, bitmap.height, crop, ratio));
  };

  const full = isFullCrop(crop);

  return (
    <div className="crop-widget">
      <div className="crop-presets" role="group" aria-label="Aspect ratio">
        {CROP_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className={presetId === p.id ? "on" : undefined}
            onClick={() => applyPreset(p.id, p.ratio)}
          >
            {p.label}
          </button>
        ))}
        <button
          type="button"
          className="crop-reset"
          disabled={full && presetId === "free"}
          onClick={() => {
            setPresetId("free");
            onChange(FULL_CROP);
          }}
        >
          Reset crop
        </button>
      </div>

      <div ref={stageRef} className="crop-stage">
        <Bitmap bitmap={bitmap} className="crop-img" />
        <div
          className={`crop-box${full ? " full" : ""}`}
          style={{
            left: `${crop.cropX}%`,
            top: `${crop.cropY}%`,
            width: `${crop.cropW}%`,
            height: `${crop.cropH}%`,
          }}
          onPointerDown={(e) => startDrag(e, "move")}
        >
          <span className="crop-grid" aria-hidden />
          {HANDLES.map((h) => (
            <span
              key={h}
              className={`crop-h crop-h-${h}`}
              data-h={h}
              onPointerDown={(e) => startDrag(e, h)}
            />
          ))}
        </div>
      </div>

      <div className="crop-meta muted">
        {full
          ? "Full image (drag handles or pick an aspect ratio to crop)"
          : `Crop: ${crop.cropW}% × ${crop.cropH}% from (${crop.cropX}%, ${crop.cropY}%)`}
      </div>
    </div>
  );
}
