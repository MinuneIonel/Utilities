# Toolbox

One desktop app for all the Utilities tools. Drop in inputs, wire them through nodes, and render files out.

```sh
# from the repo root
npm install
npm run toolbox        # builds the UI and opens the Electron window
npm run toolbox:web    # the UI in a browser tab, for development (no ffmpeg, yt-dlp or file memory)
npm test -w toolbox    # graph runtime tests
npm run check:all -w toolbox      # every end-to-end check below except Remove background (CI runs this; Linux: xvfb-run -a)
TOOLBOX_SHOW=1 npm run check:all -w toolbox   # the same, with the window showing (otherwise checks stay off the screen)
npm run check:gpu -w toolbox      # WebGPU against CPU output (add -- --bench for timings)
npm run check:encode -w toolbox   # Encode video through the app: ProRes, HEVC, H.264 (add -- --bench for 1080p)
npm run check:split -w toolbox    # Split into clips and Cut audio through the app
npm run check:qr -w toolbox       # QR code through the app, scanning what Save wrote
npm run check:analyze -w toolbox  # Analyze audio through the app, on a song and a video's sound
npm run check:alpha -w toolbox    # transparent PNGs through Dither into a PNG sequence, GIF, WebM and MP4
npm run check:removebg -w toolbox # Remove background through the app (downloads the models once)
npm run check:audit -w toolbox    # the fixes from the November 2026 audit
npm run check:save -w toolbox     # Save replacing its own file, keeping both, skipping
npm run check:local -w toolbox    # graph files asking before they read files on this computer
npm run check:buttons -w toolbox  # Render & save, Run on job nodes, Save again, the out-of-date dot
npm run check:bigfile -w toolbox  # big results stay on disk: encodes, downloads, converted inputs (TOOLBOX_E2E_BIG=1 adds a 3 GB video)
npm run check:headless -w toolbox # Toolbox --run: a saved graph runs from the command line, with exit codes
npm run check:web -w toolbox      # the browser build (no desktop app) renders the starter graph and downloads its file; needs Google Chrome
npm run toolbox:dmg       # on a Mac: release/Toolbox-<version>-mac-arm64.dmg
npm run toolbox:exe       # on Windows: release/Toolbox-<version>-win-x64.exe
npm run toolbox:appimage  # on Linux: release/Toolbox-<version>-linux-x86_64.AppImage
```

Each installer bundles the ffmpeg for its own system, so build each one on that system. GitHub Actions does all three (`.github/workflows/toolbox-release.yml`): pull requests and manual runs attach the installers to the run, and pushing a tag publishes them on a Release:

```sh
git tag toolbox-v0.2.0 && git push origin toolbox-v0.2.0
```

Or run the workflow from the Actions tab with a version (`0.2.0`) filled in, which creates the tag itself.

The installers aren't signed with a paid certificate (the Mac app is ad-hoc signed), so the first launch takes an extra click. [INSTALL.md](INSTALL.md) has the steps for friends; it's also the Release's description.

## Run a graph without the window

The desktop app can run a saved graph from the command line, for scheduled jobs and Shortcuts or Automator actions. It opens no window, writes the files and exits:

```sh
Toolbox --run graph.toolbox [--set <node>.<setting>=<value>]... [--input <node>=<file or folder>]... [--out <folder>] [--quiet]
```

- `--input` gives an input node its file: `--input "Image file=photo.jpg"`. For **Several images**, repeat it or name a folder, and every image in that folder goes in (not the folders inside it). **Several videos** takes repeated files; for a folder of videos use a Folder of files node.
- `--set` changes a setting: `--set Dither.size=pixels`, `--set "QR code.text=https://example.com"`. Values that read as JSON are JSON (`4`, `true`), the rest is text. A setting's name is its key in the graph file.
- A node is named by its title when only one node has it (case doesn't matter), otherwise by its `id` from the graph file.
- `--out` is the folder for Save nodes that have none. A Save node with no folder and no `--out` stops the run, as there's nobody to ask. When a file is already there, the Save node's **If the file exists** decides, as in the app: with *Replace my last save*, the next run replaces the file the last run wrote instead of adding `name (2).png` (Toolbox remembers what each run wrote in `run-saves.json`).
- It prints each node as it runs (`[Encode video] 40%`), then `Saved <path>` for each file. `--quiet` prints only the saved files and errors.
- Exit code `0` when it worked, `1` when a node failed (the message names the node), `2` for bad arguments or a graph file that can't be read.
- The run may read the files on its command line and the files the graph names, for that run only: they're not added to the files the app remembers. Graphs with a Webcam or Syphon In need the window.
- It runs beside an open Toolbox, and doesn't open the graph there. It never checks for updates.

Where the program is:

- **Mac**: `/Applications/Toolbox.app/Contents/MacOS/Toolbox`. A wrapper makes it a command: put `exec /Applications/Toolbox.app/Contents/MacOS/Toolbox --run "$@"` in `/usr/local/bin/toolbox-run` (after `#!/bin/sh`), then `chmod +x` it.
- **Windows**: `"%LOCALAPPDATA%\Programs\Toolbox\Toolbox.exe" --run graph.toolbox …`. Not tried on Windows yet: Toolbox is a window app there, so a console may not show what it prints; the exit code (`echo %ERRORLEVEL%`) and the files are the same.
- **Linux**: the AppImage, with the same flags. It needs a display: on a server, run it under `xvfb-run -a`.

Every night at 2, shrink the day's photos (cron, `crontab -e`):

```sh
0 2 * * * /Applications/Toolbox.app/Contents/MacOS/Toolbox --run ~/Graphs/compress.toolbox --input "Several images=$HOME/Pictures/in" --out "$HOME/Pictures/out" --quiet >> ~/toolbox-run.log 2>&1
```

A Shortcuts (or Automator) action for files picked in the Finder: add **Run Shell Script**, set *Pass input* to **as arguments**, and use

```sh
for f in "$@"; do
  /Applications/Toolbox.app/Contents/MacOS/Toolbox --run ~/Graphs/dither.toolbox --input "Image file=$f" --out "$(dirname "$f")" --quiet
done
```

## How it works

- **Simple view** (the **Simple | Graph** switch in the top bar) shows each workflow as a form: pick a tile on Simple home, give it a file, files, a link or some text, change up to four settings, and press its one button (Compress, Download, Make PDF…). Files go to the Downloads folder, or the folder picked with **Change**, and a second press keeps the first file (`name (2).jpg`); in a browser tab they go to its downloads instead. A link only goes in when the button is pressed, so typing one downloads nothing. **Open as graph** shows the same workflow, with its files, on the canvas. Each form remembers its settings and folder (`toolbox.simple.<workflow>` in localStorage, never files or links). New installs open in Simple view; someone who already has a graph stays in Graph view, and after that the view last used opens. A form is declared next to its workflow (`form` in `src/graphs.ts`) and checked by `src/simple-form.ts`; `npm run check:all` opens every form (`test/e2e/simple.mjs`).
- **Nodes** wrap the existing engines (`../dither/src/engine`, …) without changing them. Each node declares typed inputs and outputs, so only matching ports can be wired.
- **Add node menu**, like TouchDesigner's: press **Tab** (or right-click the canvas) to open it at the pointer, type to search, use the arrows or Tab to move between categories, and press Enter to place the node under the pointer. Drop a wire on empty canvas to get only the nodes that can take it, already wired.
- **Editing**: ⌘Z / ⇧⌘Z undo and redo (settings, wires, moves, deletes, whole workflows); ⌘C, ⌘X, ⌘V and ⌘D copy, cut, paste and duplicate nodes. Text fields keep their own undo and clipboard.
- **Live preview**: frame nodes re-run on a downscaled frame (max 1280 px) whenever a setting changes. A node's eye button (or ⌥-click) shows its output large behind the graph, with a playhead scrubber when it comes from a video.
- **Render & save** (⌘R; just **Render** when the graph has no Save node): runs everything at full size and writes the files of the Save nodes whose result changed since they last saved; once a Save node has saved, its **Save again** button renders just its chain and writes it again. Nodes that only run on Render (Encode video, Cut audio, the PDF tools, Save…) have a dashed top edge and say "Runs on Render"; their **Run** button renders just what feeds them to show the result without writing files. When a result is out of date, its Run button lights up and the Render button carries a dot. The top bar's **New graph**, **Open graph** and **Save graph** are about the graph file itself. Pick a folder on a Save node to skip the save dialog. When the file is already there, **If the file exists** decides: *Replace my last save* (the default) replaces only a file that Save node wrote itself (Toolbox keeps a list of what it wrote, so a graph from someone else can't name your files as its own) and otherwise adds a number (`name (2).png`), which it then replaces next time; *Keep both* always adds a number; *Skip it* leaves the file and says so. Replacing writes `name.png.part` first, so a failed write never loses the old file. With no Save node, Render adds one after the selected node.
- **Save** takes images (as PNG), text, ASCII, sound, PDFs and encoded files. Fed a list (Several images), it writes one file per image, named after the originals, into one folder.
- A **cache** keyed on node type, settings and inputs means only the nodes downstream of a change re-run.
- **Video**: a Video file, Webcam or Pages to images node outputs a video. Image nodes wired after it (Resize, Dither, ASCII, Overlay…) run on every frame: live preview shows the frame at the playhead, Render streams every frame through them into Encode video, Images to PDF or a GIF. Video file trims (Start, End) and changes speed (the sound is left out at other speeds). With a Webcam, Render records (with the microphone's sound) until you press Stop; several encoders after one webcam all record at once.
- **Transparency** carries through: image inputs keep alpha, Dither keeps it (cut at half, like Dither Lab), and node previews show it over a checkerboard. Save writes PNGs with it, GIFs get a see-through colour (255 colours from the visible pixels plus one transparent), WebM keeps it as VP9/AV1 alpha when the first frame has any, and MOV keeps it with ProRes 4444. Formats without alpha (MP4, the other ProRes profiles, JPEG through Save image) turn transparent areas black instead of showing the pixels Dither leaves under them. `npm run check:alpha` checks it in the app.
- **Progress and cancel**: long nodes show a progress bar during Render; Cancel stops them without writing half files.
- **Native tools** (desktop app only): ffmpeg ships inside the app and runs in its own process, reading dropped files where they are on disk. Convert audio uses it instead of ffmpeg.wasm, and videos WebCodecs can't read (AVI, WMV, old codecs) are converted to MP4 once when dropped. The **Download from link** node fetches links with yt-dlp, which Toolbox downloads into its own folder the first time (or uses one from Homebrew), refreshes weekly, and updates once more when a download fails. iPhone photos (HEIC) open through macOS's `sips` in the Mac app.
- **GPU**: Dither and Resize / crop run on the GPU through WebGPU when there is one. Dither runs its resize, adjustments, filters and ordered, halftone and noise dithers as compute shaders; error diffusion (Floyd–Steinberg and friends) is sequential, so a recipe hands over to the CPU at that step. Resize / crop runs Media Lab's Lanczos3 filter (linear light, premultiplied alpha) there. On an M5 at 1080p: Lanczos resize 55 → 6 ms, halftone recipes 139 → 8 ms, Bayer 36 → 5 ms; recipes ending in error diffusion gain little. (ASCII already takes 1–2 ms a frame, and the GPU didn't beat that, so it stays on the CPU.) Without WebGPU, or after a GPU error, the same CPU code as the web apps runs. `npm run check:gpu` compares the two.
- **Hardware video encoding** (desktop app): Encode video can write ProRes (Proxy, LT, 422, HQ, 4444) to MOV with ffmpeg, using Apple Silicon's ProRes engine (`prores_videotoolbox`) and falling back to `prores_ks` (the only ProRes encoder on Windows and Linux). H.264 and HEVC stay with WebCodecs, which already encodes on VideoToolbox and measured as fast as ffmpeg's encoders; HEVC goes to ffmpeg only where WebCodecs can't write it: `hevc_videotoolbox` on a Mac, NVIDIA, Intel or AMD (`hevc_nvenc`, `hevc_qsv`, `hevc_amf`) on a PC, each falling through to the next when the GPU isn't there, then `libx265`. The converter for unreadable files uses `libx264`: on an M5, software H.264 is faster than VideoToolbox. 10 s of 1080p renders to ProRes HQ through a Dither node in 4.5 s, or straight from the file in 2.3 s. Frames after image nodes reach ffmpeg as raw RGBA on its stdin; untouched files go to ffmpeg directly, decoded with VideoToolbox.
- **Big files stay on disk** (desktop app): encoded videos and ffmpeg's output are written into a scratch folder in the system's temp folder as they're made, instead of being held in memory, and Save copies them from there, so long and 4K videos don't run out of memory. The folder is removed when Toolbox quits (one left by a crash goes after a day). `npm run check:bigfile` checks it.
- **Syphon** (Mac): Syphon In takes another app's live picture, Syphon Out sends one to TouchDesigner, Resolume, OBS and so on. The graph worker keeps one live loop per Syphon Out of the graph on screen (`src/runtime/syphon.ts`) and swaps frames over a port of its own with a separate process that holds the native add-on (`electron/syphon-host.js`, `native/`; `npm run build:native` needs Xcode's command line tools).
- **Workflows** (toolbar button, or the last tab of the Tab menu) drop a ready-made chain into the graph: download a video, download the sound as MP3, extract audio from a video, find a song's key and BPM, shrink a video, video or link to GIF, compress an image, compress many photos, watermark photos, remove the background (one photo or many), video to ASCII MP4, photos to PDF, watermark a PDF, QR code for a link, Romanian text, webcam recording. A workflow opens in a tab of its own, named after it (taking the place of a starter graph nobody has touched); its **Insert** button, or ⌥-click, drops it into the graph on screen instead, under what's there.
- **Tabs**: each open graph has a tab under the top bar, with its own undo steps, previews and view. **New graph** (⌘N or **+**) and **Open graph** (⌘O) open tabs; opening a file that's already open shows its tab. **Save graph** (⌘S) writes over the graph's own file without asking (only files picked in an open or save dialog, kept in `graph-files.json`); **Save graph as…** (⇧⌘S) always asks. A dot on a tab means changes its file doesn't have yet. **Close graph** (⌘W, the tab's ×, or a middle-click) asks first when that would lose something. Every tab is autosaved, unsaved changes too, so Toolbox reopens with the same tabs. File > Open Recent lists the last 10 graphs opened or saved (`recent.json`), and `.toolbox` files open in Toolbox from the Finder or Explorer, in a tab of the running app. Every way of opening a graph asks before it reads files on this computer. `npm run check:tabs` checks it.
- A four-step **tutorial** shows the first time Graph view opens. Reopen it with the **?** button or Help > Tutorial.
- Graphs save as `.toolbox` JSON files (⌘S / ⌘O). The desktop app remembers where dropped files are and reads them again after a restart or when a graph is opened; in a browser, drop them again. It only reads back files you gave it: ones you dropped or chose, kept in `allowed-files.json` in Toolbox's folder. A graph file that names other files asks first ("This graph uses 3 files on this computer": **Use them** or **Open without files**), so a graph from someone else can't quietly read your files. Open file and Show in folder only work on files Toolbox wrote (`written-files.json`). `npm run check:local` checks it.
- **Sliders and number boxes** follow the mouse wheel, like Blender: hover one and scroll to nudge it about 1% of its range per notch, hold **Shift** for one step at a time or **⌘/Ctrl** for about 10%. A scroll that starts off a slider keeps scrolling the panel even when sliders pass under the pointer (`src/ui/wheel-nudge.ts`).
- The settings panel resizes (drag its edge) or hides (double-click it). The Outputs tray keeps the last 30 files; click one to open it. Once a day (or from Help > Check for Updates) the desktop app checks GitHub for a newer Toolbox and updates itself in two clicks: **Update to x.y.z** downloads the installer for that system and checks it against the sha256 GitHub lists for the release file, then **Restart to update** swaps it in and reopens Toolbox with the same graph (`electron/updater.js`). There's no paid signing certificate, so it doesn't use Squirrel: on a Mac it copies the new Toolbox.app out of the .dmg and replaces the old one after quitting, on Windows it runs the new installer silently, and on Linux it replaces the AppImage. A Mac app still running from the .dmg or from Downloads, or a Linux build that isn't an AppImage, only links to the release page. Set `TOOLBOX_RELEASES_URL` to test it against another release list.

## Layout

| Path | What |
| --- | --- |
| `electron/` | Main process: window, menus, file dialogs, the `app://` protocol that serves `dist/`, native ffmpeg and yt-dlp (`tools.js`). `local-files.js` (which files a graph names), `save-policy.js` (what Save does when a file exists), `path-set.js` (the remembered lists of files) and `cli.js` (the `--run` command line) have no Electron in them, so `npm test` covers them |
| `src/runtime/` | Graph types, evaluator + cache (DOM-free, tested in Node), the worker and its client |
| `src/nodes/gpu.ts` | The WebGPU device shared by the GPU halves of the engines (`../dither/src/engine/gpu.ts`, `../media/src/engine/gpu-resize.ts`) |
| `src/nodes/ffmpeg-video.ts` | Which ffmpeg encoder to use (hardware first where it's faster) and its arguments |
| `src/nodes/` | Node definitions, one file per engine: image, dither, ascii, media, video, audio, text, pdf, qr, save. `qr-code.ts` is the QR engine (payloads, grid, RGBA and SVG drawing) on top of `qrcode-generator`, DOM-free so it's tested in Node. `remove-bg-core.ts` is the background-removal engine minus the model (model input, mask, guided-filter edge refinement, grow/shrink, cut-out or new background), also DOM-free; `remove-bg-model.ts` runs the model with ONNX Runtime Web (WebGPU, else WebAssembly on every core) and `electron/models.js` downloads each model once into Toolbox's folder, checked against a pinned SHA-256. The heavy libraries (Mediabunny, gifenc, ffmpeg.wasm, pdf-lib, pdf.js, jsquash) sit behind `import()` in `*-codec.ts`/`pdf-render.ts` or the engine itself, so the window only parses node metadata and the worker loads each library the first time a node needs it |
| `src/App.tsx`, `src/app/` | The window: `App.tsx` wires the hooks in `app/` together and lays out the page. One hook per concern: `useRuntime` (worker, node status, previews), `useHistory` (undo), `useAssets` (files in input nodes), `useClipboard`, `useNodeMenu` (Add node menu, wiring rules, workflows), `useRender` (Render, Save, Outputs tray), `useDocuments` (tabs, autosave; the plain parts in `documents.ts`), `useGraphFile` (Open, Save, Save as, closing a tab), `useCommands` (menu and shortcuts), `useDrop`, `useView` (background preview, panel width), `useSimple` (Simple view's form, with its own graph and worker); `flow.ts` holds the shared helpers |
| `src/headless.ts` | `Toolbox --run`: the hidden window runs the graph through the same worker and Save path as the app (no React); `headless-plan.ts` puts the command line's settings, inputs and folder into the graph |
| `src/ui/` | React components: top bar, graph node card, inspector, Outputs tray, Dither Lab's stack editor, Simple view (`SimpleView`, `SimpleHome`, `SimpleForm`) |
| `build/` | App icon: `icon.svg` is the source, `icon.png` (1024 px) and `icon.icns` are rendered from it |

Nodes: Image file, Several images, Video file, Several videos (for batch encoding: everything after it runs once per video, Save writes one file per video named after it, and Cancel keeps the ones already finished), Audio and PDF files, Webcam (any camera the computer lists, chosen by name in **Camera**, and any microphone in **Microphone**), Syphon In, Download from link (one video, or a whole playlist: YouTube playlists, SoundCloud sets, Bandcamp albums, Vimeo showcases; pick which videos with 1-10, 15; Save writes one file per video in a folder named after the playlist; Sound only, as MP3 converts each one), Text, QR code (a link or text, Wi-Fi network, email, phone number or text message, as an image or an SVG; colours, size and error correction); Resize / crop, Text / logo overlay, Remove background (a local model finds the subject: transparent, a colour or a wired-in picture behind it, plus a Mask output for Blend; Best is IS-Net, a 179 MB download, Fast is U²-Net small, 5 MB; both download once and then work offline), Blend (a layer over a base, through a mask if there is one; on videos too), Dither, ASCII, ASCII to image, Encode image; Encode video (MP4, WebM, MOV, MKV, GIF; ProRes and HEVC through ffmpeg under Advanced), Split into clips (a video or sound cut every so many seconds, into equal parts, at listed times, or into listed parts; Save writes one file per clip); Extract audio, Convert audio, Cut audio (keep one part, or take a part out and join the rest), Analyze audio (key with its Camelot number, BPM, loudness in LUFS, true peak, loudness range, energy and tuning of a song or a video's sound, as a text or JSON report); ASCII to text, Romanian diacritics; Merge PDFs, Pick pages, Watermark / numbers, Protect, Compact, Images to PDF, Pages to images; Save; Syphon Out. (Save image and Save text still open in older graphs.)

Video is decoded and encoded with Mediabunny (WebCodecs), except ProRes and HEVC in the desktop app (see above). In a browser tab, formats WebCodecs can't read (AVI, WMV…) need converting in Media Lab first; the desktop app converts them itself.
