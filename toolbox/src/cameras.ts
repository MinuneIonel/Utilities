// Which cameras and microphones the computer has: built in, USB, an iPhone nearby (Continuity Camera), virtual ones.
// The lists are the system's own. A Webcam node keeps its choices by name, so a graph finds it again
// after a restart, and on another computer.
export interface DeviceChoice {
  /** Changes between installs, so it's only used to open the device. */
  id: string;
  label: string;
}

export type DeviceKind = "camera" | "microphone";

/** The cameras or microphones by name: without the USB numbers Chromium adds, and numbered when two share a name. */
export function deviceChoices(devices: readonly { kind: string; deviceId: string; label: string }[], want: DeviceKind): DeviceChoice[] {
  const kind = want === "camera" ? "videoinput" : "audioinput";
  const seen = new Map<string, number>();
  const list: DeviceChoice[] = [];
  for (const d of devices) {
    // Names are empty in a browser tab until they have been allowed.
    const name = d.label.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)$/i, "").trim();
    // Chromium lists the system's default microphone a second time, under these ids.
    if (d.kind !== kind || !name || d.deviceId === "default" || d.deviceId === "communications") continue;
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    list.push({ id: d.deviceId, label: n > 1 ? `${name} (${n})` : name });
  }
  return list;
}

export async function listDevices(want: DeviceKind): Promise<DeviceChoice[]> {
  try {
    return deviceChoices(await navigator.mediaDevices.enumerateDevices(), want);
  } catch {
    return [];
  }
}

const watchers = new Set<() => void>();
let listening = false;
/** Calls back when a camera or microphone comes or goes, or when the names may have become readable. Returns how to stop. */
export function watchDevices(changed: () => void): () => void {
  watchers.add(changed);
  if (!listening) {
    listening = true;
    navigator.mediaDevices?.addEventListener("devicechange", devicesChanged);
  }
  return () => void watchers.delete(changed);
}
export const devicesChanged = () => watchers.forEach((w) => w());
