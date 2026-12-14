// Visual PDF page picker (for split-pdf / pdf.pages) and PDF file orderer (for merge-pdfs / input.pdfs).
// Lazily loads pdf.js via pdf-render.ts and caches up to 40 low-resolution thumbnails in an LRU map.
import { useEffect, useMemo, useRef, useState } from "react";
import { isAllPagesInOrder, moveItem, parsePageList, serializePageRanges } from "../pdf-pages-math";

const MAX_CACHE = 40;
const thumbCache = new Map<string, string>();

function cacheSet(key: string, url: string) {
  if (thumbCache.has(key)) thumbCache.delete(key);
  thumbCache.set(key, url);
  while (thumbCache.size > MAX_CACHE) {
    const oldest = thumbCache.keys().next().value;
    if (!oldest) break;
    const oldUrl = thumbCache.get(oldest);
    thumbCache.delete(oldest);
    if (oldUrl) URL.revokeObjectURL(oldUrl);
  }
}

async function imageDataToUrl(data: Uint8ClampedArray, width: number, height: number): Promise<string> {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  const g = c.getContext("2d")!;
  g.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
  const blob = await new Promise<Blob | null>((res) => c.toBlob(res, "image/png"));
  return blob ? URL.createObjectURL(blob) : c.toDataURL("image/png");
}

interface SplitPickerProps {
  file: File;
  pagesSpec: string;
  rotate: string;
  onChangePages: (spec: string) => void;
  onChangeRotate: (deg: string) => void;
}

/** Visual thumbnail grid for picking, reordering, and rotating pages of a single PDF. */
export function PdfPagesPicker({ file, pagesSpec, rotate, onChangePages, onChangeRotate }: SplitPickerProps) {
  const [pageCount, setPageCount] = useState(0);
  const [thumbs, setThumbs] = useState<Record<number, string>>({});
  const [loading, setLoading] = useState(false);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const lastClicked = useRef<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setThumbs({});
    const fileKey = `${file.name}:${file.size}:${file.lastModified}`;
    void (async () => {
      try {
        const { openForRender, renderPage } = await import("../nodes/pdf-render");
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (cancelled) return;
        const doc = await openForRender(bytes);
        try {
          if (cancelled) return;
          const total = doc.numPages;
          setPageCount(total);
          const cap = Math.min(total, MAX_CACHE);
          for (let i = 0; i < cap; i++) {
            if (cancelled) return;
            const k = `${fileKey}:${i}`;
            const hit = thumbCache.get(k);
            if (hit) {
              setThumbs((prev) => ({ ...prev, [i + 1]: hit }));
              continue;
            }
            const img = await renderPage(doc, i, (w) => Math.min(1, 140 / w));
            if (cancelled) return;
            const url = await imageDataToUrl(img.data, img.width, img.height);
            cacheSet(k, url);
            setThumbs((prev) => ({ ...prev, [i + 1]: url }));
          }
        } finally {
          doc.close();
        }
      } catch {
        /* password-protected or unreadable PDF; the node error handles messaging */
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [file]);

  const selected = useMemo(() => parsePageList(pagesSpec, pageCount), [pagesSpec, pageCount]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  // Keep pages ordered as selected first (in their chosen order), followed by unselected pages.
  const ordered = useMemo(() => {
    if (!pageCount) return [];
    const rest: number[] = [];
    for (let p = 1; p <= pageCount; p++) if (!selectedSet.has(p)) rest.push(p);
    return [...selected, ...rest];
  }, [pageCount, selected, selectedSet]);

  if (!pageCount && !loading) return null;

  const commit = (nextSelected: number[]) => {
    if (isAllPagesInOrder(nextSelected, pageCount)) onChangePages("");
    else onChangePages(serializePageRanges(nextSelected));
  };

  const togglePage = (page: number, shift: boolean) => {
    if (shift && lastClicked.current !== null && pageCount > 0) {
      const a = Math.min(lastClicked.current, page);
      const b = Math.max(lastClicked.current, page);
      const set = new Set(selected);
      for (let p = a; p <= b; p++) set.add(p);
      commit(Array.from({ length: pageCount }, (_, i) => i + 1).filter((p) => set.has(p)));
      lastClicked.current = page;
      return;
    }
    lastClicked.current = page;
    if (selectedSet.has(page)) {
      const next = selected.filter((p) => p !== page);
      if (next.length > 0) commit(next);
    } else {
      commit([...selected, page]);
    }
  };

  const reorderSelected = (fromPage: number, toPage: number) => {
    const fi = selected.indexOf(fromPage);
    const ti = selected.indexOf(toPage);
    if (fi < 0 || ti < 0 || fi === ti) return;
    commit(moveItem(selected, fi, ti));
  };

  const cycleRotate = () => {
    const order = ["0", "90", "180", "270"];
    const next = order[(order.indexOf(String(rotate)) + 1) % order.length];
    onChangeRotate(next);
  };

  const rotDeg = Number(rotate) || 0;

  return (
    <div className="pdf-picker">
      <div className="pdf-picker-head">
        <span className="muted">
          {pageCount ? `${selected.length} of ${pageCount} page${pageCount === 1 ? "" : "s"} kept · Click to toggle, drag kept pages to reorder` : "Loading pages…"}
        </span>
        <div className="pdf-picker-actions">
          <button type="button" className="icon" onClick={() => onChangePages("")} disabled={!pageCount}>
            Select all
          </button>
          <button
            type="button"
            className="icon"
            onClick={() => commit([...selected].reverse())}
            disabled={selected.length < 2}
          >
            Reverse
          </button>
          <button type="button" className="icon" onClick={cycleRotate}>
            Rotate {rotDeg ? `${rotDeg}°` : "+90°"}
          </button>
        </div>
      </div>

      <div className="pdf-grid">
        {ordered.map((page, idx) => {
          const kept = selectedSet.has(page);
          return (
            <div
              key={`${page}-${idx}`}
              className={`pdf-thumb${kept ? " kept" : " dropped"}`}
              draggable={kept}
              onDragStart={() => setDragIdx(page)}
              onDragOver={(e) => kept && e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (dragIdx !== null && kept) reorderSelected(dragIdx, page);
                setDragIdx(null);
              }}
              onClick={(e) => togglePage(page, e.shiftKey)}
              title={kept ? `Page ${page} (kept — click to exclude, drag to reorder)` : `Page ${page} (excluded — click to include)`}
            >
              <div className="pdf-thumb-frame">
                {thumbs[page] ? (
                  <img src={thumbs[page]} alt={`Page ${page}`} style={rotDeg ? { transform: `rotate(${rotDeg}deg)` } : undefined} />
                ) : (
                  <span className="muted">{page}</span>
                )}
              </div>
              <span className="pdf-thumb-num">
                {kept ? `✓ ${page}` : page}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface MergePickerProps {
  files: File[];
  onReorder: (from: number, to: number) => void;
  onRemove: (index: number) => void;
}

/** Visual drag-to-reorder strip of PDF files for Merge PDFs. */
export function PdfMergePicker({ files, onReorder, onRemove }: MergePickerProps) {
  const [thumbs, setThumbs] = useState<Record<string, { url?: string; pages?: number }>>({});
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { openForRender, renderPage } = await import("../nodes/pdf-render");
        for (const f of files.slice(0, MAX_CACHE)) {
          if (cancelled) return;
          const k = `merge:${f.name}:${f.size}:${f.lastModified}`;
          const hit = thumbCache.get(k);
          if (hit) {
            setThumbs((prev) => (prev[k] ? prev : { ...prev, [k]: { url: hit } }));
            continue;
          }
          const doc = await openForRender(new Uint8Array(await f.arrayBuffer()));
          try {
            if (cancelled) return;
            const pages = doc.numPages;
            const img = await renderPage(doc, 0, (w) => Math.min(1, 140 / w));
            if (cancelled) return;
            const url = await imageDataToUrl(img.data, img.width, img.height);
            cacheSet(k, url);
            setThumbs((prev) => ({ ...prev, [k]: { url, pages } }));
          } finally {
            doc.close();
          }
        }
      } catch {
        /* ignore unreadable PDFs */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [files]);

  if (!files.length) return null;

  return (
    <div className="pdf-picker">
      <div className="pdf-picker-head">
        <span className="muted">Drag PDFs to change merge order</span>
      </div>
      <div className="pdf-grid">
        {files.map((f, i) => {
          const k = `merge:${f.name}:${f.size}:${f.lastModified}`;
          const info = thumbs[k];
          return (
            <div
              key={`${k}-${i}`}
              className="pdf-thumb kept"
              draggable
              onDragStart={() => setDragIdx(i)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (dragIdx !== null && dragIdx !== i) onReorder(dragIdx, i);
                setDragIdx(null);
              }}
            >
              <button
                type="button"
                className="icon pdf-remove"
                title={`Remove ${f.name}`}
                aria-label={`Remove ${f.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove(i);
                }}
              >
                ×
              </button>
              <div className="pdf-thumb-frame">
                {info?.url ? <img src={info.url} alt={f.name} /> : <span className="muted">PDF</span>}
              </div>
              <span className="pdf-thumb-num" title={f.name}>
                {i + 1}. {f.name}
              </span>
              {info?.pages && <span className="pdf-thumb-sub muted">{info.pages}p</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
