// Which cameras the computer has: built in, USB, an iPhone nearby (Continuity Camera), virtual ones.
// The list is the system's own. A Webcam node keeps its camera by name, so a graph finds it again
// after a restart, and on another computer.
export interface CameraChoice {
  /** Changes between installs, so it's only used to open the camera. */
  id: string;
  label: string;
}

/** The video inputs by name: without the USB numbers Chromium adds, and numbered when two share a name. */
export function cameraChoices(devices: readonly { kind: string; deviceId: string; label: string }[]): CameraChoice[] {
  const seen = new Map<string, number>();
  const list: CameraChoice[] = [];
  for (const d of devices) {
    // Names are empty in a browser tab until the camera has been allowed.
    const name = d.label.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)$/i, "").trim();
    if (d.kind !== "videoinput" || !name) continue;
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    list.push({ id: d.deviceId, label: n > 1 ? `${name} (${n})` : name });
  }
  return list;
}

export async function listCameras(): Promise<CameraChoice[]> {
  try {
    return cameraChoices(await navigator.mediaDevices.enumerateDevices());
  } catch {
    return [];
  }
}

const watchers = new Set<() => void>();
let listening = false;
/** Calls back when a camera comes or goes, or when the names may have become readable. Returns how to stop. */
export function watchCameras(changed: () => void): () => void {
  watchers.add(changed);
  if (!listening) {
    listening = true;
    navigator.mediaDevices?.addEventListener("devicechange", camerasChanged);
  }
  return () => void watchers.delete(changed);
}
export const camerasChanged = () => watchers.forEach((w) => w());
