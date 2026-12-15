// Modal dialog for pinning the current Graph View pipeline as a reusable Simple View tool.
import { useMemo, useState } from "react";
import {
  inferFormDefaults,
  makeCustomId,
  sanitizeCustomGraph,
  validateCustomRecord,
  type CustomWorkflowRecord,
} from "../custom-workflows";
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
  onSave: (record: CustomWorkflowRecord) => void;
  onClose: () => void;
}

export function PinToolDialog({ graph, defaultTitle, onSave, onClose }: PinToolDialogProps) {
  const inferred = useMemo(() => inferFormDefaults(graph, (t) => REGISTRY.get(t)), [graph]);
  const [title, setTitle] = useState(defaultTitle && defaultTitle !== "Untitled" ? defaultTitle : "My custom tool");
  const [blurb, setBlurb] = useState("");
  const [topic, setTopic] = useState<Topic>(inferred.topic);
  const [action, setAction] = useState(inferred.action);
  // Pre-select up to 3 non-advanced params by default.
  const [selected, setSelected] = useState<Record<string, { checked: boolean; label: string }>>(() => {
    const init: Record<string, { checked: boolean; label: string }> = {};
    let picked = 0;
    for (const c of inferred.candidates) {
      const key = `${c.node}.${c.param}`;
      const auto = !c.def.advanced && picked < 3;
      if (auto) picked++;
      init[key] = { checked: auto, label: c.defaultLabel };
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
    const cleanGraph = sanitizeCustomGraph(graph);
    const form: WorkflowForm = {
      input: inferred.input,
      fields: chosenFields,
      action: action.trim() || "Run",
      topic,
      blurb: blurb.trim() || undefined,
    };
    return {
      id: makeCustomId(title),
      title: title.trim(),
      blurb: blurb.trim() || "Custom tool built in Graph view.",
      topic,
      action: action.trim() || "Run",
      graph: cleanGraph,
      form,
      createdAt: Date.now(),
    };
  }, [action, blurb, chosenFields, graph, inferred.input, title, topic]);

  const problems = useMemo(() => {
    if (!candidateRecord) return inferred.errors;
    return validateCustomRecord(candidateRecord, (t) => REGISTRY.get(t));
  }, [candidateRecord, inferred.errors]);

  const toggleField = (key: string) => {
    setSelected((prev) => ({
      ...prev,
      [key]: { ...prev[key], checked: !prev[key]?.checked },
    }));
  };

  const renameField = (key: string, label: string) => {
    setSelected((prev) => ({
      ...prev,
      [key]: { ...prev[key], label },
    }));
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="pin-tool-title" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h2 id="pin-tool-title">Pin graph as Simple tool</h2>
          <button type="button" className="icon" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>

        <div className="modal-body">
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
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="primary"
            disabled={!candidateRecord || problems.length > 0}
            onClick={() => {
              if (candidateRecord && problems.length === 0) onSave(candidateRecord);
            }}
          >
            Pin to Simple View
          </button>
        </footer>
      </div>
    </div>
  );
}
