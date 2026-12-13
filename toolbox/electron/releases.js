// Which Toolbox release is newest on GitHub, and which of its files this computer
// installs. No Electron here, so the tests can run it in plain Node.

/** True when version `a` (like "0.10.1") is newer than `b`. */
export function newer(a, b) {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

/** The installer each system updates itself from (see artifactName in package.json). */
const ASSETS = {
  "darwin-arm64": /-mac-arm64\.dmg$/,
  "darwin-x64": /-mac-x64\.dmg$/,
  "win32-x64": /-win-x64\.exe$/,
  "linux-x64": /-linux-x86_64\.AppImage$/,
};

/** The release's file for `platform`/`arch`, with its size and sha256 (hex, when GitHub lists one). */
export function pickAsset(release, platform, arch) {
  const pattern = ASSETS[`${platform}-${arch}`];
  const asset =
    pattern &&
    release.assets?.find(
      (a) =>
        typeof a?.name === "string" &&
        !a.name.includes("/") &&
        !a.name.includes("\\") &&
        !a.name.includes("..") &&
        pattern.test(a.name) &&
        typeof a?.browser_download_url === "string" &&
        /^https:\/\//i.test(a.browser_download_url),
    );
  if (!asset) return null;
  const sha256 = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest ?? "")?.[1]?.toLowerCase() ?? null;
  return { name: asset.name, url: asset.browser_download_url, size: asset.size, sha256 };
}

/** The newest published Toolbox release in GitHub's release list, when it's newer than `current`. */
export function newestRelease(releases, current, platform, arch) {
  let best = null;
  let bestVersion = "";
  for (const r of Array.isArray(releases) ? releases : []) {
    if (r?.draft || r?.prerelease || typeof r?.tag_name !== "string") continue;
    const m = /^toolbox-v(\d+\.\d+\.\d+)$/.exec(r.tag_name);
    if (!m) continue;
    const version = m[1];
    if (!best || newer(version, bestVersion)) {
      best = r;
      bestVersion = version;
    }
  }
  if (!best || !newer(bestVersion, current)) return null;
  return { version: bestVersion, url: best.html_url, notes: best.body ?? "", asset: pickAsset(best, platform, arch) };
}
