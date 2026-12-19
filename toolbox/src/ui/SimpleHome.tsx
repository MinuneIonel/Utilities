// Simple home: drop-first banner, category pills, pinned & recent row, and every tool as a tile.
import { useEffect, useMemo, useRef, useState } from "react";
import { classifyDrop, matchingWorkflows, payloadLabel, type DroppedPayload } from "../drop-match";
import type { Workflow } from "../graphs";
import type { SimplePrefs, Topic } from "../simple-form";

/** Line icons, one per topic (24 × 24, drawn with the text colour). */
const ICONS: Record<Topic, string> = {
  video: "M3 6h13v12H3z M16 10l5-3v10l-5-3",
  sound: "M9 18V5l11-2v13 M9 18a3 3 0 1 1-6 0a3 3 0 0 1 6 0z M20 16a3 3 0 1 1-6 0a3 3 0 0 1 6 0z",
  image: "M3 4h18v16H3z M3 16l5-5 4 4 3-3 6 6 M15.5 8.5h.01",
  pdf: "M6 2h9l5 5v15H6z M14 2v6h6 M9 13h6 M9 17h6",
  text: "M4 6h16 M4 10h16 M4 14h10 M4 18h7",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1 M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  camera: "M3 7h4l2-3h6l2 3h4v13H3z M12 17a4 4 0 1 0 0-8a4 4 0 0 0 0 8z",
};

export function TopicIcon({ topic }: { topic: Topic }) {
  return (
    <svg className="topic-icon" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={ICONS[topic]} />
    </svg>
  );
}

type Category = "all" | "image" | "video" | "sound" | "pdf" | "link-text";

const CATEGORIES: { id: Category; label: string }[] = [
  { id: "all", label: "All" },
  { id: "image", label: "Image" },
  { id: "video", label: "Video" },
  { id: "sound", label: "Audio" },
  { id: "pdf", label: "PDF" },
  { id: "link-text", label: "Link & Text" },
];

function inCategory(topic: Topic, category: Category): boolean {
  if (category === "all") return true;
  if (category === "video") return topic === "video" || topic === "camera";
  if (category === "link-text") return topic === "link" || topic === "text";
  return topic === category;
}

export interface SimpleHomeProps {
  active: boolean;
  workflows: Workflow[];
  prefs: SimplePrefs;
  stagedPayload: DroppedPayload | null;
  onStagePayload: (p: DroppedPayload | null) => void;
  onPick: (id: string, payload?: DroppedPayload) => void;
  onTogglePin: (id: string) => void;
  onToggleHide: (id: string) => void;
  customIds?: ReadonlySet<string>;
  onShareCustom?: (id: string) => void;
  onAddCustom?: (file: File) => void;
  onEditCustom?: (id: string) => void;
  onRenameCustom?: (id: string, nextTitle: string) => void;
  onDeleteCustom?: (id: string) => void;
}

export function SimpleHome({
  active,
  workflows,
  prefs,
  stagedPayload,
  onStagePayload,
  onPick,
  onTogglePin,
  onToggleHide,
  customIds,
  onShareCustom,
  onAddCustom,
  onEditCustom,
  onRenameCustom,
  onDeleteCustom,
}: SimpleHomeProps) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<Category>("all");
  const [dragging, setDragging] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [customMenuId, setCustomMenuId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const toolRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);

  // Window-level drop & paste while Simple Home is active.
  useEffect(() => {
    if (!active) return;
    const onDragEnter = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      dragDepth.current++;
      setDragging(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
    };
    const onDragLeave = () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!e.dataTransfer) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      const files = [...e.dataTransfer.files];
      if (files.some((f) => /\.toolbox-tool$/i.test(f.name))) return;
      const text = files.length ? undefined : e.dataTransfer.getData("text/plain");
      const classified = classifyDrop(files, text);
      if (classified) onStagePayload(classified);
    };
    const onPaste = (e: ClipboardEvent) => {
      const dt = e.clipboardData;
      if (!dt) return;
      const items = [...dt.items];
      const imageFiles = items
        .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
        .map((it) => it.getAsFile())
        .filter((f): f is File => !!f);
      if (imageFiles.length > 0) {
        e.preventDefault();
        const classified = classifyDrop(imageFiles);
        if (classified) onStagePayload(classified);
        return;
      }
      const files = [...dt.files];
      if (files.length > 0) {
        e.preventDefault();
        const classified = classifyDrop(files);
        if (classified) onStagePayload(classified);
        return;
      }
      const text = dt.getData("text/plain");
      const trimmed = text.trim();
      if (!trimmed) return;
      const target = e.target as HTMLElement | null;
      const inInput = target?.tagName === "INPUT" || target?.tagName === "TEXTAREA";
      // If focused in an empty search box and pasting a URL, stage it as a link immediately.
      if (inInput) {
        const isSearch = target?.classList.contains("simple-search");
        const val = (target as HTMLInputElement).value;
        if (!isSearch || val.length > 0 || !/^https?:\/\/\S+$/i.test(trimmed)) return;
      }
      const classified = classifyDrop([], text);
      if (classified) {
        e.preventDefault();
        onStagePayload(classified);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && stagedPayload) onStagePayload(null);
    };
    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop, true);
    window.addEventListener("paste", onPaste);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop, true);
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [active, onStagePayload, stagedPayload]);

  const hiddenSet = useMemo(() => new Set(prefs.hidden), [prefs.hidden]);
  const pinnedSet = useMemo(() => new Set(prefs.pinned), [prefs.pinned]);
  const visibleWorkflows = useMemo(
    () => (showHidden ? workflows : workflows.filter((w) => !hiddenSet.has(w.id))),
    [hiddenSet, showHidden, workflows],
  );
  const hiddenCount = workflows.length - workflows.filter((w) => !hiddenSet.has(w.id)).length;

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const afterPayload = useMemo(
    () => (stagedPayload ? matchingWorkflows(visibleWorkflows, stagedPayload) : visibleWorkflows),
    [stagedPayload, visibleWorkflows],
  );
  const shown = useMemo(
    () =>
      afterPayload.filter((w) => {
        if (!stagedPayload && !inCategory(w.form.topic, category)) return false;
        const text = `${w.title} ${w.form.blurb ?? w.description}`.toLowerCase();
        return words.every((x) => text.includes(x));
      }),
    [afterPayload, category, stagedPayload, words],
  );

  // Pinned & Recent row (only on the unfiltered home grid).
  const quickTools = useMemo(() => {
    if (query || stagedPayload || category !== "all") return [];
    const byId = new Map(visibleWorkflows.map((w) => [w.id, w]));
    const ids = [...new Set([...prefs.pinned, ...prefs.recent])];
    return ids.map((id) => byId.get(id)).filter((w): w is Workflow => !!w);
  }, [category, prefs.pinned, prefs.recent, query, stagedPayload, visibleWorkflows]);

  const quickIdSet = useMemo(() => new Set(quickTools.map((w) => w.id)), [quickTools]);
  const mainShown = useMemo(
    () => (quickTools.length > 0 ? shown.filter((w) => !quickIdSet.has(w.id)) : shown),
    [quickIdSet, quickTools.length, shown],
  );

  const renderTile = (w: Workflow, keyPrefix = "") => {
    const pinned = pinnedSet.has(w.id);
    const hidden = hiddenSet.has(w.id);
    const isCustom = customIds?.has(w.id);
    return (
      <div key={`${keyPrefix}${w.id}`} className={`simple-tile-wrap${hidden ? " is-hidden" : ""}`}>
        <button
          className="simple-tile"
          data-workflow={w.id}
          onClick={() => onPick(w.id, stagedPayload ?? undefined)}
        >
          <span className={`topic t-${w.form.topic}`}>
            <TopicIcon topic={w.form.topic} />
          </span>
          <strong className="simple-tile-title">
            {w.title}
            {isCustom && <span className="simple-badge">Custom</span>}
          </strong>
          <span className="muted">{w.form.blurb ?? w.description}</span>
        </button>
        <div className="simple-tile-actions">
          <button
            type="button"
            className={`icon tile-act${pinned ? " on" : ""}`}
            title={pinned ? "Unpin tool" : "Pin tool"}
            aria-label={pinned ? `Unpin ${w.title}` : `Pin ${w.title}`}
            onClick={(e) => {
              e.stopPropagation();
              onTogglePin(w.id);
            }}
          >
            {pinned ? "★" : "☆"}
          </button>
          {isCustom ? (
            <div className="tile-menu-anchor">
              <button
                type="button"
                className={`icon tile-act${customMenuId === w.id ? " on" : ""}`}
                title="Custom tool options"
                aria-label={`Options for ${w.title}`}
                aria-expanded={customMenuId === w.id}
                onClick={(e) => {
                  e.stopPropagation();
                  setRenamingId(null);
                  setCustomMenuId((cur) => (cur === w.id ? null : w.id));
                }}
              >
                ⋯
              </button>
              {customMenuId === w.id && (
                <div className="tile-menu" onClick={(e) => e.stopPropagation()}>
                  {renamingId === w.id ? (
                    <form
                      className="tile-rename-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (renameDraft.trim()) onRenameCustom?.(w.id, renameDraft.trim());
                        setRenamingId(null);
                        setCustomMenuId(null);
                      }}
                    >
                      <input
                        type="text"
                        value={renameDraft}
                        autoFocus
                        aria-label="New tool title"
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") setRenamingId(null);
                        }}
                      />
                      <button type="submit" className="primary">
                        Save
                      </button>
                    </form>
                  ) : (
                    <>
                      {onShareCustom && (
                        <button type="button" onClick={() => {
                          setCustomMenuId(null);
                          onShareCustom(w.id);
                        }}>Share…</button>
                      )}
                      {onEditCustom && (
                        <button
                          type="button"
                          onClick={() => {
                            setCustomMenuId(null);
                            onEditCustom(w.id);
                          }}
                        >
                          Edit in Graph
                        </button>
                      )}
                      {onRenameCustom && (
                        <button
                          type="button"
                          onClick={() => {
                            setRenameDraft(w.title);
                            setRenamingId(w.id);
                          }}
                        >
                          Rename
                        </button>
                      )}
                      {onDeleteCustom && (
                        <button
                          type="button"
                          className="danger"
                          onClick={() => {
                            setCustomMenuId(null);
                            onDeleteCustom(w.id);
                          }}
                        >
                          Delete
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              className="icon tile-act"
              title={hidden ? "Unhide tool" : "Hide tool"}
              aria-label={hidden ? `Unhide ${w.title}` : `Hide ${w.title}`}
              onClick={(e) => {
                e.stopPropagation();
                onToggleHide(w.id);
              }}
            >
              {hidden ? "↺" : "×"}
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="simple-home">
      <div className="simple-section-head">
        <h1>What would you like to do?</h1>
        <button type="button" onClick={() => toolRef.current?.click()}>Add a shared tool…</button>
        <input ref={toolRef} type="file" accept=".toolbox-tool" hidden onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onAddCustom?.(file);
          e.target.value = "";
        }} />
      </div>

      <div
        className={`simple-universal-drop${dragging ? " over" : ""}${stagedPayload ? " has" : ""}`}
        onClick={() => !stagedPayload && fileRef.current?.click()}
      >
        <input
          ref={fileRef}
          type="file"
          hidden
          multiple
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            const tool = files.find((f) => /\.toolbox-tool$/i.test(f.name));
            if (tool) onAddCustom?.(tool);
            else {
              const classified = classifyDrop(files);
              if (classified) onStagePayload(classified);
            }
            e.target.value = "";
          }}
        />
        {stagedPayload ? (
          <div className="simple-staged-bar">
            <span className="simple-staged-chip">{payloadLabel(stagedPayload)}</span>
            <span className="muted">Pick a matching tool below</span>
            <button
              type="button"
              className="icon simple-staged-clear"
              onClick={(e) => {
                e.stopPropagation();
                onStagePayload(null);
              }}
            >
              Clear
            </button>
          </div>
        ) : (
          <div className="simple-drop-prompt">
            <strong>Drop any file, or paste an image or link</strong>
            <span className="muted">Matching tools appear right away — or browse below</span>
          </div>
        )}
      </div>

      <input
        type="search"
        className="simple-search"
        placeholder="Search: image, video, PDF, MP3, crop, merge…"
        value={query}
        autoFocus
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && shown.length === 1 && onPick(shown[0].id, stagedPayload ?? undefined)}
      />

      {!stagedPayload && (
        <div className="simple-pills" role="tablist" aria-label="Filter tools by category">
          {CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={category === c.id}
              className={category === c.id ? "on" : undefined}
              onClick={() => setCategory(c.id)}
            >
              {c.label}
            </button>
          ))}
        </div>
      )}

      {quickTools.length > 0 && (
        <section className="simple-quick">
          <h2 className="simple-subhead">Pinned & recent</h2>
          <div className="simple-tiles">{quickTools.map((w) => renderTile(w, "quick-"))}</div>
        </section>
      )}

      {quickTools.length > 0 && mainShown.length > 0 && <h2 className="simple-subhead">More tools</h2>}
      <div className="simple-tiles">
        {mainShown.map((w) => renderTile(w))}
        {shown.length === 0 && (
          <p className="muted">
            {stagedPayload
              ? "No tool matches what was dropped."
              : `Nothing matches “${query}”.`}
          </p>
        )}
      </div>

      {hiddenCount > 0 && (
        <div className="simple-hidden-bar">
          <button type="button" className="link" onClick={() => setShowHidden((v) => !v)}>
            {showHidden ? "Hide hidden tools" : `${hiddenCount} hidden tool${hiddenCount === 1 ? "" : "s"} · Show`}
          </button>
        </div>
      )}
    </div>
  );
}
