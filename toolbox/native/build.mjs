// Builds the Syphon add-on (macOS only) into build/native/syphon.node, for both kinds of Mac.
// Needs only Apple's command line tools. Skipped when it's newer than its sources.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(here, "../build/native");
const out = path.join(outDir, "syphon.node");

if (process.platform !== "darwin") {
  console.log("Syphon is macOS only: nothing to build");
  process.exit(0);
}
const syphon = path.join(here, "Syphon");
const inputs = [...readdirSync(syphon).map((f) => path.join(syphon, f)), path.join(here, "syphon.mm"), fileURLToPath(import.meta.url)];
const time = (f) => statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? 0;
if (time(out) > Math.max(...inputs.map(time))) process.exit(0);

mkdirSync(outDir, { recursive: true });
const tmp = path.join(outDir, "obj");
mkdirSync(tmp, { recursive: true });
const common = ["-arch", "arm64", "-arch", "x86_64", "-mmacosx-version-min=12.0", "-O2", "-I", here, "-I", syphon];
const objects = [];
for (const f of inputs.filter((x) => /\.(m|mm|c)$/.test(x))) {
  const o = path.join(tmp, `${path.basename(f)}.o`);
  const lang = f.endsWith(".mm") ? ["-fobjc-arc", "-std=c++17", "-Wall"] : f.endsWith(".m") ? ["-fobjc-arc", "-include", path.join(syphon, "Syphon_Prefix.pch"), "-w"] : ["-w"];
  execFileSync("clang", [...common, ...lang, "-c", f, "-o", o], { stdio: "inherit" });
  objects.push(o);
}
const frameworks = ["Cocoa", "IOSurface", "Accelerate"].flatMap((f) => ["-framework", f]);
execFileSync("clang++", [...common, "-bundle", "-undefined", "dynamic_lookup", ...objects, ...frameworks, "-o", out], { stdio: "inherit" });
rmSync(tmp, { recursive: true, force: true });
console.log(`Built ${path.relative(process.cwd(), out)}`);
