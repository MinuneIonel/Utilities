// Exposes the few native abilities the UI needs, as window.toolbox (see src/platform.ts).
const { contextBridge, ipcRenderer, webUtils } = require("electron");

// A port can't go through contextBridge: the page posts it here, and it goes on to the Syphon process.
window.addEventListener("message", (e) => {
  if (e.source === window && e.data === "toolbox-syphon-port" && e.ports.length) ipcRenderer.postMessage("syphon-port", null, [...e.ports]);
});

contextBridge.exposeInMainWorld("toolbox", {
  /** Whether this Toolbox can send and receive Syphon (a Mac, with the add-on). */
  syphon: ipcRenderer.sendSync("syphon-available") === true,
  syphonLive: (on) => ipcRenderer.send("syphon-live", !!on),
  saveFile: (name, data, folder, opts) => ipcRenderer.invoke("save-file", name, data, folder, opts),
  scratchOpen: (id, name) => ipcRenderer.invoke("scratch-open", id, name),
  scratchWrite: (id, chunk, position) => ipcRenderer.invoke("scratch-write", id, chunk, position),
  scratchClose: (id) => ipcRenderer.invoke("scratch-close", id),
  scratchDelete: (paths) => ipcRenderer.invoke("scratch-delete", paths),
  chooseFolder: () => ipcRenderer.invoke("choose-folder"),
  defaultFolder: () => ipcRenderer.invoke("default-folder"),
  chooseInputFolder: () => ipcRenderer.invoke("choose-input-folder"),
  listFolder: (req) => ipcRenderer.invoke("list-folder", req),
  folderRunsGet: (key) => ipcRenderer.invoke("folder-runs-get", key),
  folderRunsAdd: (key, done) => ipcRenderer.invoke("folder-runs-add", key, done),
  folderRunsClear: (key) => ipcRenderer.invoke("folder-runs-clear", key),
  openGraph: () => ipcRenderer.invoke("open-graph"),
  saveGraph: (text, suggestedName) => ipcRenderer.invoke("save-graph", text, suggestedName),
  saveGraphTo: (p, text) => ipcRenderer.invoke("save-graph-to", p, text),
  /** Graph files opened from Open Recent or the system; the main process holds them until this is called. */
  onOpenFile: (handler) => {
    ipcRenderer.on("open-file", (_e, file) => handler(file));
    void ipcRenderer.invoke("open-file-ready");
  },
  /** Media files or folders dropped on the Dock/menu bar icon or opened via Finder/Explorer. */
  onOpenMediaFiles: (handler) => {
    const fn = (_e, payload) => handler(payload);
    ipcRenderer.on("open-media-files", fn);
    void ipcRenderer.invoke("open-media-ready");
    return () => ipcRenderer.removeListener("open-media-files", fn);
  },
  getPrefs: () => ipcRenderer.invoke("get-prefs"),
  setPrefs: (patch) => ipcRenderer.invoke("set-prefs", patch),
  setRecentTools: (tools) => ipcRenderer.send("set-recent-tools", tools),
  onOpenTool: (handler) => {
    const fn = (_e, id) => handler(id);
    ipcRenderer.on("open-tool", fn);
    return () => ipcRenderer.removeListener("open-tool", fn);
  },
  ask: (message, detail, buttons) => ipcRenderer.invoke("ask", message, detail, buttons),
  reveal: (p) => ipcRenderer.invoke("reveal", p),
  openPath: (p) => ipcRenderer.invoke("open-path", p),
  copyOutput: (p) => ipcRenderer.invoke("copy-output", p),
  startDrag: (p) => ipcRenderer.send("start-drag", p),
  editText: (command) => ipcRenderer.invoke("edit-text", command),
  checkUpdate: (strict) => ipcRenderer.invoke("check-update", strict),
  downloadUpdate: () => ipcRenderer.invoke("update-download"),
  installUpdate: () => ipcRenderer.invoke("update-install"),
  onUpdateProgress: (handler) => {
    const fn = (_e, fraction) => handler(fraction);
    ipcRenderer.on("update-progress", fn);
    return () => ipcRenderer.removeListener("update-progress", fn);
  },
  /** Where a dropped or chosen file is on disk ("" for files that aren't). */
  pathForFile: (file) => {
    let p = "";
    try {
      p = webUtils.getPathForFile(file);
    } catch {
      return "";
    }
    // Only a real drop or file dialog makes a File, so this is the person giving Toolbox the file.
    if (p) ipcRenderer.send("local-allow", p);
    return p;
  },
  adoptAutosave: (texts) => ipcRenderer.invoke("adopt-autosave", texts),
  onMenu: (handler) => {
    const fn = (_e, command) => handler(command);
    ipcRenderer.on("menu", fn);
    return () => ipcRenderer.removeListener("menu", fn);
  },
  toolsInfo: () => ipcRenderer.invoke("tools-info"),
  runTool: (id, tool, args, files, opts) => ipcRenderer.invoke("tool-run", id, tool, args, files, opts),
  openTool: (id, tool, args, files, opts) => ipcRenderer.invoke("tool-open", id, tool, args, files, opts),
  writeTool: (id, bytes) => ipcRenderer.invoke("tool-write", id, bytes),
  endTool: (id) => ipcRenderer.invoke("tool-end", id),
  cancelTool: (id) => ipcRenderer.invoke("tool-cancel", id),
  getModel: (id, file) => ipcRenderer.invoke("model-get", id, file),
  onToolProgress: (handler) => {
    const fn = (_e, id, fraction, label) => handler(id, fraction, label);
    ipcRenderer.on("tool-progress", fn);
    return () => ipcRenderer.removeListener("tool-progress", fn);
  },
  /** A run from the command line: the window says it's ready, and the main process sends the graph. */
  onHeadlessRun: (handler) => {
    ipcRenderer.once("headless-run", (_e, req) => handler(req));
    ipcRenderer.send("headless-ready");
  },
  headlessLog: (line) => ipcRenderer.send("headless-log", line),
  headlessDone: (result) => ipcRenderer.send("headless-done", result),
});
