// Simple view's state: the workflow picked on Simple home, as its own small graph (apart from the
// graph canvas and its autosave), run by its own worker through the same hooks the canvas uses.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Edge } from "@xyflow/react";
import { attachFixedFiles, loadFixedFiles } from "../custom-workflows";
import type { DroppedPayload } from "../drop-match";
import { legacyIdsFor, newId, resolveWorkflowId, WORKFLOWS, type Workflow } from "../graphs";
import { REGISTRY } from "../nodes";
import { doneKey } from "../folder-input";
import { bridge, isDesktop } from "../platform";
import type { Graph, Params } from "../runtime/types";
import {
  availableInputModes,
  inputProblem,
  previewNode,
  readSettings,
  settingsKey,
  settingsOf,
  settingsPatches,
  type InputKind,
  type InputMode,
  type SimpleSettings,
} from "../simple-form";
import type { ToolFlowNode } from "../ui/context";
import { toFlow, type Flash } from "./flow";
import { moveItem } from "../pdf-pages-math";
import { useAssets } from "./useAssets";
import { usePlayback } from "./usePlayback";
import { useRender } from "./useRender";
import { useRuntime } from "./useRuntime";
import { useTimeline } from "./useTimeline";

/** A file the form was given, so "Open as graph" can hand it to the canvas's worker. */
export interface GivenFile {
  id: string;
  blob: Blob;
  path?: string;
}

/** Simple view has no undo: its changes go straight in. */
const noHistory = (change: () => void) => change();
/** Simple view always has its Save node, so Render never looks for a selected node. */
const noFlow = { getNodes: () => [] as ToolFlowNode[] };
/** Simple view's one graph, in the terms the canvas's hooks use for tabs (its worker is its own anyway). */
const SCOPE = "simple";
const ONLY = [SCOPE];

const storage = (): Storage | undefined => {
  try {
    return localStorage;
  } catch {
    return undefined;
  }
};

/** Reads saved settings for a workflow, falling back to legacy alias keys if present. */
function loadSavedSettings(workflowId: string): SimpleSettings {
  const s = storage();
  if (!s) return { fields: {} };
  const direct = s.getItem(settingsKey(workflowId));
  if (direct) return readSettings(direct);
  for (const oldId of legacyIdsFor(workflowId)) {
    const legacy = s.getItem(settingsKey(oldId));
    if (legacy) return readSettings(legacy);
  }
  return { fields: {} };
}

/** Applies a chosen input variant (`file` / `files` / `folder`) to a freshly built graph. */
function applyInputVariant(w: Workflow, g: Graph, mode: InputKind): InputKind {
  const baseKind = w.form.input.kind;
  const idx = w.form.input.node;
  const input = g.nodes[idx];
  const save = g.nodes.find((n) => REGISTRY.get(n.type)?.saves);
  if (!input || mode === baseKind) {
    if (save) save.params = { ...save.params, exists: baseKind === "folder" ? "skip" : "number", folder: "" };
    return baseKind;
  }
  const variant = (mode === "file" || mode === "files" || mode === "folder") ? w.form.input.variants?.[mode] : undefined;
  const def = variant ? REGISTRY.get(variant.type) : undefined;
  if (!variant || !def) {
    if (save) save.params = { ...save.params, exists: baseKind === "folder" ? "skip" : "number", folder: "" };
    return baseKind;
  }
  input.type = variant.type;
  input.params = { ...def.defaults(), ...variant.params };
  const outKey = def.outputs[0]?.key;
  if (outKey) {
    for (const e of g.edges) if (e.source === input.id) e.sourceHandle = outKey;
  }
  if (save) {
    save.params = {
      ...save.params,
      exists: mode === "folder" ? "skip" : "number",
      folder: "",
      ...(variant.saveName !== undefined ? { name: variant.saveName } : {}),
    };
  }
  return mode;
}

export function useSimple(flash: Flash, active: boolean, workflows: Workflow[] = WORKFLOWS, onOpened?: (id: string) => void) {
  const [workflow, setWorkflow] = useState<Workflow | undefined>();
  const [inputMode, setInputModeState] = useState<InputKind>("file");
  const [nodes, setNodes] = useState<ToolFlowNode[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  /** The typed link: it only goes into the Download node when the button is pressed, so typing never starts a download. */
  const [link, setLink] = useState("");
  /** The folder picked for this workflow, if any; otherwise files go to the default folder. */
  const [picked, setPicked] = useState<string | undefined>();
  const [defaultFolder, setDefaultFolder] = useState<string | undefined>();
  /** True once the button was pressed for what's on the form now, so the saved files show. */
  const [ran, setRan] = useState(false);
  /** Total byte size of the input file(s) currently loaded, for before/after size delta badges. */
  const [inputBytes, setInputBytes] = useState(0);
  /** Reactive list of files loaded into the active input node (for visual widgets like PdfPagesPicker). */
  const [givenFiles, setGivenFiles] = useState<File[]>([]);

  const { runtime, setRuntime, setRuntimeOf, client, graph, graphRef, shapes, webcams, runKey } = useRuntime(nodes, edges, flash, SCOPE, ONLY, active);
  const clearRuntime = useCallback(() => {
    setRuntime((prev) => {
      for (const r of Object.values(prev)) r?.bitmap?.close();
      return {};
    });
  }, [setRuntime]);
  const docs = useMemo(
    () => ({
      activeId: SCOPE,
      patchDoc: (_id: string, change: (ns: ToolFlowNode[]) => ToolFlowNode[]) => setNodes(change),
      allTexts: () => [],
    }),
    [],
  );
  const { setParams, setNodeFile, setNodeFiles } = useAssets({ client, setNodes, withoutHistory: noHistory, graphRef, docs, lastSession: false });
  const r = useRender({ flow: noFlow, client, webcams, graphRef, shapes, nodes, runtime, setNodes, setEdges, setRuntimeOf, flash, withoutHistory: noHistory, docs, outputsStore: null });

  useEffect(() => {
    void bridge?.defaultFolder().then(setDefaultFolder, () => undefined);
  }, []);

  const form = workflow?.form;
  const idAt = useCallback((i: number | undefined) => (i === undefined ? undefined : nodes[i]?.id), [nodes]);
  const inputId = idAt(form?.input.node);
  const saveId = nodes.find((n) => REGISTRY.get(n.data.type)?.saves)?.id;
  const types = useMemo(() => nodes.map((n) => n.data.type), [nodes]);
  const previewId = form ? idAt(previewNode(form, types, (t) => REGISTRY.get(t))) : undefined;
  const folder = picked ?? defaultFolder;

  /** The files given to each input node, in the order of its asset ids. */
  const given = useRef(new Map<string, File[]>());

  const remember = useCallback(
    (w: Workflow, list: ToolFlowNode[], folderPicked: string | undefined, mode: InputKind) => {
      try {
        const settings = settingsOf(w.form, (i) => list[i]?.data.params, folderPicked, mode,
          (i, key) => REGISTRY.get(list[i]?.data.type)?.params.find((d) => d.key === key));
        storage()?.setItem(settingsKey(w.id), JSON.stringify(settings));
      } catch {
        /* storage full or unavailable: the settings last until the app closes */
      }
    },
    [],
  );

  /** Switches a unified workflow between `file`, `files`, and `folder` without losing field settings. */
  const setInputMode = useCallback(
    (nextMode: InputMode) => {
      if (!workflow || !form) return;
      const modes = availableInputModes(form, isDesktop);
      if (!modes.includes(nextMode) || nextMode === inputMode) return;
      const base = workflow.build();
      const baseInput = base.nodes[form.input.node];
      const baseSave = base.nodes.find((n) => REGISTRY.get(n.type)?.saves);
      const variant = nextMode === form.input.kind ? undefined : form.input.variants?.[nextMode];
      const nextType = variant?.type ?? baseInput?.type;
      const nextDef = nextType ? REGISTRY.get(nextType) : undefined;
      if (!nextType || !nextDef) return;
      const saved = loadSavedSettings(workflow.id);
      const nextParams: Params = {
        ...nextDef.defaults(),
        ...(nextMode === form.input.kind ? baseInput?.params : variant?.params),
        ...(nextMode === "folder" && saved.input ? { folder: saved.input } : {}),
      };
      const outKey = nextDef.outputs[0]?.key;
      const targetInputId = nodes[form.input.node]?.id;
      setNodes((ns) =>
        ns.map((n, i) => {
          if (i === form.input.node) return { ...n, data: { ...n.data, type: nextType, params: nextParams } };
          if (REGISTRY.get(n.data.type)?.saves) {
            return {
              ...n,
              data: {
                ...n.data,
                params: {
                  ...n.data.params,
                  exists: nextMode === "folder" ? "skip" : "number",
                  name: variant?.saveName !== undefined ? variant.saveName : (baseSave?.params.name ?? ""),
                },
              },
            };
          }
          return n;
        }),
      );
      if (outKey && targetInputId) {
        setEdges((es) => es.map((e) => (e.source === targetInputId ? { ...e, sourceHandle: outKey } : e)));
      }
      if (targetInputId) given.current.delete(targetInputId);
      setGivenFiles([]);
      setInputBytes(0);
      setInputModeState(nextMode);
      setRan(false);
    },
    [form, inputMode, nodes, workflow],
  );

  const opening = useRef(0);
  const openWithPayload = useCallback(
    async (rawId: string, payload?: DroppedPayload, explicitMode?: InputMode) => {
      const resolved = resolveWorkflowId(rawId);
      const w = workflows.find((x) => x.id === resolved.id);
      if (!w) return;
      const request = ++opening.current;
      const fixed = w.fileKey ? await loadFixedFiles(w.fileKey).catch(() => null) : [];
      if (request !== opening.current) return;
      if (!fixed) return flash("Could not load this tool’s files. Pin it again.");
      const g = w.build();
      const saved = loadSavedSettings(w.id);
      const modes = availableInputModes(w.form, isDesktop);

      // Pick the best input mode for any pre-loaded payload or legacy alias.
      let desired: InputKind = explicitMode ?? resolved.mode ?? w.form.input.kind;
      if (payload?.kind === "folder" && modes.includes("folder")) desired = "folder";
      else if (payload?.kind === "files") {
        if (payload.files.length > 1 && modes.includes("files")) desired = "files";
        else if (payload.files.length === 1 && modes.includes("file")) desired = "file";
        else if (modes.includes("files")) desired = "files";
      }
      if (desired === "folder" && !isDesktop) desired = w.form.input.kind;

      const actualMode = applyInputVariant(w, g, desired);
      const patches = settingsPatches(w.form, saved, (i, key) => REGISTRY.get(g.nodes[i]?.type ?? "")?.params.find((d) => d.key === key));
      g.nodes.forEach((n, i) => {
        n.params = { ...n.params, ...patches.get(i) };
      });
      const input = g.nodes[w.form.input.node];
      if (input && actualMode === "folder" && saved.input) input.params = { ...input.params, folder: saved.input };
      if (input && actualMode === "text") input.params = { ...input.params, text: "" };
      if (input && actualMode === "link") input.params = { ...input.params, url: "" };

      let initialLink = "";
      let initialBytes = 0;
      let initialFiles: File[] = [];
      given.current.clear();
      attachFixedFiles(g, fixed, (file, nodeId) => {
        const id = newId("a");
        client.addAsset(id, file);
        const list = given.current.get(nodeId) ?? [];
        list.push(file);
        given.current.set(nodeId, list);
        return id;
      });
      if (payload && input) {
        if (payload.kind === "link") {
          if (actualMode === "link") initialLink = payload.url;
          else if (actualMode === "text") input.params = { ...input.params, text: payload.url };
        } else if (payload.kind === "text" && actualMode === "text") {
          input.params = { ...input.params, text: payload.text };
        } else if (payload.kind === "folder" && actualMode === "folder") {
          input.params = { ...input.params, folder: payload.path };
        } else if (payload.kind === "files" && payload.files.length > 0) {
          if (actualMode === "file") {
            const file = payload.files[0];
            initialBytes = file.size || 0;
            initialFiles = [file];
            const assetId = newId("a");
            const path = bridge?.pathForFile(file) ?? "";
            client.addAsset(assetId, file, path);
            input.params = { ...input.params, assetId, name: file.name, path };
            given.current.set(input.id, [file]);
          } else if (actualMode === "files") {
            const files = payload.files;
            initialBytes = files.reduce((sum, f) => sum + (f.size || 0), 0);
            initialFiles = files;
            const assetIds = files.map((f) => {
              const id = newId("a");
              client.addAsset(id, f, bridge?.pathForFile(f));
              return id;
            });
            const paths = files.map((f) => bridge?.pathForFile(f) ?? "");
            input.params = {
              ...input.params,
              assetIds,
              paths,
              names: files.map((f) => f.name),
              name: files.length === 1 ? files[0].name : `${files.length} files`,
            };
            given.current.set(input.id, files);
          } else if (actualMode === "text" && payload.mediaKind === "text") {
            void payload.files[0].text().then((txt) => setParams(input.id, { text: txt }), () => undefined);
          }
        }
      }

      const f = toFlow(g);
      clearRuntime();
      setNodes(f.nodes);
      setEdges(f.edges);
      setWorkflow(w);
      setInputModeState(actualMode);
      setLink(initialLink);
      setInputBytes(initialBytes);
      setGivenFiles(initialFiles);
      setPicked(saved.folder);
      setRan(false);
      r.setOutputs([]);
      onOpened?.(w.id);
    },
    [clearRuntime, client, flash, onOpened, r, setParams, workflows],
  );

  const open = useCallback((id: string) => openWithPayload(id), [openWithPayload]);

  const close = useCallback(() => {
    opening.current++;
    if (r.recording) {
      client.stopRecording();
      webcams.stopRecording();
    } else if (r.rendering) client.cancelRender();
    given.current.clear();
    setWorkflow(undefined);
    setNodes([]);
    setEdges([]);
    clearRuntime();
    setLink("");
    setInputBytes(0);
    setGivenFiles([]);
    setRan(false);
  }, [clearRuntime, client, r.recording, r.rendering, webcams]);

  // A form that uses the camera lets go of it when Graph view takes over.
  useEffect(() => {
    if (!active && form?.input.kind === "camera") close();
  }, [active, close, form]);

  // The Save node writes to the folder on the form (desktop app); a browser tab downloads instead.
  useEffect(() => {
    if (!saveId || !folder) return;
    const n = nodes.find((x) => x.id === saveId);
    if (n && n.data.params.folder !== folder) setParams(saveId, { folder });
  }, [folder, nodes, saveId, setParams]);

  const setField = useCallback(
    (node: number, param: string, value: unknown) => {
      const id = nodes[node]?.id;
      if (!id || !workflow) return;
      setParams(id, { [param]: value });
      setRan(false);
      remember(
        workflow,
        nodes.map((n, i) => (i === node ? { ...n, data: { ...n.data, params: { ...n.data.params, [param]: value } } } : n)),
        picked,
        inputMode,
      );
    },
    [inputMode, nodes, picked, remember, setParams, workflow],
  );

  const setInputParam = useCallback(
    (param: string, value: unknown) => {
      if (!inputId) return;
      setParams(inputId, { [param]: value });
      setRan(false);
    },
    [inputId, setParams],
  );

  const giveFiles = useCallback(
    (files: File[]) => {
      if (!inputId || !form || !files.length) return;
      const modes = availableInputModes(form, isDesktop);
      let targetMode: InputKind = inputMode;
      if (files.length > 1 && inputMode === "file" && modes.includes("files")) {
        setInputMode("files");
        targetMode = "files";
      } else if (files.length === 1 && inputMode === "files" && form.input.kind === "file") {
        setInputMode("file");
        targetMode = "file";
      }
      if (targetMode === "file") {
        given.current.set(inputId, [files[0]]);
        setGivenFiles([files[0]]);
        setInputBytes(files[0].size || 0);
        setNodeFile(inputId, files[0]);
      } else if (targetMode === "files") {
        given.current.set(inputId, files);
        setGivenFiles(files);
        setInputBytes(files.reduce((sum, f) => sum + (f.size || 0), 0));
        setNodeFiles(inputId, files);
      }
      setRan(false);
    },
    [form, inputId, inputMode, setInputMode, setNodeFile, setNodeFiles],
  );

  /** Reorders files in a multi-file input (e.g. Merge PDFs). */
  const reorderInputFiles = useCallback(
    (from: number, to: number) => {
      if (!inputId || inputMode !== "files") return;
      const cur = given.current.get(inputId) ?? [];
      if (from === to || from < 0 || to < 0 || from >= cur.length || to >= cur.length) return;
      const nextFiles = moveItem(cur, from, to);
      given.current.set(inputId, nextFiles);
      setGivenFiles(nextFiles);
      setNodes((ns) =>
        ns.map((n) => {
          if (n.id !== inputId) return n;
          const p = n.data.params;
          const ids = Array.isArray(p.assetIds) ? moveItem(p.assetIds as string[], from, to) : [];
          const names = Array.isArray(p.names) ? moveItem(p.names as string[], from, to) : [];
          const paths = Array.isArray(p.paths) ? moveItem(p.paths as string[], from, to) : [];
          return { ...n, data: { ...n.data, params: { ...p, assetIds: ids, names, paths } } };
        }),
      );
      setRan(false);
    },
    [inputId, inputMode],
  );

  /** Removes a file from a multi-file input (e.g. Merge PDFs). */
  const removeInputFile = useCallback(
    (index: number) => {
      if (!inputId || inputMode !== "files") return;
      const cur = given.current.get(inputId) ?? [];
      if (index < 0 || index >= cur.length) return;
      const nextFiles = cur.filter((_, i) => i !== index);
      given.current.set(inputId, nextFiles);
      setGivenFiles(nextFiles);
      setInputBytes(nextFiles.reduce((sum, f) => sum + (f.size || 0), 0));
      setNodes((ns) =>
        ns.map((n) => {
          if (n.id !== inputId) return n;
          const p = n.data.params;
          const ids = Array.isArray(p.assetIds) ? (p.assetIds as string[]).filter((_, i) => i !== index) : [];
          const names = Array.isArray(p.names) ? (p.names as string[]).filter((_, i) => i !== index) : [];
          const paths = Array.isArray(p.paths) ? (p.paths as string[]).filter((_, i) => i !== index) : [];
          return {
            ...n,
            data: {
              ...n.data,
              params: {
                ...p,
                assetIds: ids,
                names,
                paths,
                name: nextFiles.length === 1 ? nextFiles[0].name : nextFiles.length ? `${nextFiles.length} files` : "",
              },
            },
          };
        }),
      );
      setRan(false);
    },
    [inputId, inputMode],
  );

  const setText = useCallback(
    (text: string) => {
      if (!inputId) return;
      setParams(inputId, { text });
      setRan(false);
    },
    [inputId, setParams],
  );

  // What a folder workflow did is kept per workflow: its graph is made afresh each time it opens.
  client.doneKeyOf = () => doneKey("simple", workflow?.id ?? "");

  /** A folder workflow's folder, chosen in the system's dialog (which lets Toolbox read it). */
  const chooseInput = useCallback(async () => {
    const f = await bridge?.chooseInputFolder();
    if (!f || !inputId || !workflow || !form) return;
    setParams(inputId, { folder: f });
    setRan(false);
    remember(
      workflow,
      nodes.map((n, i) => (i === form.input.node ? { ...n, data: { ...n.data, params: { ...n.data.params, folder: f } } } : n)),
      picked,
      inputMode,
    );
  }, [form, inputId, inputMode, nodes, picked, remember, setParams, workflow]);

  /** Every photo in the folder counts as new again. */
  const forgetDone = useCallback(async () => {
    if (!inputId) return;
    await client.forgetDone(SCOPE, inputId);
    client.preview(graphRef.current);
  }, [client, graphRef, inputId]);

  const chooseFolder = useCallback(async () => {
    const f = await bridge?.chooseFolder();
    if (!f || !workflow) return;
    setPicked(f);
    remember(workflow, nodes, f, inputMode);
  }, [inputMode, nodes, remember, workflow]);

  const inputParams = nodes.find((n) => n.id === inputId)?.data.params;
  const usesText = !form || inputMode !== "text" || types[form.input.node] !== "input.qr" || inputParams?.content === "text";
  const missing = form && usesText ? inputProblem(inputMode, inputParams, link) : undefined;

  // Visual Timeline & Playback: dormant (`enabled: false`) unless this workflow has a temporal node with loaded input.
  const timelineNodeId = useMemo(() => {
    for (let i = nodes.length - 1; i >= 0; i--) {
      if (REGISTRY.get(nodes[i].data.type)?.timeline) return nodes[i].id;
    }
    return undefined;
  }, [nodes]);
  const timelineEnabled = Boolean(active && workflow && timelineNodeId && !missing);
  const timeline = useTimeline({
    client,
    graph,
    runKey,
    nodes,
    selectedId: timelineNodeId,
    shownId: previewId,
    runtime,
    enabled: timelineEnabled,
  });
  const noopShow = useCallback(() => undefined, []);
  const playback = usePlayback({
    client,
    graphRef,
    runKey,
    shapes,
    shownId: timelineEnabled ? previewId : undefined,
    shownBitmap: previewId ? runtime[previewId]?.bitmap : undefined,
    scrubbed: timeline.source,
    setParams,
    withoutHistory: noHistory,
    show: noopShow,
    flash,
    active: timelineEnabled,
  });

  const run = useCallback(async () => {
    if (!form || !saveId || r.rendering) return;
    if (missing) return flash(missing);
    // The link goes in now, just before running, so typing it never started a download.
    if (inputMode === "link" && inputId) flushSync(() => setParams(inputId, { url: link.trim() }));
    r.setOutputs([]);
    setRan(true);
    await r.renderRef.current(saveId);
    // Out again, so changing a setting afterwards doesn't download it again in the background.
    if (inputMode === "link" && inputId) setParams(inputId, { url: "" });
  }, [flash, form, inputId, inputMode, link, missing, r, saveId, setParams]);

  const stop = useCallback(() => {
    if (r.recording) {
      client.stopRecording();
      webcams.stopRecording();
    } else client.cancelRender();
  }, [client, r.recording, webcams]);

  /** The form's graph as it stands, with the typed link, and the files it was given. */
  const forGraph = useCallback((): { graph: Graph; files: GivenFile[] } => {
    const g = graphRef.current;
    const files: GivenFile[] = [];
    const outNodes = g.nodes.map((n) => {
      let params: Params = n.params;
      if (n.id === inputId && inputMode === "link") params = { ...params, url: link.trim() };
      const list = given.current.get(n.id) ?? [];
      const ids = n.params.assetIds ? (n.params.assetIds as string[]) : n.params.assetId ? [String(n.params.assetId)] : [];
      ids.forEach((id, i) => list[i] && files.push({ id, blob: list[i], path: bridge?.pathForFile(list[i]) || undefined }));
      return { ...n, params };
    });
    return { graph: { ...g, nodes: outNodes }, files };
  }, [graphRef, inputId, inputMode, link]);

  return {
    workflow,
    form,
    inputMode,
    setInputMode,
    nodes,
    edges,
    runtime,
    open,
    openWithPayload,
    close,
    setField,
    setInputParam,
    giveFiles,
    setText,
    link,
    setLink,
    folder,
    chooseFolder,
    chooseInput,
    forgetDone,
    inputId,
    inputParams,
    usesText,
    inputBytes,
    givenFiles,
    reorderInputFiles,
    removeInputFile,
    missing,
    previewId,
    setParams,
    timeline,
    playback,
    client,
    graphRef,
    shapes,
    flash,
    run,
    stop,
    ran,
    rendering: r.rendering,
    recording: r.recording,
    outputs: r.outputs,
    forGraph,
  };
}
