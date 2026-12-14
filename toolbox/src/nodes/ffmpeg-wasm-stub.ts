// Lightweight stub substituted for @ffmpeg/ffmpeg and @ffmpeg/core(?url) in desktop builds
// (TOOLBOX_TARGET=desktop / vite build --mode desktop), where bundled native ffmpeg is always used.
// Browser builds keep the real @ffmpeg/core (~32 MB WASM) intact.

export class FFmpeg {
  on(): void {}
  async load(): Promise<boolean> {
    throw new Error("ffmpeg.wasm is not bundled in the desktop app; native ffmpeg is used instead.");
  }
  async writeFile(): Promise<boolean> {
    return false;
  }
  async readFile(): Promise<Uint8Array> {
    return new Uint8Array(0);
  }
  async deleteFile(): Promise<boolean> {
    return false;
  }
  async exec(): Promise<number> {
    return 1;
  }
  terminate(): void {}
}

export default "";
