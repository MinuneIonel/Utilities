// Render: runs the graph at full size and writes what the Save nodes got, plus the Outputs tray.
import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { Edge, ReactFlowInstance } from "@xyflow/react";
import { splitSub } from "../folder-input";
import { newId, newNode } from "../graphs";
import { completedFolders, saveBatch } from "../headless-plan";
import { CONVERTERS, REGISTRY } from "../nodes";
import { bridge, rememberOutputBlob, saveFile, type ExistsPolicy } from "../platform";
import type { RuntimeClient } from "../runtime/client";
import { canConnect, type outputShapes } from "../runtime/evaluate";
import type { Graph } from "../runtime/types";
import type { NodeRuntime, ToolFlowNode } from "../ui/context";
import type { Webcams } from "../ui/webcam";
import { OUTPUTS_STORE, readStore, upstreamOf, writeStore, type Flash, type OutputEntry, type SetEdges, type SetNodes } from "./flow";
import type { Documents } from "./useDocuments";

interface RenderDeps {
  /** Only asked for the selected node, when there's no Save node to render into. */
  flow: Pick<ReactFlowInstance<ToolFlowNode, Edge>, "getNodes">;
  client: RuntimeClient;
  webcams: Webcams;
  graphRef: MutableRefObject<Graph>;
  shapes: ReturnType<typeof outputShapes>;
  nodes: ToolFlowNode[];
  runtime: Record<string, NodeRuntime>;
  setNodes: SetNodes;
  setEdges: SetEdges;
  /** One tab's statuses; a Render keeps reporting to its own tab when another is showing. */
  setRuntimeOf: (scope: string) => Dispatch<SetStateAction<Record<string, NodeRuntime>>>;
  flash: Flash;
  withoutHistory: (change: () => void) => void;
  /** The tab on screen, and a way to change a tab's nodes whether it's showing or not. */
  docs: Pick<Documents, "activeId" | "patchDoc">;
  /** Where the Outputs tray's list is kept between launches; null keeps it for this session only. */
  outputsStore?: string | null;
}

export function useRender({ flow, client, webcams, graphRef, shapes, nodes, runtime, setNodes, setEdges, setRuntimeOf, flash, withoutHistory, docs, outputsStore = OUTPUTS_STORE }: RenderDeps) {
  const { activeId, patchDoc } = docs;
  const [rendering, setRendering] = useState(false);
  const renderingRef = useRef(false);
  /** The tab whose Render is running. */
  const [renderingIn, setRenderingIn] = useState<string>();
  const [recording, setRecording] = useState(false);
  const [outputs, setOutputs] = useState<OutputEntry[]>(() => (outputsStore ? readStore<{ list: OutputEntry[] }>(outputsStore, { list: [] }).list : []));
  useEffect(() => {
    if (outputsStore) writeStore(outputsStore, { list: outputs });
  }, [outputs, outputsStore]);

  // The Render button says "Render & save" when something will be saved, and carries a dot when a result is out of date.
  const hasSave = nodes.some((n) => REGISTRY.get(n.data.type)?.saves);
  const hasSaveRef = useRef(hasSave);
  hasSaveRef.current = hasSave;
  const stale = Object.values(runtime).some((r) => r?.status === "stale");

  /** What each Save node last wrote, so an unchanged file isn't saved again. Keyed `tab:node`: tabs can share node ids. */
  const savedKeys = useRef(new Map<string, string>());
  /** The files each Save node wrote this session, the ones it may replace on the next Render (keyed like savedKeys). */
  const written = useRef(new Map<string, string[]>());
  /** Keeps a Save node's files in its settings too, so they're still its own after a restart. Not an undo step. */
  const rememberSaved = useCallback(
    (scope: string, nodeId: string, paths: string[]) =>
      patchDoc(scope, (ns) => ns.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, params: { ...n.data.params, lastSaved: paths } } } : n)), withoutHistory),
    [patchDoc, withoutHistory],
  );

  /**
   * Renders the graph, or just what feeds one Save node (`only`), and writes the files.
   * A Save node whose file hasn't changed since it last saved is skipped, unless it's `only`.
   */
  const render = useCallback(
    async (only?: string, { save = true } = {}) => {
      if (renderingRef.current) return;
      let full = graphRef.current;
      // Nothing to save to: save the selected node's output, if a Save node can take it.
      if (save && !only && !full.nodes.some((n) => REGISTRY.get(n.type)?.saves)) {
        const sel = flow.getNodes().find((n) => n.selected);
        const def = sel && REGISTRY.get(sel.data.type);
        const saveNodeDef = REGISTRY.get("output.save-file")!;
        const out = def?.outputs.find((o) => {
          const s = shapes.get(`${sel!.id}:${o.key}`);
          return s && canConnect(s, saveNodeDef, saveNodeDef.inputs[0], CONVERTERS).ok;
        });
        if (!sel || !out) return flash("Add a Save node (or select the node whose result you want) to write files.");
        const n = newNode(saveNodeDef.type, { x: sel.position.x + 300, y: sel.position.y });
        const edge = { id: newId("e"), source: sel.id, sourceHandle: out.key, target: n.id, targetHandle: saveNodeDef.inputs[0].key };
        setNodes((ns) => [...ns, { id: n.id, type: "tool", position: n.position, data: { type: n.type, params: n.params } }]);
        setEdges((es) => [...es, edge]);
        full = { ...full, nodes: [...full.nodes, n], edges: [...full.edges, edge] };
        flash(`Added a Save node after ${def!.title}.`);
      }
      const g = only ? upstreamOf(full, only) : full;
      // The Render belongs to this tab, even if another is showing by the time it's done.
      const scope = activeId;
      renderingRef.current = true;
      setRendering(true);
      setRenderingIn(scope);
      try {
        // A live input (a webcam, Syphon In) records from now until Stop.
        const live = g.edges.some((e) => REGISTRY.get(g.nodes.find((n) => n.id === e.source)?.type ?? "")?.live);
        if (live) {
          webcams.startRecording();
          flash("Recording. Press Stop to finish.");
        }
        setRecording(live);
        const result = await client.render(g, scope);
        webcams.stopRecording();
        setRecording(false);
        if (result.error) flash(result.error);
        if (!save) {
          if (!result.error) flash(`Rendered. Press ${hasSaveRef.current ? "Render & save" : "Render"} to write files.`);
          return;
        }
        let unchanged = 0;
        let saved = 0;
        let kept = 0;
        let saveError = "";
        let edited = false;
        const used = new Set<string>();
        const completed = new Set<typeof result.files[number]>();
        const byNode = new Map<string, typeof result.files>();
        for (const f of result.files) byNode.set(f.nodeId, [...(byNode.get(f.nodeId) ?? []), f]);
        for (const [nodeId, files] of byNode) {
          const node = g.nodes.find((n) => n.id === nodeId);
          const exists = (node?.params.exists as ExistsPolicy | undefined) ?? "replace-own";
          const key = files[0].key ? `${files[0].key}:${exists}` : "";
          const mine = `${scope}:${nodeId}`;
          if (nodeId !== only && key && savedKeys.current.get(mine) === key) {
            for (const f of files) completed.add(f);
            unchanged += files.length;
            continue;
          }
          // A forced retry of the same cached result can also fail or be cancelled.
          savedKeys.current.delete(mine);
          let folder = node?.params.folder ? String(node.params.folder) : undefined;
          // A batch goes into one folder, asked for once, rather than a save dialog per file.
          if (!folder && files.length > 1 && bridge) {
            try {
              folder = (await bridge.chooseFolder()) ?? undefined;
            } catch (e) {
              saveError ||= (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
              continue;
            }
            if (!folder) continue;
          }
          // The files this Save node wrote before are the only ones it may replace.
          const next = saveBatch(folder, written.current.get(mine) ?? node?.params.lastSaved, used);
          let last = "";
          let keptHere = 0;
          const paths: string[] = [];
          for (const f of files) {
            // An image from a sub-folder of a Folder of files goes into the same sub-folder of the Save folder.
            const { sub, base } = splitSub(f.name);
            let r;
            try {
              r = await saveFile(base, f.mime, f.data, folder, { exists, ...next(f.name), sub: folder ? sub : undefined });
            } catch (e) {
              saveError ||= (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
              continue;
            }
            if (!r) continue;
            completed.add(f);
            last = r.path;
            if (r.kept) {
              kept++;
              keptHere++;
              continue;
            }
            used.add(r.path.replace(/\\/g, "/"));
            edited ||= !!r.edited;
            saved++;
            paths.push(r.path);
            const entryId = newId("o");
            if (!bridge && f.data.in === "memory") {
              rememberOutputBlob(entryId, new Blob([f.data.bytes as Uint8Array<ArrayBuffer>], { type: f.mime }));
            }
            setOutputs((o) => [{ id: entryId, name: r.path.split(/[\\/]/).pop() ?? f.name, bytes: f.size, savedTo: r.path, mime: f.mime }, ...o].slice(0, 30));
          }
          if (!last) continue;
          if (key && !result.error && paths.length + keptHere === files.length) savedKeys.current.set(mine, key);
          if (paths.length && folder) {
            written.current.set(mine, paths);
            rememberSaved(scope, nodeId, paths);
          }
          // The Save folder's name (a file may have gone into a sub-folder of it).
          const dir = (folder ? folder.replace(/[\\/]+$/, "").split(/[\\/]/).pop() : last.split(/[\\/]/).slice(-2, -1)[0]) || "the folder";
          const savedTo =
            paths.length + keptHere < files.length ? `${paths.length} of ${files.length} saved in ${dir}`
            : keptHere === files.length ? (files.length > 1 ? `Kept the ${files.length} files already in ${dir}` : `Kept ${last.split(/[\\/]/).pop()}, already there`)
            : files.length > 1 ? `${files.length - keptHere} files in ${dir}${keptHere ? `, kept ${keptHere}` : ""}`
            : last;
          setRuntimeOf(scope)((prev) => ({ ...prev, [nodeId]: { ...prev[nodeId], savedTo } }));
        }
        // Folder nodes with "Only new files" leave out what this Render saved (or found already saved) next time.
        // (After Cancel too: the files finished before it were saved; the worker leaves out the rest.)
        const folders = completedFolders(g, result, completed, (type) => !!REGISTRY.get(type)?.saves);
        if (folders.length) {
          for (const f of folders) await client.markDone(scope, f.nodeId, f.done).catch(() => undefined);
          client.preview(graphRef.current);
        }
        const count = (n: number) => `${n} file${n === 1 ? "" : "s"}`;
        // Cancelled part way through a batch: what was finished before it is saved all the same.
        if (result.error) return void (saved && flash(`${result.error}. The ${count(saved)} finished before it ${saved === 1 ? "is" : "are"} saved.`));
        if (saveError) return void flash(saved ? `Saved ${count(saved)}, but couldn't save everything: ${saveError}` : `Couldn't save: ${saveError}`);
        if (edited) return void flash(`Saved ${count(saved)}. Kept your edited version and numbered the new file.`);
        if (unchanged && !saved && !kept) flash("Nothing changed since the last save. Press Save on a Save node to write it again.");
        else if (unchanged || kept) {
          const rest = [kept && `kept ${count(kept)} that ${kept === 1 ? "was" : "were"} already there`, unchanged && `${unchanged} unchanged since the last save`].filter(Boolean).join(", ");
          flash(saved ? `Saved ${count(saved)}; ${rest}.` : `Nothing saved: ${rest}.`);
        }
      } finally {
        webcams.stopRecording();
        setRecording(false);
        setRendering(false);
        setRenderingIn(undefined);
        renderingRef.current = false;
      }
    },
    [activeId, client, flash, flow, graphRef, rememberSaved, setEdges, setNodes, setRuntimeOf, shapes, webcams],
  );
  const saveNode = useCallback((id: string) => void render(id), [render]);
  const runNode = useCallback((id: string) => void render(id, { save: false }), [render]);
  const renderRef = useRef(render);
  renderRef.current = render;

  return { render, renderRef, saveNode, runNode, rendering, renderingIn, recording, outputs, setOutputs, hasSave, stale };
}
