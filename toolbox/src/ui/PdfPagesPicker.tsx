// Visual PDF page picker (for split-pdf / pdf.pages) and PDF file orderer (for merge-pdfs / input.pdfs).
// Lazily loads pdf.js via pdf-render.ts and caches up to 40 low-resolution thumbnails in an LRU map.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { appendPageRange, trimThumbnails, isAllPagesInOrder, moveItem, parsePageList, serializePageRanges } from "../pdf-pages-math";

const MAX_CACHE = 40;
interface Thumbnail {
  url?: string;
  pages?: number;
}
const release = (thumb: Thumbnail) => { if (thumb.url) URL.revokeObjectURL(thumb.url); };

/** Observe positions again after a reorder. Keep one render in flight, even during fast scrolling. */
function useThumbnails<K>(items: K[], render: (key: K) => Promise<Thumbnail>) {
  const grid = useRef<HTMLDivElement>(null);
  const visible = useRef(new Set<K>());
  const [thumbs, setThumbs] = useState(new Map<K, Thumbnail>());
  const draw = useRef(() => {});

  useEffect(() => {
    const cache = new Map<K, Thumbnail>();
    let cancelled = false;
    let busy = false;
    setThumbs(new Map());
    draw.current = async () => {
      if (busy || cancelled) return;
      busy = true;
      while (!cancelled) {
        trimThumbnails(cache, visible.current, MAX_CACHE, release);
        const key = [...visible.current].find((k) => !cache.has(k));
        if (key === undefined) break;
        // An unreadable page shouldn't prevent the other pages from appearing.
        const thumb = await render(key).catch(() => ({}));
        if (cancelled) return release(thumb);
        cache.set(key, thumb);
        trimThumbnails(cache, visible.current, MAX_CACHE, release);
        setThumbs(new Map(cache));
      }
      busy = false;
    };
    return () => {
      cancelled = true;
      cache.forEach(release);
    };
  }, [render]);

  useEffect(() => {
    const root = grid.current;
    visible.current = new Set();
    if (!root || !items.length) return;
    const shown = new Map<Element, K>();
    const observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) shown.set(e.target, items[Number((e.target as HTMLElement).dataset.index)]);
        else shown.delete(e.target);
      }
      visible.current = new Set(shown.values());
      draw.current();
    }, { root });
    for (const el of root.children) observer.observe(el);
    return () => observer.disconnect();
  }, [items, render]);
  return { grid, thumbs };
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
  const [doc, setDoc] = useState<Awaited<ReturnType<typeof import("../nodes/pdf-render").openForRender>>>();
  const [loading, setLoading] = useState(false);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const lastClicked = useRef<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setPageCount(0);
    setDoc(undefined);
    lastClicked.current = null;
    let opened: typeof doc;
    void (async () => {
      try {
        const { openForRender } = await import("../nodes/pdf-render");
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (cancelled) return;
        opened = await openForRender(bytes);
        if (cancelled) return opened.close();
        setDoc(opened);
        setPageCount(opened.numPages);
      } catch {
        /* The node reports unreadable PDFs. */
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      opened?.close();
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

  const render = useCallback(async (page: number) => {
    if (!doc) return {};
    const { renderPage } = await import("../nodes/pdf-render");
    const img = await renderPage(doc, page - 1, (w) => Math.min(1, 140 / w));
    return { url: await imageDataToUrl(img.data, img.width, img.height) };
  }, [doc]);
  const { grid, thumbs } = useThumbnails(ordered, render);

  if (!pageCount && !loading) return null;

  const commit = (nextSelected: number[]) => {
    if (isAllPagesInOrder(nextSelected, pageCount)) onChangePages("");
    else onChangePages(serializePageRanges(nextSelected));
  };

  const togglePage = (page: number, shift: boolean) => {
    if (shift && lastClicked.current !== null && pageCount > 0) {
      commit(appendPageRange(selected, lastClicked.current, page));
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

      <div ref={grid} className="pdf-grid">
        {ordered.map((page, idx) => {
          const kept = selectedSet.has(page);
          return (
            <div
              key={`${page}-${idx}`}
              data-index={idx}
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
              title={kept ? `Page ${page} (kept, click to exclude, drag to reorder)` : `Page ${page} (excluded, click to include)`}
            >
              <div className="pdf-thumb-frame">
                {thumbs.get(page)?.url ? (
                  <img src={thumbs.get(page)?.url} alt={`Page ${page}`} style={rotDeg ? { transform: `rotate(${rotDeg}deg)` } : undefined} />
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
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const render = useCallback(async (file: File) => {
    const { openForRender, renderPage } = await import("../nodes/pdf-render");
    const doc = await openForRender(new Uint8Array(await file.arrayBuffer()));
    try {
      const img = await renderPage(doc, 0, (w) => Math.min(1, 140 / w));
      return { pages: doc.numPages, url: await imageDataToUrl(img.data, img.width, img.height) };
    } finally {
      doc.close();
    }
  }, []);
  const { grid, thumbs } = useThumbnails(files, render);

  if (!files.length) return null;

  return (
    <div className="pdf-picker">
      <div className="pdf-picker-head">
        <span className="muted">Drag PDFs to change merge order</span>
      </div>
      <div ref={grid} className="pdf-grid">
        {files.map((f, i) => {
          const k = `merge:${f.name}:${f.size}:${f.lastModified}`;
          const info = thumbs.get(f);
          return (
            <div
              key={`${k}-${i}`}
              data-index={i}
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
