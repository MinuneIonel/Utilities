// Menu bar / system tray icon with macOS drag-and-drop file routing and quick-launch toggle.
import { Menu, Tray, nativeImage } from "electron";
import { existsSync } from "node:fs";

/**
 * Creates the system tray icon if supported by the current desktop environment.
 * Gracefully returns null on headless Linux / CI environments without a tray host.
 */
export function createTray({ iconPath, onShow, onDropFiles, getPrefs, getRecentTools, onOpenTool, onToggleShortcut, onQuit }) {
  try {
    const img = existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
    if (process.platform === "darwin" && !img.isEmpty()) img.setTemplateImage(true);
    const tray = new Tray(img);
    tray.setToolTip("Toolbox — Drop files here");

    const refreshMenu = () => {
      const prefs = getPrefs();
      const recent = (getRecentTools?.() ?? []).slice(0, 5);
      const shortcutLabel = process.platform === "darwin" ? "⌘⇧Space" : "Ctrl+Shift+Space";
      const recentItems = recent.length
        ? [
            { type: "separator" },
            { label: "Recent tools", enabled: false },
            ...recent.map((t) => ({ label: String(t.title).replace(/&/g, "&&"), click: () => onOpenTool?.(t.id) })),
          ]
        : [];
      const menu = Menu.buildFromTemplate([
        { label: "Show Toolbox", click: onShow },
        ...recentItems,
        { type: "separator" },
        {
          label: `Quick-Launch Shortcut (${shortcutLabel})`,
          type: "checkbox",
          checked: Boolean(prefs.quickLaunchShortcut),
          click: onToggleShortcut,
        },
        { type: "separator" },
        { label: "Quit Toolbox", click: onQuit },
      ]);
      tray.setContextMenu(menu);
    };

    refreshMenu();
    tray.on("double-click", onShow);
    if (process.platform === "darwin") {
      tray.on("drop-files", (_e, files) => {
        if (Array.isArray(files) && files.length) onDropFiles(files);
      });
    }

    return {
      refreshMenu,
      destroy() {
        try {
          tray.destroy();
        } catch {
          /* ignore */
        }
      },
    };
  } catch {
    return null;
  }
}
