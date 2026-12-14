// The Outputs tray along the bottom: the last files Render wrote.
import { useState } from "react";
import type { OutputEntry } from "../app/flow";
import { bridge, copyKindForName, copyOutputItem, isDesktop } from "../platform";

export function OutputsTray({ outputs, onClear }: { outputs: OutputEntry[]; onClear: () => void }) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopy = async (o: OutputEntry) => {
    try {
      if (await copyOutputItem(o)) {
        setCopiedId(o.id);
        setTimeout(() => setCopiedId((cur) => (cur === o.id ? null : cur)), 2000);
      }
    } catch {
      /* ignore clipboard errors */
    }
  };

  return (
    <footer className="tray">
      <strong>Outputs</strong>
      {outputs.length === 0 && <span className="muted">Rendered files show up here.</span>}
      {outputs.map((o) => (
        <span
          key={o.id}
          className="out-item"
          draggable={isDesktop}
          title={isDesktop ? `Drag into Figma, Premiere, Finder… (${o.savedTo})` : o.savedTo}
          onDragStart={(e) => {
            if (!bridge) return;
            e.preventDefault();
            bridge.startDrag(o.savedTo);
          }}
        >
          {isDesktop && <span className="drag-grip" aria-hidden>⋮⋮</span>}
          {bridge ? (
            <button className="link" onClick={() => void bridge!.openPath(o.savedTo)} title={`Open ${o.savedTo}`}>
              {o.name}
            </button>
          ) : (
            o.name
          )}
          <span className="muted">{(o.bytes / 1024).toFixed(0)} KB</span>
          {copyKindForName(o.name) && (
            <button className="icon" onClick={() => void handleCopy(o)}>
              {copiedId === o.id ? "Copied" : "Copy"}
            </button>
          )}
          {bridge && (
            <button className="icon" onClick={() => bridge!.reveal(o.savedTo)}>
              Show
            </button>
          )}
        </span>
      ))}
      {outputs.length > 0 && (
        <button className="icon clear" onClick={onClear} title="Clear this list (the files stay)">
          Clear
        </button>
      )}
    </footer>
  );
}
