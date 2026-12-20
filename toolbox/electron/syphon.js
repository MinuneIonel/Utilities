// The main process's side of Syphon (macOS): starts the Syphon process when a graph first uses it
// and hands it each graph worker's port. Frames go straight between those two, never through here.
import { app, ipcMain, powerSaveBlocker, utilityProcess } from "electron";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const addon = () => (app.isPackaged ? path.join(process.resourcesPath, "syphon.node") : path.resolve(here, "../build/native/syphon.node"));

export function registerSyphon(getWindow) {
  let child;
  let awake;
  const available = process.platform === "darwin" && existsSync(addon());
  ipcMain.on("syphon-available", (e) => (e.returnValue = available));
  ipcMain.on("syphon-port", (e) => {
    const [port] = e.ports;
    if (!port || !available || e.sender !== getWindow()?.webContents) return port?.close();
    if (!child) {
      const host = utilityProcess.fork(path.join(here, "syphon-host.js"), [addon()], { serviceName: "Toolbox Syphon" });
      // The worker sees its port close, and asks for a new one if it still needs it.
      host.on("exit", () => child === host && (child = undefined));
      child = host;
    }
    try {
      child.postMessage(null, [port]);
    } catch {
      // It just died: the worker asks again once it sees its port close.
      child = undefined;
      port.close();
    }
  });
  // While live, Toolbox keeps its pace behind other windows (Resolume is usually in front) and isn't put to sleep.
  const watched = new WeakSet();
  const setLive = (on) => {
    if (on && awake === undefined) awake = powerSaveBlocker.start("prevent-app-suspension");
    if (!on && awake !== undefined) {
      powerSaveBlocker.stop(awake);
      awake = undefined;
    }
  };
  ipcMain.on("syphon-live", (e, on) => {
    if (e.sender !== getWindow()?.webContents) return;
    e.sender.setBackgroundThrottling(!on && process.env.TOOLBOX_HIDDEN !== "1");
    setLive(on);
    if (!on || watched.has(e.sender)) return;
    watched.add(e.sender);
    // A window that closes or reloads says nothing more; it starts over if it needs Syphon again.
    for (const gone of ["did-start-loading", "destroyed"]) e.sender.on(gone, () => setLive(false));
  });
}
