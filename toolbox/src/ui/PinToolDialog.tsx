// Modal dialog for pinning the current Graph View pipeline as a reusable Simple View tool.
import { useMemo, useState } from "react";
import {
  fixedInputs,
  INPUT_KIND_MAP,
  inferFormDefaults,
  type FixedFile,
  sanitizeCustomGraph,
  validateCustomRecord,
  type CustomWorkflowRecord,
} from "../custom-workflows";
import { newId } from "../graphs";
import { REGISTRY } from "../nodes";
import type { Graph } from "../runtime/types";
import { MAX_FIELDS, type Topic, type WorkflowForm } from "../simple-form";
import { TopicIcon } from "./SimpleHome";

const TOPICS: { id: Topic; label: string }[] = [
  { id: "image", label: "Image" },
  { id: "video", label: "Video" },
  { id: "sound", label: "Audio" },
  { id: "pdf", label: "PDF" },
  { id: "link", label: "Link" },
  { id: "text", label: "Text" },
  { id: "camera", label: "Camera" },
];

interface PinToolDialogProps {
  graph: Graph;
  defaultTitle: string;
  assets: ReadonlyMap<string, Blob>;
  existing?: CustomWorkflowRecord;
  originalIds?: string[];
  onSave: (record: CustomWorkflowRecord, files: FixedFile[]) => Promise<void>;
  onClose: () => void;
}

export function PinToolDialog({ graph, defaultTitle, existing, originalIds, assets, onSave, onClose }: PinToolDialogProps) {
  const inputs = graph.nodes.flatMap((n, node) => INPUT_KIND_MAP[n.type] ? [node] : []);
  const previous = existing && originalIds?.[existing.form.input.node];
  const [input, setInput] = useState(inputs.find((i) => graph.nodes[i].id === previous) ?? inputs[0]);
  const inferred = useMemo(() => inferFormDefaults(graph, (t) => REGISTRY.get(t), input), [graph, input]);
  const { files, omitted } = useMemo(() => fixedInputs(graph, input, assets), [assets, graph, input]);
  const [newToolId] = useState(() => newId("custom-"));
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState(existing?.title ?? (defaultTitle && defaultTitle !== "Untitled" ? defaultTitle : "My custom tool"));
  const [blurb, setBlurb] = useState(existing?.blurb ?? "");
  const [topic, setTopic] = useState<Topic>(existing?.topic ?? inferred.topic);
  const [action, setAction] = useState(existing?.action ?? inferred.action);
  // Pre-select up to 3 non-advanced params by default.
  const [selected, setSelected] = useState<Record<string, { checked: boolean; label: string }>>(() => {
    const init: Record<string, { checked: boolean; label: string }> = {};
    let picked = 0;
    for (const c of inferred.candidates) {
      const key = `${c.node}.${c.param}`;
      const old = existing?.form.fields.find((f) => originalIds?.[f.node] === graph.nodes[c.node].id && f.param === c.param);
      const auto = existing ? !!old : c.suggested && picked < 3;
      if (auto) picked++;
      init[key] = { checked: auto, label: old?.label ?? c.defaultLabel };
    }
    return init;
  });

  const chosenFields = useMemo(
    () =>
      inferred.candidates
        .filter((c) => selected[`${c.node}.${c.param}`]?.checked)
        .map((c) => ({
          node: c.node,
          param: c.param,
          label: selected[`${c.node}.${c.param}`]?.label.trim() || c.defaultLabel,
        })),
    [inferred.candidates, selected],
  );

  const candidateRecord: CustomWorkflowRecord | null = useMemo(() => {
    if (!inferred.input) return null;
    const cleanGraph = sanitizeCustomGraph(graph, input, (t) => REGISTRY.get(t));
    const form: WorkflowForm = {
      input: inferred.input,
      fields: chosenFields,
      action: action.trim() || "Run",
      topic,
      blurb: blurb.trim() || undefined,
    };
    return {
      id: newToolId,
      title: title.trim(),
      blurb: blurb.trim() || "Custom tool built in Graph view.",
      topic,
      action: action.trim() || "Run",
      graph: cleanGraph,
      form,
      createdAt: Date.now(),
      omitted,
    };
  }, [action, blurb, chosenFields, graph, inferred.input, input, newToolId, omitted, title, topic]);

  const problems = useMemo(() => {
    if (!candidateRecord) return inferred.errors;
    return validateCustomRecord(candidateRecord, (t) => REGISTRY.get(t));
  }, [candidateRecord, inferred.errors]);

  const toggleField = (key: string) => {
    setSelected((prev) => ({
      ...prev,
      [key]: { label: prev[key]?.label ?? "", checked: !prev[key]?.checked },
    }));
  };

  const renameField = (key: string, label: string) => {
    setSelected((prev) => ({
      ...prev,
      [key]: { ...prev[key], label },
    }));
  };

  const save = async (update: boolean) => {
    if (!candidateRecord || problems.length || saving) return;
    setSaving(true);
    try {
      const record = update && existing ? { ...candidateRecord, id: existing.id, createdAt: existing.createdAt } : candidateRecord;
      await onSave(record, files);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="pin-tool-title" onClick={saving ? undefined : onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h2 id="pin-tool-title">Pin graph as Simple tool</h2>
          <button type="button" className="icon" onClick={saving ? undefined : onClose} aria-label="Close">
            ×
          </button>
        </header>

        <div className="modal-body">
          {inputs.length > 1 && (
            <label className="modal-field">
              <span>Input to fill in each time</span>
              <select value={input} onChange={(e) => setInput(Number(e.target.value))}>
                {inputs.map((i) => {
                  const n = graph.nodes[i];
                  return <option key={i} value={i}>{i + 1}. {REGISTRY.get(n.type)?.title} {String(n.params.name || "")}</option>;
                })}
              </select>
            </label>
          )}
          {files.length > 0 && <p>This tool includes {files.map((f) => f.file.name).join(", ")} when shared.</p>}
          {omitted.length > 0 && <p role="alert">Left out {omitted.join(", ")}. Include up to 256 available files totaling 10 MB.</p>}
          <label className="modal-field">
            <span>Title</span>
            <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus placeholder="e.g. WebP thumbnailer" />
          </label>

          <label className="modal-field">
            <span>Short description</span>
            <input type="text" value={blurb} onChange={(e) => setBlurb(e.target.value)} placeholder="What this tool does in one line" />
          </label>

          <div className="modal-row">
            <div className="modal-field">
              <span>Icon</span>
              <div className="modal-topics">
                {TOPICS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={`modal-topic-btn${topic === t.id ? " on" : ""}`}
                    onClick={() => setTopic(t.id)}
                    title={t.label}
                  >
                    <TopicIcon topic={t.id} />
                  </button>
                ))}
              </div>
            </div>
            <label className="modal-field">
              <span>Button label</span>
              <input type="text" value={action} onChange={(e) => setAction(e.target.value)} placeholder="Convert" />
            </label>
          </div>

          {inferred.candidates.length > 0 && (
            <div className="modal-field">
              <span>
                Exposed settings ({chosenFields.length} selected · max {MAX_FIELDS} visible at once)
              </span>
              <div className="modal-param-list">
                {inferred.candidates.map((c) => {
                  const key = `${c.node}.${c.param}`;
                  const st = selected[key];
                  return (
                    <div key={key} className="modal-param-row">
                      <label className="simple-check">
                        <input type="checkbox" checked={!!st?.checked} onChange={() => toggleField(key)} />
                        <span className="muted">{c.nodeTitle}:</span>
                      </label>
                      <input
                        type="text"
                        value={st?.label ?? c.defaultLabel}
                        disabled={!st?.checked}
                        onChange={(e) => renameField(key, e.target.value)}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {problems.length > 0 && (
            <div className="modal-errors" role="alert">
              {problems.map((p, i) => (
                <p key={i}>{p}</p>
              ))}
            </div>
          )}
        </div>

        <footer className="modal-foot">
          <button type="button" onClick={saving ? undefined : onClose}>
            Cancel
          </button>
          <button type="button" className="primary" disabled={saving || !candidateRecord || !!problems.length} onClick={() => void save(true)}>
            {existing ? "Update" : "Pin to Simple View"}
          </button>
          {existing && (
            <button type="button" disabled={saving || !candidateRecord || !!problems.length} onClick={() => void save(false)}>
              Save as new
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
