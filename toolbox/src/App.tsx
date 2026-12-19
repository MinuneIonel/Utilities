// The window: wires the hooks under app/ together and lays out the top bar, tabs, canvas,
// settings panel and Outputs tray, or Simple view in its place.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Background, Controls, ReactFlow, useReactFlow, type Edge } from "@xyflow/react";
import { newId, workflowsFor, type Workflow } from "./graphs";
import {
  CUSTOM_WORKFLOWS_STORE,
  MAX_FIXED_BYTES,
  MAX_TOOL_BYTES,
  attachFixedFiles,
  embedFiles,
  exportCustomWorkflow,
  importCustomWorkflow,
  loadFixedFiles,
  removeFixedFiles,
  storeFixedFiles,
  type FixedFile,
  cloneCustomGraph,
  deleteCustomWorkflow,
  readCustomWorkflows,
  renameCustomWorkflow,
  saveCustomWorkflow,
  type CustomWorkflowRecord,
} from "./custom-workflows";
import { REGISTRY } from "./nodes";
import { doneKey } from "./folder-input";
import { classifyDrop, type DroppedPayload } from "./drop-match";
import { bridge, isDesktop, reopenFile } from "./platform";
import { typingIn, type Point } from "./app/flow";
import { DOCS_STORE, OLD_STORE } from "./app/documents";
import { useAssets } from "./app/useAssets";
import { useClipboard } from "./app/useClipboard";
import { useCommands } from "./app/useCommands";
import { useDocuments } from "./app/useDocuments";
import { useDrop } from "./app/useDrop";
import { useGraphFile } from "./app/useGraphFile";
import { useHistory } from "./app/useHistory";
import { useNodeMenu } from "./app/useNodeMenu";
import { usePlayback } from "./app/usePlayback";
import { useRender } from "./app/useRender";
import { useRuntime } from "./app/useRuntime";
import { useTimeline } from "./app/useTimeline";
import type { GivenFile } from "./app/useSimple";
import { useUpdates } from "./app/useUpdates";
import { useView } from "./app/useView";
import type { Graph } from "./runtime/types";
import { MODE_STORE, readSettings, settingsKey, startMode, type ViewMode } from "./simple-form";
import { ActionsContext, PlayingContext, PreviewContext, RuntimeContext, ShapesContext, type ToolFlowNode } from "./ui/context";
import { Inspector } from "./ui/Inspector";
import { ModeSwitch } from "./ui/ModeSwitch";
import { NodeMenu } from "./ui/NodeMenu";
import { OutputsTray } from "./ui/OutputsTray";
import { PinToolDialog } from "./ui/PinToolDialog";
import { Player, PlayerFrame } from "./ui/Player";
import { TabStrip } from "./ui/TabStrip";
import { Timeline } from "./ui/Timeline";
import { SimpleView } from "./ui/SimpleView";
import { TopBar } from "./ui/TopBar";
import { Tutorial, tutorialSeen } from "./ui/Tutorial";
import { Bitmap, ToolNode } from "./ui/ToolNode";

const defOf = (type: string) => REGISTRY.get(type);
const reportError = (err: unknown) => window.alert(err instanceof Error ? err.message : "Could not save this tool.");
const isTool = (file: File) => /\.toolbox-tool$/i.test(file.name);

const nodeTypes = { tool: ToolNode };

/** Simple view for someone new; Graph view for someone who already has a graph, and from then on the view last used. */
function initialMode(): ViewMode {
  try {
    return startMode(localStorage.getItem(MODE_STORE), localStorage.getItem(DOCS_STORE) !== null || localStorage.getItem(OLD_STORE) !== null);
  } catch {
    return "graph";
  }
}

export function App() {
  const [message, setMessage] = useState("");
  const [mode, setModeState] = useState(initialMode);
  // Simple view (and its worker) starts the first time it's shown, then stays, so switching back keeps the form.
  const [simpleStarted, setSimpleStarted] = useState(mode === "simple");
  // The tour is about the graph: it starts the first time Graph view opens.
  const [tutorial, setTutorial] = useState(() => mode === "graph" && !tutorialSeen());
  const [pinDialogOpen, setPinDialogOpen] = useState(false);
  const [externalPayload, setExternalPayload] = useState<DroppedPayload | null>(null);
  const [externalOpenToolId, setExternalOpenToolId] = useState<string | null>(null);
  const [customRecords, setCustomRecords] = useState<CustomWorkflowRecord[]>(() => {
    try {
      return readCustomWorkflows(localStorage.getItem(CUSTOM_WORKFLOWS_STORE));
    } catch {
      return [];
    }
  });
  // Reads and writes may finish after another import or rename.
  const records = useRef(customRecords);
  const persistCustom = useCallback((next: CustomWorkflowRecord[]) => {
    try {
      localStorage.setItem(CUSTOM_WORKFLOWS_STORE, JSON.stringify(next));
    } catch {
      throw new Error("Could not save the tool. Check your storage space.");
    }
    const previous = records.current;
    records.current = next;
    setCustomRecords(next);
    for (const { fileKey } of previous) {
      if (fileKey && !next.some((r) => r.fileKey === fileKey)) void removeFixedFiles(fileKey).catch(reportError);
    }
  }, []);
  const saveTool = useCallback(async (record: CustomWorkflowRecord, files: FixedFile[]) => {
    const fileKey = await storeFixedFiles(files);
    try {
      persistCustom(saveCustomWorkflow(records.current, { ...record, fileKey }));
    } catch (e) {
      if (fileKey) await removeFixedFiles(fileKey);
      throw e;
    }
  }, [persistCustom]);

  const addTool = useCallback(async (file: File) => {
    try {
      if (file.size > MAX_TOOL_BYTES) throw new Error("This tool is larger than 15 MB.");
      const imported = importCustomWorkflow(await file.text(), defOf);
      if (!imported) throw new Error("This is not a valid shared Toolbox tool.");
      const { files, ...record } = imported;
      // Never reuse another person's id or the settings of an existing local tool.
      await saveTool({ ...record, id: newId("custom-") }, files);
      const note = record.omitted?.length ? ` It does not include ${record.omitted.join(", ")}.` : "";
      window.alert(`Added “${record.title}” to Simple View.${note}`);
    } catch (e) {
      reportError(e);
    }
  }, [saveTool]);

  const shareTool = async (id: string) => {
    const record = records.current.find((r) => r.id === id);
    if (!record) return;
    try {
      const files = await loadFixedFiles(record.fileKey);
      const note = record.omitted?.length ? `The tool leaves out ${record.omitted.join(", ")}.\n` : "";
      const included = files.length ? `The tool includes ${files.map((f) => f.file.name).join(", ")}.\n` : "";
      if ((note || included) && !window.confirm(`${included}${note}Save the shared tool?`)) return;
      const text = exportCustomWorkflow(record, await embedFiles(files), defOf);
      if (!importCustomWorkflow(text, defOf)) throw new Error("Check this tool’s settings and connections before sharing.");
      const a = document.createElement("a");
      a.download = record.title.replace(/[\\/:*?"<>|]+/g, "-") + ".toolbox-tool";
      a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    } catch (e) {
      reportError(e);
    }
  };
  const customWorkflows: Workflow[] = useMemo(
    () =>
      customRecords.map((rec) => ({
        id: rec.id,
        title: rec.title,
        description: rec.blurb,
        fileKey: rec.fileKey,
        build: () => cloneCustomGraph(rec.graph, newId),
        form: rec.form,
      })),
    [customRecords],
  );
  const flow = useReactFlow<ToolFlowNode, Edge>();
  const canvasRef = useRef<HTMLDivElement>(null);
  const pointer = useRef<Point | undefined>(undefined);

  const flash = useCallback((text: string, ms = 5000) => {
    setMessage(text);
    setTimeout(() => setMessage((m) => (m === text ? "" : m)), ms);
  }, []);

  // The open graphs (tabs); the one on screen is `nodes` and `edges`.
  const docs = useDocuments(flow, flash);
  const { nodes, edges, setNodes, setEdges, onNodesChange, onEdgesChange, activeId, openIds } = docs;
  const { runtime, setRuntimeOf, client, graph, graphRef, shapes, webcams, runKey } = useRuntime(nodes, edges, flash, activeId, openIds, mode === "graph");
  // A folder node's "Only new files" record follows the graph's file once it has one.
  client.doneKeyOf = (s, n) => doneKey(docs.tabs.find((t) => t.id === s)?.path ?? s, n);
  const forgetDone = (id: string) => void client.forgetDone(activeId, id).then(() => client.preview(graphRef.current));
  const { undo, redo, canUndo, canRedo, withoutHistory } = useHistory(graph, activeId, openIds, setNodes, setEdges, flash);
  // The graph worker normally owns the only copy. Keep small file handles for pinning,
  // including files restored from a graph, without changing the worker protocol.
  const assets = useRef(new Map<string, Blob>());
  const assetClient = useMemo(() => {
    const adapter: typeof client = Object.create(client);
    adapter.addAsset = (id, blob, path) => {
      client.addAsset(id, blob, path);
      if (!(blob instanceof Blob) || blob.size > MAX_FIXED_BYTES) return;
      assets.current.set(id, blob);
    };
    return adapter;
  }, [client]);
  useEffect(() => {
    if (!assets.current.size) return;
    // A large batch must not displace a logo still in another open tab.
    const live = new Set<string>();
    for (const id of openIds) {
      for (const { params } of docs.graphOf(id).nodes) {
        if (typeof params.assetId === "string") live.add(params.assetId);
        if (Array.isArray(params.assetIds)) for (const asset of params.assetIds) live.add(asset);
      }
    }
    let spare = MAX_FIXED_BYTES;
    for (const [id, file] of [...assets.current].reverse()) {
      if (live.has(id)) continue;
      if (file.size > spare) assets.current.delete(id);
      else spare -= file.size;
    }
  }, [docs.graphOf, nodes, openIds]);
  const editing = useRef(new Map<string, { toolId: string; nodeIds: string[] }>());
  useEffect(() => {
    for (const id of editing.current.keys()) if (!openIds.includes(id)) editing.current.delete(id);
  }, [openIds]);
  const source = editing.current.get(activeId);
  const { setParams, setNodeFile, setNodeFiles, restoreFiles } = useAssets({ client: assetClient, setNodes, withoutHistory, graphRef, docs });
  const { update, checkUpdate } = useUpdates(flash);
  const { copy, deleteSelected, paste, duplicate } = useClipboard(flow, setNodes, setEdges, canvasRef, pointer);
  const nodeMenu = useNodeMenu(flow, canvasRef, shapes, setNodes, setEdges, flash, docs);
  const { menu, addNode, openMenu } = nodeMenu;
  const r = useRender({ flow, client, webcams, graphRef, shapes, nodes, runtime, setNodes, setEdges, setRuntimeOf, flash, withoutHistory, docs });
  const { openGraph, saveGraph, saveGraphAs, closeGraph } = useGraphFile({ docs, restoreFiles, flash });
  const v = useView(nodes, edges, shapes, runtime);
  const playback = usePlayback({
    client, graphRef, runKey, shapes, setParams, withoutHistory, flash,
    active: mode === "graph",
    shownId: v.shownId,
    shownBitmap: v.shown?.bitmap,
    scrubbed: v.scrubbed,
    show: (id) => v.shownId !== id && v.togglePreview(id),
  });
  const tl = useTimeline({
    client, graph, runKey, nodes, runtime,
    selectedId: nodes.find((n) => n.selected)?.id,
    shownId: v.shownId,
    enabled: mode === "graph" && !v.view.timelineHidden,
  });
  // A recording reads the cameras of the graph on screen, so it has to stop before another tab shows.
  const selectTab = (id: string) => (r.recording && id !== activeId ? flash("Stop the recording first.") : docs.switchTo(id));
  const closeTab = (id = activeId) => (r.recording ? flash("Stop the recording first.") : void closeGraph(id));

  // Written at once, so this launch's autosave doesn't make the next launch think it's an old graph.
  useEffect(() => {
    try {
      localStorage.setItem(MODE_STORE, mode);
    } catch {
      /* storage may be unavailable */
    }
  }, [mode]);
  // A canvas hidden since launch was fitted at zero size: fit it the first time it shows.
  const canvasShown = useRef(mode === "graph");
  const setMode = useCallback(
    (m: ViewMode) => {
      setModeState(m);
      if (m === "simple") setSimpleStarted(true);
      if (m === "graph" && !tutorialSeen()) setTutorial(true);
      if (m === "graph" && !canvasShown.current) {
        canvasShown.current = true;
        setTimeout(() => flow.fitView({ padding: 0.2 }), 50);
      }
    },
    [flow],
  );
  // A graph that opens from outside (Open Recent, a double-click on a .toolbox file) shows Graph view.
  const shownTab = useRef(activeId);
  useEffect(() => {
    if (shownTab.current === activeId) return;
    shownTab.current = activeId;
    if (mode !== "graph") setMode("graph");
  }, [activeId, mode, setMode]);
  /** "Open as graph" from a Simple form: its graph, with its files. */
  const openAsGraph = useCallback(
    (g: Graph, files: GivenFile[], title: string, customId?: string) => {
      for (const f of files) assetClient.addAsset(f.id, f.blob, f.path);
      // In a tab of its own, like a workflow picked from the menu.
      const tab = docs.openDoc({ name: title, graph: g, replace: docs.isUntouched() ? docs.activeId : undefined });
      if (customId) editing.current.set(tab, { toolId: customId, nodeIds: g.nodes.map((n) => n.id) });
      setMode("graph");
      flash(`Opened “${title}” as a graph, in a tab of its own.`, 8000);
    },
    [assetClient, docs, flash, setMode],
  );
  const { dropping, setDropping, onDrop } = useDrop({ flow, flash, addNode, setNodeFile, setNodeFiles, setParams });

  // Catch a shared tool before the canvas or a form treats it as an input file.
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      const tools = [...(e.dataTransfer?.files ?? [])].filter(isTool);
      if (!tools.length) return;
      e.preventDefault();
      e.stopPropagation();
      setDropping(false);
      for (const file of tools) void addTool(file);
    };
    window.addEventListener("dragover", over, true);
    window.addEventListener("drop", drop, true);
    return () => {
      window.removeEventListener("dragover", over, true);
      window.removeEventListener("drop", drop, true);
    };
  }, [addTool, setDropping]);

  // OS-level media file routing (Dock drop, menu bar drop, Finder "Open With") -> Simple Home Universal Drop Bar.
  useEffect(() => {
    if (!bridge?.onOpenMediaFiles) return;
    return bridge.onOpenMediaFiles((payload) => {
      void (async () => {
        if (payload.isDir && payload.paths[0]) {
          setExternalPayload({ kind: "folder", path: payload.paths[0] });
          setMode("simple");
          return;
        }
        const loaded = (
          await Promise.all(
            payload.paths.map((p) => reopenFile(p, p.split(/[\\/]/).pop() ?? "file")),
          )
        ).filter((f): f is File => !!f);
        for (const file of loaded.filter(isTool)) void addTool(file);
        const classified = classifyDrop(loaded.filter((f) => !isTool(f)));
        if (classified) {
          setExternalPayload(classified);
          setMode("simple");
        }
      })();
    });
  }, [addTool, setMode]);

  // System tray Recent Tools click -> focus Simple View and open that workflow directly.
  useEffect(() => {
    if (!bridge?.onOpenTool) return;
    return bridge.onOpenTool((id) => {
      setExternalOpenToolId(id);
      setMode("simple");
    });
  }, [setMode]);

  const graphCommands: Record<string, () => void> = {
    quickLaunch: () => setMode("simple"),
    render: () => {
      // The Link box applies what was typed when it loses focus. ⌘R while typing a link would
      // otherwise render the old one, so let the box apply it first, then render once that's in.
      const el = document.activeElement;
      if (el instanceof HTMLElement && typingIn(el)) {
        el.blur();
        setTimeout(() => void r.renderRef.current(), 0);
      } else void r.render();
    },
    open: () => void openGraph(),
    save: () => void saveGraph(),
    saveAs: () => void saveGraphAs(),
    pinTool: () => setPinDialogOpen(true),
    new: () => (r.recording ? flash("Stop the recording first.") : docs.newDoc()),
    closeTab: () => closeTab(),
    addNode: () => openMenu(pointer.current),
    workflows: () => openMenu(undefined, undefined, true),
    tutorial: () => setTutorial(true),
    checkUpdate,
    undo,
    redo,
    copy: () => void copy(),
    cut: () => {
      if (copy()) deleteSelected();
    },
    paste: () => paste(),
    duplicate,
    selectAll: () => setNodes((ns) => ns.map((n) => ({ ...n, selected: true }))),
  };
  // In Simple view the graph's own commands do nothing; New, Open and the tour switch to Graph view first.
  const toGraph = (c: string) => () => {
    setMode("graph");
    graphCommands[c]();
  };
  useCommands(mode === "graph" ? graphCommands : { new: toGraph("new"), open: toGraph("open"), tutorial: toGraph("tutorial"), checkUpdate, quickLaunch: () => setMode("simple") });

  const selected = nodes.find((n) => n.selected);
  // A pasted link downloads during the live preview, where there's no Render to cancel.
  const downloading = nodes.some((n) => n.data.type === "input.download" && runtime[n.id]?.status === "running");
  const { saveNode, runNode } = r;
  const actions = useMemo(
    () => ({ setNodeFile, setNodeFiles, togglePreview: v.togglePreview, saveNode, runNode, play: playback.playNode }),
    [runNode, saveNode, setNodeFile, setNodeFiles, v.togglePreview, playback.playNode],
  );
  const inspectorWidth = v.view.inspectorHidden ? 0 : v.view.inspectorWidth;
  const { shown, scrubbed } = v;

  return (
    <>
    <ShapesContext.Provider value={shapes}>
    <RuntimeContext.Provider value={runtime}>
      <PreviewContext.Provider value={v.shownId}>
      <ActionsContext.Provider value={actions}>
      <PlayingContext.Provider value={playback.playingId}>
        <div className="app" hidden={mode !== "graph"}>
          <TopBar
            modeSwitch={<ModeSwitch mode="graph" onMode={setMode} />}
            commands={graphCommands}
            canUndo={canUndo}
            canRedo={canRedo}
            message={message}
            update={update}
            rendering={r.rendering}
            recording={r.recording}
            downloading={downloading}
            hasSave={r.hasSave}
            stale={r.stale}
            flash={flash}
            onHelp={() => setTutorial(true)}
            onCancel={() => client.cancelRender()}
            onStopDownloads={() => client.stopDownloads()}
            onStopRecording={() => {
              client.stopRecording();
              webcams.stopRecording();
            }}
            onRender={() => void r.render()}
          />
          <TabStrip tabs={docs.tabs} active={activeId} busy={r.renderingIn} onSelect={selectTab} onClose={closeTab} onNew={() => graphCommands.new()} />

          <div className="main" style={{ gridTemplateColumns: `minmax(0, 1fr) ${inspectorWidth}px` }}>
            <section className="center">
              <div
                className="canvas"
                ref={canvasRef}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (e.dataTransfer.types.includes("Files")) setDropping(true);
                }}
                onDragLeave={() => setDropping(false)}
                onDrop={onDrop}
                onPointerMove={(e) => (pointer.current = { x: e.clientX, y: e.clientY })}
              >
                {shown && (shown.bitmap || shown.text !== undefined) && (
                  <div className="backdrop">
                    {shown.bitmap ? <Bitmap bitmap={shown.bitmap} className="backdrop-img" /> : <pre className="backdrop-text">{shown.text}</pre>}
                    <PlayerFrame playback={playback} size={shown.size} />
                    <span className="backdrop-label">
                      {v.shownTitle}
                      {shown.size ? ` · ${shown.size.width}×${shown.size.height}` : ""}
                    </span>
                  </div>
                )}
                <ReactFlow
                  nodes={nodes}
                  edges={v.displayEdges}
                  nodeTypes={nodeTypes}
                  onNodesChange={onNodesChange}
                  onEdgesChange={onEdgesChange}
                  onConnect={nodeMenu.onConnect}
                  onConnectEnd={nodeMenu.onConnectEnd}
                  onNodeClick={(e, n) => e.altKey && v.togglePreview(n.id)}
                  connectionRadius={26}
                  onPaneContextMenu={(e) => {
                    e.preventDefault();
                    openMenu({ x: e.clientX, y: e.clientY });
                  }}
                  isValidConnection={nodeMenu.isValidConnection}
                  colorMode="dark"
                  fitView
                  fitViewOptions={{ padding: 0.2 }}
                  deleteKeyCode={mode === "graph" ? ["Backspace", "Delete"] : null}
                  proOptions={{ hideAttribution: true }}
                >
                  <Background gap={20} size={1} />
                  <Controls showInteractive={false} />
                </ReactFlow>
                {shown && <Player playback={playback} scrubbed={scrubbed} stale={shown.status === "stale"} />}
                {dropping && <div className="drop">Drop files to add them</div>}
                {menu && (
                  <NodeMenu
                    defs={nodeMenu.menuDefs}
                    workflows={menu.from ? undefined : workflowsFor(isDesktop)}
                    x={menu.x}
                    y={menu.y}
                    title={menu.from ? "Add a node to this wire" : menu.workflows ? "Workflows: type to search" : undefined}
                    tab={menu.workflows ? "workflow" : undefined}
                    onPick={nodeMenu.pickFromMenu}
                    onPickWorkflow={nodeMenu.pickWorkflow}
                    onClose={nodeMenu.closeMenu}
                  />
                )}
                {nodes.length === 0 && !menu && (
                  <p className="canvas-hint">Press Tab or right-click to add a node, or pick a ready-made one under Workflows. Drop images, videos, sound, PDFs or text anywhere.</p>
                )}
              </div>
              {tl.target && (
                <Timeline tl={tl} playback={playback} scrubbed={scrubbed} shownId={v.shownId} setParams={setParams} collapsed={!!v.view.timelineHidden} onToggle={v.toggleTimeline} />
              )}
            </section>

            <div className="inspector-wrap">
              <div
                className="inspector-resize"
                onPointerDown={v.resizeInspector}
                onDoubleClick={v.toggleInspector}
                title="Drag to resize the settings panel; double-click to hide or show it"
              />
              {!v.view.inspectorHidden && <Inspector node={selected} onParams={setParams} onForgetDone={forgetDone} />}
            </div>
          </div>

          <OutputsTray outputs={r.outputs} onClear={() => r.setOutputs([])} />
          {tutorial && <Tutorial onClose={() => setTutorial(false)} />}
          {pinDialogOpen && (
            <PinToolDialog
              graph={graph}
              defaultTitle={docs.tabs.find((t) => t.id === activeId)?.name ?? "Custom tool"}
              assets={assets.current}
              existing={customRecords.find((rec) => rec.id === source?.toolId)}
              originalIds={source?.nodeIds}
              onSave={async (rec, files) => {
                try {
                  const update = rec.id === source?.toolId;
                  await saveTool(rec, files);
                  editing.current.set(activeId, { toolId: rec.id, nodeIds: graph.nodes.map((n) => n.id) });
                  setPinDialogOpen(false);
                  if (update) {
                    // New defaults take effect without forgetting folders the user chose locally.
                    const key = settingsKey(rec.id);
                    const saved = readSettings(localStorage.getItem(key));
                    localStorage.setItem(key, JSON.stringify({ ...saved, fields: {} }));
                  }
                  flash(update ? `Updated “${rec.title}”.` : `Pinned “${rec.title}” to Simple View.`, 5000);
                } catch (e) {
                  reportError(e);
                }
              }}
              onClose={() => setPinDialogOpen(false)}
            />
          )}
        </div>
      </PlayingContext.Provider>
      </ActionsContext.Provider>
      </PreviewContext.Provider>
    </RuntimeContext.Provider>
    </ShapesContext.Provider>
    {simpleStarted && (
      <SimpleView
        active={mode === "simple"}
        onMode={setMode}
        openAsGraph={openAsGraph}
        customWorkflows={customWorkflows}
        onShareCustom={shareTool}
        onAddCustom={addTool}
        onEditCustom={async (id) => {
          const rec = customRecords.find((x) => x.id === id);
          if (!rec) return;
          try {
            const g = cloneCustomGraph(rec.graph, newId);
            const files: GivenFile[] = [];
            attachFixedFiles(g, await loadFixedFiles(rec.fileKey), (blob) => {
              const asset = newId("a");
              files.push({ id: asset, blob });
              return asset;
            });
            openAsGraph(g, files, rec.title, id);
          } catch (e) {
            reportError(e);
          }
        }}
        onRenameCustom={(id, nextTitle) => {
          try {
            persistCustom(renameCustomWorkflow(records.current, id, nextTitle));
          } catch (e) {
            reportError(e);
          }
        }}
        onDeleteCustom={(id) => {
          try {
            persistCustom(deleteCustomWorkflow(records.current, id));
            localStorage.removeItem(settingsKey(id));
          } catch (e) {
            reportError(e);
          }
        }}
        externalPayload={externalPayload}
        onClearExternalPayload={() => setExternalPayload(null)}
        externalOpenToolId={externalOpenToolId}
        onClearExternalOpenToolId={() => setExternalOpenToolId(null)}
      />
    )}
    </>
  );
}
