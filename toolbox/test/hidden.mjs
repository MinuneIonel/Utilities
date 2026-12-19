// Imported by the checks in test/e2e: Toolbox runs without showing a window, so they don't take over the
// screen. TOOLBOX_SHOW=1 shows it, to watch a check. On Linux they run on a screen of their own (xvfb).
if (process.env.TOOLBOX_SHOW !== "1" && process.platform !== "linux") process.env.TOOLBOX_HIDDEN = "1";
