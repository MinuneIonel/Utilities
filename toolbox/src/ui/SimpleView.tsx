// Simple view: Simple home's tiles, or one workflow as a form, under a top bar with the
// Simple | Graph switch. It keeps its own graph and worker; the canvas is never touched.
import { useCallback, useEffect, useMemo, useState } from "react";
import type { OutputEntry } from "../app/flow";
import { useSimple, type GivenFile } from "../app/useSimple";
import type { DroppedPayload } from "../drop-match";
import { workflowsFor, type Workflow } from "../graphs";
import { bridge, copyKindForName, copyOutputItem, isDesktop, type DesktopPrefs } from "../platform";
import type { Graph } from "../runtime/types";
import { PREFS_STORE, readPrefs, recordRecent, toggleHide, togglePin, trayDropAction, type SimplePrefs, type ViewMode } from "../simple-form";
import { ModeSwitch } from "./ModeSwitch";
import { SimpleForm } from "./SimpleForm";
import { SimpleHome } from "./SimpleHome";
import logoUrl from "../../build/icon.svg?url";

interface SimpleViewProps {
  active: boolean;
  onMode: (m: ViewMode) => void;
  /** Shows the form's graph in Graph view, with the files it was given. */
  openAsGraph: (graph: Graph, files: GivenFile[], title: string, customId?: string) => void;
  /** Optional extra user-pinned custom workflows (Phase 4). */
  customWorkflows?: Workflow[];
  onShareCustom?: (id: string) => void;
  onAddCustom?: (file: File) => void;
  onEditCustom?: (id: string) => void;
  onRenameCustom?: (id: string, nextTitle: string) => void;
  onDeleteCustom?: (id: string) => void;
  /** Optional external payload staged from OS integration (Phase 6). */
  externalPayload?: DroppedPayload | null;
  onClearExternalPayload?: () => void;
  /** Optional workflow ID triggered from the system tray's Recent tools menu. */
  externalOpenToolId?: string | null;
  onClearExternalOpenToolId?: () => void;
}

function loadPrefs(): SimplePrefs {
  try {
    return readPrefs(localStorage.getItem(PREFS_STORE));
  } catch {
    return { pinned: [], recent: [], hidden: [] };
  }
}

function savePrefs(p: SimplePrefs) {
  try {
    localStorage.setItem(PREFS_STORE, JSON.stringify(p));
  } catch {
    /* ignore storage quota errors */
  }
}

export function SimpleView({
  active,
  onMode,
  openAsGraph,
  customWorkflows = [],
  onShareCustom,
  onAddCustom,
  onEditCustom,
  onRenameCustom,
  onDeleteCustom,
  externalPayload,
  onClearExternalPayload,
  externalOpenToolId,
  onClearExternalOpenToolId,
}: SimpleViewProps) {
  const [message, setMessage] = useState("");
  const [prefs, setPrefs] = useState<SimplePrefs>(loadPrefs);
  const [localPayload, setLocalPayload] = useState<DroppedPayload | null>(null);
  const [recentOutputs, setRecentOutputs] = useState<OutputEntry[]>([]);
  const [recentCollapsed, setRecentCollapsed] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [desktopPrefs, setDesktopPrefs] = useState<DesktopPrefs | null>(null);
  const stagedPayload = externalPayload ?? localPayload;

  useEffect(() => {
    void bridge?.getPrefs?.().then(setDesktopPrefs, () => undefined);
  }, []);

  const updateDesktopPrefs = useCallback((patch: Partial<DesktopPrefs>) => {
    void bridge?.setPrefs?.(patch).then(setDesktopPrefs, () => undefined);
  }, []);

  const setStagedPayload = useCallback(
    (p: DroppedPayload | null) => {
      setLocalPayload(p);
      if (!p) onClearExternalPayload?.();
    },
    [onClearExternalPayload],
  );

  const flash = useCallback((text: string, ms = 6000) => {
    setMessage(text);
    setTimeout(() => setMessage((m) => (m === text ? "" : m)), ms);
  }, []);

  const allWorkflows = useMemo(() => [...workflowsFor(isDesktop), ...customWorkflows], [customWorkflows]);
  const customIds = useMemo(() => new Set(customWorkflows.map((w) => w.id)), [customWorkflows]);

  const onOpened = useCallback((id: string) => {
    setPrefs((prev) => {
      const next = recordRecent(prev, id);
      savePrefs(next);
      return next;
    });
  }, []);

  const s = useSimple(flash, active, allWorkflows, onOpened);

  const dropAction = trayDropAction(!!externalPayload && !!s.workflow, s.rendering, s.recording);
  useEffect(() => {
    if (dropAction === "show") s.close();
  }, [dropAction, s.close]);

  // Open a specific workflow when chosen from the system tray's Recent tools menu.
  useEffect(() => {
    if (!externalOpenToolId || s.rendering || s.recording) return;
    s.open(externalOpenToolId);
    onClearExternalOpenToolId?.();
  }, [externalOpenToolId, onClearExternalOpenToolId, s]);

  // Mirror the top 5 recent tools into the native tray menu on desktop.
  useEffect(() => {
    if (!bridge?.setRecentTools) return;
    const byId = new Map(allWorkflows.map((w) => [w.id, w.title]));
    const items = prefs.recent
      .map((id) => ({ id, title: byId.get(id) ?? "" }))
      .filter((x) => x.title.length > 0)
      .slice(0, 5);
    bridge.setRecentTools(items);
  }, [allWorkflows, prefs.recent]);

  // Merge newly saved outputs from the active form into the persistent session strip (last 10).
  useEffect(() => {
    if (!s.outputs.length) return;
    setRecentOutputs((prev) => {
      const seen = new Set(prev.map((o) => o.id));
      const added = s.outputs.filter((o) => !seen.has(o.id));
      if (!added.length) return prev;
      return [...added, ...prev].slice(0, 10);
    });
  }, [s.outputs]);

  const handleCopyRecent = useCallback(
    async (o: OutputEntry) => {
      try {
        if (await copyOutputItem(o)) {
          setCopiedId(o.id);
          setTimeout(() => setCopiedId((cur) => (cur === o.id ? null : cur)), 2000);
          flash("Copied to clipboard", 2500);
        }
      } catch (e) {
        flash(e instanceof Error ? e.message : "Couldn't copy output", 4000);
      }
    },
    [flash],
  );

  const handlePick = useCallback(
    (id: string, payload?: DroppedPayload) => {
      s.openWithPayload(id, payload);
      setStagedPayload(null);
    },
    [s, setStagedPayload],
  );

  const handleTogglePin = useCallback((id: string) => {
    setPrefs((prev) => {
      const next = togglePin(prev, id);
      savePrefs(next);
      return next;
    });
  }, []);

  const handleToggleHide = useCallback((id: string) => {
    setPrefs((prev) => {
      const next = toggleHide(prev, id);
      savePrefs(next);
      return next;
    });
  }, []);

  return (
    <div className="simple" hidden={!active}>
      <header className="topbar">
        <div className="brand">
          <img className="logo" src={logoUrl} alt="" /> TOOLBOX
        </div>
        <ModeSwitch mode="simple" onMode={onMode} />
        <div className="message" role="status">{dropAction === "wait" ? "Your file will open when this job finishes." : s.workflow ? "" : message}</div>
        {isDesktop && desktopPrefs && (
          <div className="group right simple-prefs-anchor">
            <button
              type="button"
              className={`icon${prefsOpen ? " active" : ""}`}
              title="Quick access settings"
              aria-expanded={prefsOpen}
              onClick={() => setPrefsOpen((v) => !v)}
            >
              Quick access
            </button>
            {prefsOpen && (
              <div className="simple-prefs-popover" role="region" aria-label="Quick access settings">
                <label className="simple-check">
                  <input
                    type="checkbox"
                    checked={desktopPrefs.showTray}
                    onChange={(e) => updateDesktopPrefs({ showTray: e.target.checked })}
                  />
                  <span>Show menu bar drop icon</span>
                </label>
                <label className="simple-check">
                  <input
                    type="checkbox"
                    checked={Boolean(desktopPrefs.quickLaunchShortcut)}
                    onChange={(e) =>
                      updateDesktopPrefs({
                        quickLaunchShortcut: e.target.checked ? "CommandOrControl+Shift+Space" : "",
                      })
                    }
                  />
                  <span>Global quick-launch shortcut ({/Mac/.test(navigator.platform) ? "⌘⇧Space" : "Ctrl+Shift+Space"})</span>
                </label>
              </div>
            )}
          </div>
        )}
      </header>
      <main className="simple-body">
        {s.workflow ? (
          <SimpleForm
            s={s}
            message={message}
            onOpenAsGraph={() => {
              const { graph, files } = s.forGraph();
              openAsGraph(graph, files, s.workflow!.title, customIds.has(s.workflow!.id) ? s.workflow!.id : undefined);
            }}
          />
        ) : (
          <SimpleHome
            active={active && !s.workflow}
            workflows={allWorkflows}
            prefs={prefs}
            stagedPayload={stagedPayload}
            onStagePayload={setStagedPayload}
            onPick={handlePick}
            onTogglePin={handleTogglePin}
            onToggleHide={handleToggleHide}
            customIds={customIds}
            onShareCustom={onShareCustom}
            onAddCustom={onAddCustom}
            onEditCustom={onEditCustom}
            onRenameCustom={onRenameCustom}
            onDeleteCustom={onDeleteCustom}
          />
        )}
      </main>
      {recentOutputs.length > 0 && (
        <footer className={`simple-recent-bar${recentCollapsed ? " collapsed" : ""}`}>
          <div className="simple-recent-head">
            <button
              type="button"
              className="icon simple-recent-toggle"
              onClick={() => setRecentCollapsed((v) => !v)}
              aria-expanded={!recentCollapsed}
            >
              {recentCollapsed ? "▸" : "▾"} Recent outputs ({recentOutputs.length})
            </button>
            <button
              type="button"
              className="icon"
              onClick={() => setRecentOutputs([])}
              title="Clear this list (your saved files stay)"
            >
              Clear
            </button>
          </div>
          {!recentCollapsed && (
            <div className="simple-recent-list">
              {recentOutputs.map((o) => (
                <span
                  key={o.id}
                  className="out-item"
                  draggable={isDesktop}
                  title={isDesktop ? `Drag into another app (${o.savedTo})` : o.savedTo}
                  onDragStart={(e) => {
                    if (!bridge) return;
                    e.preventDefault();
                    bridge.startDrag(o.savedTo);
                  }}
                >
                  {isDesktop && <span className="drag-grip" aria-hidden>⋮⋮</span>}
                  {bridge ? (
                    <button type="button" className="link" onClick={() => void bridge!.openPath(o.savedTo)}>
                      {o.name}
                    </button>
                  ) : (
                    <span>{o.name}</span>
                  )}
                  {copyKindForName(o.name) && (
                    <button type="button" className="icon" onClick={() => void handleCopyRecent(o)}>
                      {copiedId === o.id ? "Copied" : "Copy"}
                    </button>
                  )}
                  {bridge && (
                    <button type="button" className="icon" onClick={() => void bridge!.reveal(o.savedTo)}>
                      Show
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}
        </footer>
      )}
    </div>
  );
}
