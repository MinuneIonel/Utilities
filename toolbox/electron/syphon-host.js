// The Syphon process (macOS): owns the add-on and does nothing but move frames, so a slow or
// crashing source never takes Toolbox's window or main process with it. Each graph worker talks to
// it over its own port (messages: src/syphon-core.ts).
import { createRequire } from "node:module";

const native = createRequire(import.meta.url)(process.argv[2]);
/** Frames are looked for this often (ms) while something is live, and sources this often otherwise. */
const BUSY = 4;
const IDLE = 200;
/** A still picture is announced again this often, so an app that starts listening later shows it. */
const REPEAT = 500;

/** Sources that stopped answering but are still listed: an app that crashed never takes its name off the list. */
const dead = new Map();
/** It's left alone for a while, longer each time, in case it does come back. */
function failed(uuid) {
  const wait = Math.min(60_000, (dead.get(uuid)?.wait ?? 2500) * 2);
  dead.set(uuid, { wait, until: Date.now() + wait });
}
const resting = (uuid) => (dead.get(uuid)?.until ?? 0) > Date.now();

/** Starts an output, or tries again (at most every second) when that failed before. */
function serve(o) {
  if (o.server || Date.now() - o.tried < 1000) return;
  o.tried = Date.now();
  try {
    o.server = native.createServer(o.name);
  } catch {
    // Its frames are answered with an error, which its card shows.
  }
}

const links = new Set();
const label = (s) => (s.app && s.name ? `${s.app}: ${s.name}` : s.app || s.name || "Unnamed");

function connect(port) {
  const link = { port, outs: new Map(), ins: new Map(), sources: "" };
  links.add(link);
  port.on("message", (e) => handle(link, e.data));
  port.on("close", () => {
    for (const o of link.outs.values()) if (o.server) native.stopServer(o.server);
    for (const i of link.ins.values()) if (i.client) native.stopClient(i.client);
    links.delete(link);
  });
  port.start();
  wake();
}

function handle(link, m) {
  const { port, outs, ins } = link;
  if (m.t === "out") {
    const o = outs.get(m.id) ?? { server: 0, name: m.name, last: 0, tried: 0 };
    outs.set(m.id, o);
    o.name = m.name;
    if (o.server) native.renameServer(o.server, m.name);
    else serve(o);
  } else if (m.t === "frame") {
    const o = outs.get(m.id);
    if (o) serve(o);
    let error = o?.server ? undefined : "Couldn't start a Syphon output";
    try {
      if (o?.server && !native.publish(o.server, m.data, m.width, m.height)) error = "Syphon couldn't take this frame";
    } catch (e) {
      error = e.message;
    }
    if (o) o.last = error ? 0 : Date.now();
    port.postMessage({ t: "sent", id: m.id, receivers: !!o?.server && native.hasClients(o.server), error });
  } else if (m.t === "out-stop") {
    const o = outs.get(m.id);
    if (o?.server) native.stopServer(o.server);
    outs.delete(m.id);
  } else if (m.t === "in") {
    const i = ins.get(m.id);
    if (i?.client) native.stopClient(i.client);
    ins.set(m.id, { source: m.source, client: 0, wants: true, connected: undefined });
  } else if (m.t === "next") {
    const i = ins.get(m.id);
    if (i) i.wants = true;
  } else if (m.t === "in-stop") {
    const i = ins.get(m.id);
    if (i?.client) native.stopClient(i.client);
    ins.delete(m.id);
  }
  wake();
}

let timer;
/** Wakes the loop now rather than at the end of an idle wait. */
function wake() {
  clearTimeout(timer);
  timer = setTimeout(tick, 0);
}

function tick() {
  native.pump();
  const all = native.servers();
  for (const uuid of dead.keys()) if (!all.some((s) => s.uuid === uuid)) dead.delete(uuid);
  const servers = all.filter((s) => !resting(s.uuid));
  const listed = JSON.stringify(servers);
  const now = Date.now();
  let busy = false;
  for (const link of links) {
    if (link.sources !== listed) {
      link.sources = listed;
      link.port.postMessage({ t: "sources", list: servers });
    }
    for (const [id, o] of link.outs) {
      if (o.last && now - o.last > REPEAT) {
        native.republish(o.server);
        o.last = now;
        // Who's watching a still can change without a new frame.
        const receivers = native.hasClients(o.server);
        if (receivers !== o.receivers) link.port.postMessage({ t: "watched", id, receivers: (o.receivers = receivers) });
      }
    }
    for (const [id, i] of link.ins) {
      if (i.client && !native.clientValid(i.client)) {
        native.stopClient(i.client);
        i.client = 0;
        failed(i.uuid);
      }
      if (!i.client) {
        // Toolbox's own outputs are only taken when asked for by name: otherwise they'd feed themselves.
        const s = servers.find((x) => (i.source ? label(x) === i.source : x.app !== "Toolbox") && !resting(x.uuid));
        if (s) {
          i.client = native.createClient(s.uuid);
          i.uuid = s.uuid;
        }
      }
      if (i.connected !== !!i.client) {
        i.connected = !!i.client;
        link.port.postMessage({ t: "in-state", id, connected: i.connected });
      }
      if (!i.client) continue;
      busy = true;
      if (!i.wants) continue;
      const f = native.clientFrame(i.client);
      if (!f) continue;
      i.wants = false;
      link.port.postMessage({ t: "in-frame", id, ...f });
    }
  }
  clearTimeout(timer);
  if (links.size) timer = setTimeout(tick, busy ? BUSY : IDLE);
}

process.parentPort.on("message", (e) => e.ports[0] && connect(e.ports[0]));
