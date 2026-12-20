// The window's side of Webcam nodes: cameras only exist here, so frames are
// captured in the window and posted to the graph worker.
import { devicesChanged, listDevices, watchDevices } from "../cameras";
import type { Graph } from "../runtime/types";
import type { RuntimeClient } from "../runtime/client";

export interface CamSpec {
  id: string;
  /** The camera's name; "" for the first one. */
  camera: string;
  width: number;
  height: number;
  mirror: boolean;
  /** Record the microphone too. */
  sound: boolean;
  /** The microphone's name; "" for the system's default. */
  mic: string;
}

interface Cam {
  spec: CamSpec;
  stream?: MediaStream;
  video: HTMLVideoElement;
  last: number;
  stopped: boolean;
  /** It couldn't open, or was unplugged: tried again when a camera is connected. */
  failed?: boolean;
  /** The chosen microphone went away while the picture was in use, so the picture carried on alone. */
  micLost?: boolean;
  recorder?: MediaRecorder;
}

/** Live preview runs at most this often per camera. */
const PREVIEW_INTERVAL = 66;

export class Webcams {
  private cams = new Map<string, Cam>();
  /** While recording, every frame goes to the worker at full size. */
  private recording = false;
  /** While a Syphon Out sends, every frame goes too; previews still come at their own pace. */
  live = false;

  constructor(
    private client: RuntimeClient,
    private graph: () => Graph,
    private onError: (id: string, message: string) => void,
  ) {
    this.unwatch = watchDevices(async () => {
      const mics = [...this.cams.values()].some((c) => c.micLost) ? (await listDevices("microphone")).map((m) => m.label) : [];
      for (const cam of [...this.cams.values()]) {
        if (!cam.failed && !(cam.micLost && !this.recording && mics.includes(cam.spec.mic))) continue;
        this.close(cam.spec.id);
        this.open(cam.spec);
      }
    });
  }

  private unwatch: () => void;

  /** Opens cameras for new Webcam nodes and closes the ones whose nodes are gone. */
  sync(specs: CamSpec[]) {
    const want = new Map(specs.map((s) => [s.id, s]));
    for (const [id, cam] of this.cams) {
      const s = want.get(id);
      if (!s || s.camera !== cam.spec.camera || s.width !== cam.spec.width || s.height !== cam.spec.height || s.sound !== cam.spec.sound || s.mic !== cam.spec.mic) this.close(id);
      else cam.spec = s;
    }
    for (const s of specs) if (!this.cams.has(s.id)) this.open(s);
  }

  private open(spec: CamSpec) {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    const cam: Cam = { spec, video, last: 0, stopped: false };
    this.cams.set(spec.id, cam);
    const size = { width: { ideal: spec.width }, height: { ideal: spec.height } };
    // No microphone (or it was refused) still leaves the camera working, just silent.
    const media = navigator.mediaDevices;
    // Never another device in place of the chosen one: that could show or record someone who didn't expect it.
    const find = async (kind: "camera" | "microphone", name: string) => {
      const found = (await listDevices(kind)).find((c) => c.label === name);
      if (!found) throw new Error(`${name} isn't connected`);
      return { deviceId: { exact: found.id } };
    };
    const start = async () => {
      let wanted: MediaTrackConstraints = size;
      if (spec.camera) wanted = { ...size, ...(await find("camera", spec.camera)) };
      const audio = spec.sound && (spec.mic ? await find("microphone", spec.mic) : true);
      if (cam.stopped) return undefined;
      if (!audio) return media.getUserMedia({ video: wanted });
      try {
        return await media.getUserMedia({ video: wanted, audio });
      } catch {
        const silent = await media.getUserMedia({ video: wanted });
        if (!spec.mic) return silent;
        // A microphone chosen by name is wanted: say so now, not after a recording without sound.
        silent.getTracks().forEach((t) => t.stop());
        throw new Error(`${spec.mic} couldn't be opened`);
      }
    };
    start()
      .then(async (stream) => {
        if (!stream) return;
        if (cam.stopped) return stream.getTracks().forEach((t) => t.stop());
        cam.stream = stream;
        const [track] = stream.getVideoTracks();
        track?.addEventListener("ended", () => this.fail(cam, `${spec.camera || "The camera"} was disconnected`));
        if (spec.mic)
          stream.getAudioTracks()[0]?.addEventListener("ended", () => {
            // The picture being recorded or sent matters more than stopping to say so.
            if (this.recording || this.live) cam.micLost = true;
            else this.fail(cam, `${spec.mic} was disconnected`);
          });
        video.srcObject = stream;
        await video.play();
        this.loop(cam);
        // Once a camera is allowed, a browser tab can read their names.
        devicesChanged();
      })
      .catch((e: Error) => this.fail(cam, e.name === "NotAllowedError" ? "Camera access was refused" : (spec.camera || spec.mic) && e.name === "Error" ? e.message : `No camera: ${e.message}`));
  }

  private fail(cam: Cam, message: string) {
    if (cam.stopped) return;
    cam.failed = true;
    cam.stream?.getTracks().forEach((t) => t.stop());
    this.client.camGone(cam.spec.id, message);
    this.onError(cam.spec.id, message);
  }

  private loop(cam: Cam) {
    const tick = () => {
      if (cam.stopped || cam.failed) return;
      const now = performance.now();
      const preview = !this.recording && this.client.previewIdle && now - cam.last >= PREVIEW_INTERVAL;
      const due = this.recording || this.live || preview;
      if (due && cam.video.videoWidth) {
        if (preview) cam.last = now;
        const { videoWidth: w, videoHeight: h } = cam.video;
        const c = new OffscreenCanvas(w, h);
        const g = c.getContext("2d")!;
        if (cam.spec.mirror) {
          g.translate(w, 0);
          g.scale(-1, 1);
        }
        g.drawImage(cam.video, 0, 0, w, h);
        this.client.camFrame(cam.spec.id, c.transferToImageBitmap(), now / 1000);
        if (preview) this.client.preview(this.graph());
      }
      cam.video.requestVideoFrameCallback(tick);
    };
    cam.video.requestVideoFrameCallback(tick);
  }

  /** Render pressed: every frame goes to the worker, and cameras with a microphone record it. */
  startRecording() {
    this.recording = true;
    for (const cam of this.cams.values()) {
      const tracks = cam.stream?.getAudioTracks() ?? [];
      const id = cam.spec.id;
      let rec: MediaRecorder | undefined;
      try {
        if (tracks.length && typeof MediaRecorder !== "undefined") rec = new MediaRecorder(new MediaStream(tracks));
      } catch {
        /* this system can't record sound: the video is still recorded */
      }
      this.client.camRecording(id, !!rec);
      if (!rec) continue;
      const chunks: Blob[] = [];
      const r = rec;
      r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      r.onstop = () => this.client.camAudio(id, chunks.length ? new Blob(chunks, { type: r.mimeType || "audio/webm" }) : undefined);
      r.start(1000);
      cam.recorder = r;
    }
  }

  /** Stop pressed (or the render ended): the sound files follow the last frames. */
  stopRecording() {
    this.recording = false;
    for (const cam of this.cams.values()) {
      if (cam.recorder?.state === "recording") cam.recorder.stop();
      cam.recorder = undefined;
      if (cam.micLost && !this.live) this.fail(cam, `${cam.spec.mic} was disconnected, so the end of the recording has no sound`);
    }
  }

  private close(id: string) {
    const cam = this.cams.get(id);
    if (!cam) return;
    cam.stopped = true;
    if (cam.recorder?.state === "recording") cam.recorder.stop();
    cam.stream?.getTracks().forEach((t) => t.stop());
    cam.video.srcObject = null;
    this.cams.delete(id);
    this.client.camGone(id);
  }

  closeAll() {
    this.unwatch();
    for (const id of [...this.cams.keys()]) this.close(id);
  }
}
