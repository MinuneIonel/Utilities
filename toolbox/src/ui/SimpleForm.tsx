// One workflow as a form: what to give it, a few settings, a preview, where the files go, and one
// button. Runs the workflow's graph through the same runtime as the canvas (see app/useSimple.ts).
import { useMemo, useRef, useState } from "react";
import { builtInRecipes } from "../../../dither/src/recipes";
import type { useSimple } from "../app/useSimple";
import type { CropPercent } from "../crop-math";
import { REGISTRY } from "../nodes";
import { bridge, copyKindForName, copyOutputItem, copyPlainText, isDesktop } from "../platform";
import type { ParamDef } from "../runtime/types";
import { availableInputModes, copyResultText, formProblems, LOOK_PARAMS } from "../simple-form";
import { CompareSlider } from "./CompareSlider";
import { CropOverlay } from "./CropOverlay";
import { Field } from "./Inspector";
import { PdfMergePicker, PdfPagesPicker } from "./PdfPagesPicker";
import { TopicIcon } from "./SimpleHome";
import { Timeline } from "./Timeline";
import { Bitmap } from "./ToolNode";

type Simple = ReturnType<typeof useSimple>;

const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);

/** Formats a before → after size delta (e.g. "4.2 MB → 310 KB (−93%)"). */
function sizeDelta(before: number, after: number): { label: string; saved: boolean } | null {
  if (!(before > 0) || !(after > 0)) return null;
  const pct = Math.round(((after - before) / before) * 100);
  const sign = pct > 0 ? "+" : pct < 0 ? "−" : "";
  return { label: `${kb(before)} → ${kb(after)} (${sign}${Math.abs(pct)}%)`, saved: pct < 0 };
}

/** Dither's effect stack as a pick of its ready-made looks. */
function LookField({ label, value, set }: { label: string; value: unknown; set: (v: unknown) => void }) {
  const looks = useMemo(() => builtInRecipes(), []);
  const name = value && typeof value === "object" ? String((value as { name?: unknown }).name ?? "") : "";
  return (
    <div className="field">
      <div className="field-top">
        <label>{label}</label>
      </div>
      <select value={looks.some((l) => l.name === name) ? name : ""} onChange={(e) => set(structuredClone(looks.find((l) => l.name === e.target.value)))}>
        {!looks.some((l) => l.name === name) && <option value="">{name || "Your own"}</option>}
        {looks.map((l) => (
          <option key={l.name} value={l.name}>
            {l.name}
          </option>
        ))}
      </select>
    </div>
  );
}

function InputArea({ s }: { s: Simple }) {
  const form = s.form!;
  const fileRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const kind = s.inputMode;
  const { label, accept } = form.input;
  const modes = availableInputModes(form, isDesktop);
  const canMulti = modes.includes("files");
  const p = s.inputParams ?? {};

  if (kind === "file" || kind === "files") {
    const many = kind === "files";
    const chosen = many ? (Array.isArray(p.names) ? (p.names as string[]) : []) : p.assetId ? [String(p.name ?? "")] : [];
    return (
      <div
        className={`simple-drop${over ? " over" : ""}${chosen.length ? " has" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOver(false);
          s.giveFiles([...e.dataTransfer.files]);
        }}
      >
        <input
          ref={fileRef}
          type="file"
          hidden
          accept={accept}
          multiple={many || canMulti}
          onChange={(e) => {
            s.giveFiles([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
        <button onClick={() => fileRef.current?.click()}>
          {chosen.length
            ? many || canMulti
              ? "Choose other files…"
              : "Choose another file…"
            : many || canMulti
              ? "Choose files…"
              : "Choose a file…"}
        </button>
        <span className="muted">
          {chosen.length === 0
            ? `or drop ${many || canMulti ? "one or more here" : "it here"}`
            : chosen.length === 1
              ? chosen[0]
              : `${chosen.length} files: ${chosen.slice(0, 3).join(", ")}${chosen.length > 3 ? "…" : ""}`}
        </span>
      </div>
    );
  }
  if (kind === "folder") {
    const folder = typeof p.folder === "string" ? p.folder : "";
    const rt = s.inputId ? s.runtime[s.inputId] : undefined;
    // "12 new of 140 in Holiday", or why there's nothing to do yet.
    const about = folder ? (rt?.info ?? rt?.error ?? "") : "";
    const hasOnlyNewField = form.fields.some((f) => f.node === form.input.node && f.param === "onlyNew");
    const hasSubfoldersField = form.fields.some((f) => f.node === form.input.node && f.param === "subfolders");
    return (
      <div className="simple-input-folder">
        <div className="simple-input-folder-row">
          <button onClick={() => void s.chooseInput()} disabled={s.rendering}>
            {folder ? "Choose another folder…" : "Choose a folder…"}
          </button>
          <span className="path" title={folder}>
            {folder || "No folder yet"}
          </span>
        </div>
        {(!hasOnlyNewField || !hasSubfoldersField) && (
          <div className="simple-folder-toggles">
            {!hasOnlyNewField && (
              <label className="simple-check">
                <input
                  type="checkbox"
                  checked={!!p.onlyNew}
                  disabled={s.rendering}
                  onChange={(e) => s.setInputParam("onlyNew", e.target.checked)}
                />
                <span>Only files not done before</span>
              </label>
            )}
            {!hasSubfoldersField && (
              <label className="simple-check">
                <input
                  type="checkbox"
                  checked={!!p.subfolders}
                  disabled={s.rendering}
                  onChange={(e) => s.setInputParam("subfolders", e.target.checked)}
                />
                <span>Include sub-folders</span>
              </label>
            )}
          </div>
        )}
        {(!!about || (!!folder && !!p.onlyNew)) && (
          <div className="simple-input-folder-row">
            <span className="muted simple-folder-about">{about}</span>
            {!!p.onlyNew && (
              <button className="link" onClick={() => void s.forgetDone()} disabled={s.rendering} title="Count every file in the folder as new again">
                Forget what was done
              </button>
            )}
          </div>
        )}
      </div>
    );
  }
  if (kind === "link")
    return (
      <input
        type="url"
        className="simple-link"
        placeholder="https://…"
        value={s.link}
        aria-label={label ?? "Link"}
        onChange={(e) => s.setLink(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && void s.run()}
      />
    );
  if (kind === "text") {
    const def = REGISTRY.get(s.nodes[form.input.node]?.data.type ?? "");
    const placeholder = String(def?.defaults().text ?? "");
    return <textarea className="simple-text" rows={6} value={String(p.text ?? "")} placeholder={placeholder} aria-label={label ?? "Text"} onChange={(e) => s.setText(e.target.value)} />;
  }
  if (kind === "camera") return <p className="muted">Your camera shows below. Press {form.action} to start and Stop to finish.</p>;
  return null;
}

/** What's running now, in the words the running step reports. */
function activity(s: Simple): string {
  if (s.recording) return "Recording…";
  const busy = Object.values(s.runtime).find((r) => r?.status === "running" && r.progressLabel);
  if (!busy) return "Working…";
  const pct = busy.progress !== undefined && busy.progress >= 0 ? ` ${Math.round(busy.progress * 100)}%` : "";
  return `${busy.progressLabel}${pct}`;
}

export function SimpleForm({ s, message, onOpenAsGraph }: { s: Simple; message: string; onOpenAsGraph: () => void }) {
  const [comparing, setComparing] = useState(false);
  const [cropMode, setCropMode] = useState(s.workflow?.id === "resize-crop-image");
  const [timelineCollapsed, setTimelineCollapsed] = useState(false);
  const [copying, setCopying] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const w = s.workflow!;
  const form = w.form;
  const types = s.nodes.map((n) => n.data.type);
  const activeForm = useMemo(() => ({ ...form, input: { ...form.input, kind: s.inputMode } }), [form, s.inputMode]);
  const problems = formProblems(activeForm, types, (t) => REGISTRY.get(t));
  const modes = availableInputModes(form, isDesktop);
  const hasFolderSwitch = modes.includes("folder") && (modes.includes("file") || modes.includes("files"));
  const preview = s.previewId ? s.runtime[s.previewId] : undefined;
  const inputRt = s.inputId ? s.runtime[s.inputId] : undefined;
  const transformIdx = form.topic === "image" ? s.nodes.findIndex((n) => n.data.type === "media.transform") : -1;
  const transformNode = transformIdx >= 0 ? s.nodes[transformIdx] : undefined;
  const canCrop = Boolean(transformNode && inputRt?.bitmap && !s.missing);
  const canCompare = Boolean(preview?.bitmap && inputRt?.bitmap && s.inputId && s.previewId && s.inputId !== s.previewId);
  const pdfPagesIdx = s.nodes.findIndex((n) => n.data.type === "pdf.pages");
  const pdfPagesNode = pdfPagesIdx >= 0 ? s.nodes[pdfPagesIdx] : undefined;
  const isMergePdfs = s.nodes[form.input.node]?.data.type === "input.pdfs";
  const hasTimeline = Boolean(s.timeline.target && s.timeline.ts && !s.missing);
  // A step that failed on what was given (a file it can't read); nothing to say before there's input.
  const failed = !s.missing && !s.rendering ? Object.values(s.runtime).find((r) => r?.status === "error" && r.error) : undefined;
  const busy = s.rendering || s.recording;

  const cropValue: CropPercent = transformNode
    ? {
        cropX: Number(transformNode.data.params.cropX ?? 0),
        cropY: Number(transformNode.data.params.cropY ?? 0),
        cropW: Number(transformNode.data.params.cropW ?? 100),
        cropH: Number(transformNode.data.params.cropH ?? 100),
      }
    : { cropX: 0, cropY: 0, cropW: 100, cropH: 100 };

  const markCopied = (id: string) => {
    setCopiedId(id);
    setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 2000);
  };

  const handleCopyOutput = async (o: (typeof s.outputs)[number]) => {
    try {
      const ok = await copyOutputItem(o);
      if (ok) {
        markCopied(o.id);
        s.flash("Copied to clipboard", 2500);
      }
    } catch (e) {
      s.flash(e instanceof Error ? e.message : "Couldn't copy output", 4000);
    }
  };

  const handleCopyPreviewText = async () => {
    setCopying(true);
    const ok = s.previewId && await copyResultText(s.client, s.previewId, copyPlainText);
    setCopying(false);
    markCopied(ok ? "preview-text" : "copy-failed");
    s.flash(ok ? "Copied to clipboard" : "Couldn't copy text", 3000);
  };

  const totalOutBytes = s.outputs.reduce((sum, o) => sum + o.bytes, 0);
  const batchDelta = s.outputs.length > 1 ? sizeDelta(s.inputBytes, totalOutBytes) : null;

  // Older pins may have relied on a stored password without exposing a way to re-enter it.
  const fields = [...form.fields];
  s.nodes.forEach(({ data }, node) => {
    const def = REGISTRY.get(data.type);
    if (!def || fields.some((f) => f.node === node && (f.param === "password" || f.param === "owner"))) return;
    const password = def.params.find((p) => p.kind === "text" && p.secret && p.key === "password");
    if (password && (def.visible?.(password.key, data.params) ?? true)) fields.push({ node, param: password.key });
  });

  const field = (f: (typeof form.fields)[number]) => {
    const n = s.nodes[f.node];
    const def = n && REGISTRY.get(n.data.type);
    const pd = def?.params.find((d) => d.key === f.param);
    if (!n || !def || !pd) return null;
    const visParams = f.node === form.input.node && s.inputMode === "link" ? { ...n.data.params, url: s.link.trim() } : n.data.params;
    if (!(def.visible?.(f.param, visParams) ?? true)) return null;
    const set = (v: unknown) => s.setField(f.node, f.param, v);
    const label = f.label ?? pd.label;
    if (pd.kind === "custom") return LOOK_PARAMS.has(`${def.type}:${f.param}`) ? <LookField key={`${f.node}.${f.param}`} label={label} value={n.data.params[f.param]} set={set} /> : null;
    return <Field key={`${n.id}.${f.param}`} def={{ ...pd, label } as ParamDef} value={n.data.params[f.param]} set={set} facts={s.runtime[n.id]?.facts} params={n.data.params} />;
  };

  return (
    <div className="simple-form" data-workflow={w.id}>
      <button className="link back" onClick={s.close}>
        ← All tools
      </button>
      <header className="simple-head">
        <span className={`topic t-${form.topic}`}>
          <TopicIcon topic={form.topic} />
        </span>
        <div>
          <h1>{w.title}</h1>
          <p className="muted">{form.blurb ?? w.description}</p>
        </div>
      </header>
      {problems.length > 0 && (
        <p className="simple-broken" role="alert">
          This form doesn't fit its workflow: {problems.join(" ")}
        </p>
      )}

      {s.usesText && <section className="simple-section">
        <div className="simple-section-head">
          <h2>{s.inputMode === "folder" ? "Your folder" : (form.input.label ?? "Your file")}</h2>
          {hasFolderSwitch && (
            <div className="simple-input-modes" role="tablist" aria-label="Input mode">
              <button
                type="button"
                role="tab"
                aria-selected={s.inputMode !== "folder"}
                className={s.inputMode !== "folder" ? "on" : undefined}
                disabled={busy}
                onClick={() => s.setInputMode(form.input.kind === "files" ? "files" : "file")}
              >
                Files
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={s.inputMode === "folder"}
                className={s.inputMode === "folder" ? "on" : undefined}
                disabled={busy}
                onClick={() => s.setInputMode("folder")}
              >
                Folder
              </button>
            </div>
          )}
        </div>
        <InputArea s={s} />
      </section>}

      {fields.length > 0 && (
        <section className="simple-section simple-fields">
          <h2>Settings</h2>
          {fields.map(field)}
        </section>
      )}

      {((preview && (preview.bitmap || preview.text !== undefined || preview.info)) || canCrop) && !s.missing && (
        <section className="simple-section simple-preview">
          {(canCrop || canCompare || preview?.text !== undefined) && (
            <div className="simple-preview-head">
              <span className="muted">Preview</span>
              <div className="simple-preview-actions">
                {canCrop && (
                  <button
                    type="button"
                    className={`icon${cropMode ? " active" : ""}`}
                    onClick={() => {
                      setCropMode((v) => !v);
                      setComparing(false);
                    }}
                    aria-pressed={cropMode}
                  >
                    {cropMode ? "Done cropping" : "Crop"}
                  </button>
                )}
                {canCompare && (
                  <button
                    type="button"
                    className={`icon${comparing ? " active" : ""}`}
                    onClick={() => {
                      setComparing((v) => !v);
                      setCropMode(false);
                    }}
                    aria-pressed={comparing}
                  >
                    {comparing ? "Exit compare" : "Compare"}
                  </button>
                )}
                {preview?.text !== undefined && (
                  <button
                    type="button"
                    className="icon"
                    disabled={busy || copying}
                    onClick={() => void handleCopyPreviewText()}
                  >
                    {copying ? "Copying…" : copiedId === "preview-text" ? "Copied" : copiedId === "copy-failed" ? "Copy failed" : "Copy text"}
                  </button>
                )}
              </div>
            </div>
          )}
          {canCrop && cropMode && inputRt?.bitmap && transformNode ? (
            <CropOverlay
              bitmap={inputRt.bitmap}
              value={cropValue}
              onChange={(next) => s.setParams(transformNode.id, { ...next })}
            />
          ) : preview?.bitmap ? (
            canCompare && comparing && inputRt?.bitmap ? (
              <CompareSlider before={inputRt.bitmap} after={preview.bitmap} />
            ) : (
              <>
                <Bitmap bitmap={preview.bitmap} className="simple-preview-img" hidden={s.playback.covering} />
                {hasTimeline && <canvas ref={s.playback.canvasRef} className="simple-preview-img" hidden={!s.playback.covering} />}
                {preview.text !== undefined && <pre className="simple-preview-text">{preview.text}</pre>}
              </>
            )
          ) : preview?.text !== undefined ? (
            <pre className="simple-preview-text">{preview.text}</pre>
          ) : (
            preview?.info && <p className="muted">{preview.info}</p>
          )}
        </section>
      )}
      {hasTimeline && (
        <section className="simple-section simple-timeline-wrap">
          <Timeline
            tl={s.timeline}
            playback={s.playback}
            scrubbed={s.timeline.source}
            shownId={s.previewId}
            setParams={s.setParams}
            collapsed={timelineCollapsed}
            onToggle={() => setTimelineCollapsed((v) => !v)}
          />
        </section>
      )}
      {pdfPagesNode && s.givenFiles[0] && !s.missing && (
        <section className="simple-section">
          <h2>Pages</h2>
          <PdfPagesPicker
            file={s.givenFiles[0]}
            pagesSpec={String(pdfPagesNode.data.params.pages ?? "")}
            rotate={String(pdfPagesNode.data.params.rotate ?? "0")}
            onChangePages={(spec) => s.setField(pdfPagesIdx, "pages", spec)}
            onChangeRotate={(deg) => s.setField(pdfPagesIdx, "rotate", deg)}
          />
        </section>
      )}
      {isMergePdfs && s.givenFiles.length > 0 && !s.missing && (
        <section className="simple-section">
          <h2>Order</h2>
          <PdfMergePicker files={s.givenFiles} onReorder={s.reorderInputFiles} onRemove={s.removeInputFile} />
        </section>
      )}
      {failed && <p className="simple-error">{failed.error}</p>}

      <section className="simple-section simple-save">
        {bridge ? (
          <div className="simple-folder">
            <span className="muted">Save to</span>
            <span className="path" title={s.folder}>
              {s.folder ?? "…"}
            </span>
            <button onClick={() => void s.chooseFolder()} disabled={busy}>
              Change…
            </button>
          </div>
        ) : (
          <p className="muted">Your browser saves the files in its downloads folder.</p>
        )}
        <div className="simple-go">
          {s.recording ? (
            <button className="primary rec simple-action" onClick={s.stop}>
              Stop
            </button>
          ) : (
            <button className="primary simple-action" onClick={() => void s.run()} disabled={busy || !!s.missing} title={s.missing}>
              {form.action}
            </button>
          )}
          {s.rendering && !s.recording && <button onClick={s.stop}>Stop</button>}
          <span className={busy || message ? "simple-status" : "muted simple-status"}>{busy ? activity(s) : message || s.missing || ""}</span>
        </div>
        {s.ran && !busy && s.outputs.length > 0 && (
          <>
            {batchDelta && (
              <div className="simple-delta-row">
                <span className={`size-delta${batchDelta.saved ? " saved" : ""}`}>Total: {batchDelta.label}</span>
              </div>
            )}
            <ul className="simple-saved">
              {s.outputs.map((o) => {
                const canCopy = copyKindForName(o.name) !== null;
                const singleDelta = s.outputs.length === 1 ? sizeDelta(s.inputBytes, o.bytes) : null;
                return (
                  <li
                    key={o.id}
                    draggable={isDesktop}
                    title={isDesktop ? `Drag into Figma, Premiere, Finder… (${o.savedTo})` : o.savedTo}
                    onDragStart={(e) => {
                      if (!bridge) return;
                      e.preventDefault();
                      bridge.startDrag(o.savedTo);
                    }}
                  >
                    {isDesktop && (
                      <span className="drag-grip" aria-hidden title="Drag out to another app">
                        ⋮⋮
                      </span>
                    )}
                    <span className="name" title={o.savedTo}>
                      {o.name}
                    </span>
                    {singleDelta ? (
                      <span className={`size-delta${singleDelta.saved ? " saved" : ""}`}>{singleDelta.label}</span>
                    ) : (
                      <span className="muted">{kb(o.bytes)}</span>
                    )}
                    {canCopy && (
                      <button type="button" className="icon" onClick={() => void handleCopyOutput(o)}>
                        {copiedId === o.id ? "Copied" : "Copy"}
                      </button>
                    )}
                    {bridge ? (
                      <>
                        <button type="button" className="icon" onClick={() => void bridge!.reveal(o.savedTo)}>
                          Show in folder
                        </button>
                        <button type="button" className="icon" onClick={() => void bridge!.openPath(o.savedTo)}>
                          Open
                        </button>
                      </>
                    ) : (
                      <span className="muted">in your downloads</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>

      <button className="link quiet" onClick={onOpenAsGraph} disabled={busy} title="See how this tool is built, and change anything in it">
        Open as graph
      </button>
    </div>
  );
}
