const safeFill = (c: string | undefined) => (typeof c === "string" && /^#[0-9a-f]{3,8}$/i.test(c.trim()) ? c.trim() : "#000000");

/**
 * Builds an SVG with one path per palette color, made of horizontal runs.
 * Each output pixel becomes a `scale`-sized square.
 */
export function toSvg(indices: Uint8Array, w: number, h: number, palette: string[], scale = 1, skipColor?: number, rgba?: Uint8ClampedArray): string {
  const paths: string[][] = palette.map(() => []);
  const visible = (p: number) => !rgba || rgba[p * 4 + 3] >= 128;
  for (let y = 0; y < h; y++) {
    let x = 0;
    while (x < w) {
      const p = y * w + x;
      if (!visible(p)) {
        x++;
        continue;
      }
      const c = indices[p];
      let run = 1;
      while (x + run < w && visible(y * w + x + run) && indices[y * w + x + run] === c) run++;
      if (c !== skipColor && paths[c]) paths[c].push(`M${x} ${y}h${run}v1h${-run}z`);
      x += run;
    }
  }
  const body = paths
    .map((d, i) => (d.length ? `<path fill="${safeFill(palette[i])}" d="${d.join("")}"/>` : ""))
    .join("\n");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w * scale}" height="${h * scale}" ` +
    `viewBox="0 0 ${w} ${h}" shape-rendering="crispEdges">\n${body}\n</svg>\n`
  );
}
