# Syphon add-on (macOS)

`syphon.mm` lets Toolbox send and receive live pictures with other apps on the same Mac. It is a small Node-API
add-on that reads and writes Syphon's shared surfaces directly. `npm run build:native` compiles it for Apple and
Intel Macs into `build/native/syphon.node`, which the packaged app carries in its Resources folder.

- `Syphon/`: the parts of [Syphon-Framework](https://github.com/Syphon/Syphon-Framework) it needs, unchanged, from
  commit `f4761677a45b8034a3c2069ec0f3d2553da81fba` (BSD licence, `Syphon/License.txt`).
- `node-api/`: Node.js's Node-API headers (MIT licence, `node-api/LICENSE`).

In Toolbox, `electron/syphon-host.js` loads the add-on in a process of its own, `electron/syphon.js` starts it, and
`src/runtime/syphon.ts` is the graph worker's side.
