// Interactive Before / After vertical wipe comparison for two ImageBitmaps.
import { useCallback, useEffect, useRef, useState } from "react";
import { Bitmap } from "./ToolNode";

export function CompareSlider({ before, after }: { before: ImageBitmap; after: ImageBitmap }) {
  const [split, setSplit] = useState(50);
  const boxRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const updateAt = useCallback((clientX: number) => {
    const rect = boxRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const pct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
    setSplit(pct);
  }, []);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (dragging.current) updateAt(e.clientX);
    };
    const onUp = () => {
      dragging.current = false;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [updateAt]);

  return (
    <div
      ref={boxRef}
      className="compare-slider"
      onPointerDown={(e) => {
        dragging.current = true;
        updateAt(e.clientX);
      }}
    >
      <Bitmap bitmap={after} className="compare-img compare-after" />
      <div className="compare-before-wrap" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}>
        <Bitmap bitmap={before} className="compare-img compare-before" />
      </div>
      <div
        className="compare-handle"
        style={{ left: `${split}%` }}
        role="slider"
        tabIndex={0}
        aria-label="Before and after split"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(split)}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") setSplit((v) => Math.max(0, v - 5));
          else if (e.key === "ArrowRight") setSplit((v) => Math.min(100, v + 5));
        }}
      >
        <span className="compare-knob" aria-hidden>
          ⇔
        </span>
      </div>
      <span className="compare-tag compare-tag-before">Before</span>
      <span className="compare-tag compare-tag-after">After</span>
    </div>
  );
}
