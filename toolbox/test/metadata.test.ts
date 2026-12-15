import assert from "node:assert/strict";
import { test } from "node:test";
import { formatMetadataReport, inspectImageBytes, stripImageMetadata } from "../src/nodes/metadata-core.ts";

/** Builds a minimal synthetic JPEG with APP0 (JFIF), APP1 (EXIF with camera + GPS), COM, SOF0 (640x480), SOS, and EOI. */
function makeJpegWithExifAndGps(): Uint8Array {
  // Little-endian TIFF with IFD0: Make="Canon", Model="R5", GPS IFD pointer -> GPS with lat/lon.
  const tiff = new Uint8Array(200);
  const w16 = (o: number, v: number) => {
    tiff[o] = v & 0xff;
    tiff[o + 1] = (v >> 8) & 0xff;
  };
  const w32 = (o: number, v: number) => {
    tiff[o] = v & 0xff;
    tiff[o + 1] = (v >> 8) & 0xff;
    tiff[o + 2] = (v >> 16) & 0xff;
    tiff[o + 3] = (v >>> 24) & 0xff;
  };
  const wStr = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) tiff[o + i] = s.charCodeAt(i);
    tiff[o + s.length] = 0;
  };
  // Header: "II", 42, IFD0 at 8
  tiff[0] = 0x49;
  tiff[1] = 0x49;
  w16(2, 42);
  w32(4, 8);
  // IFD0 at offset 8: 3 entries
  w16(8, 3);
  // Entry 0: Make (0x010f), ASCII(2), len 6 ("Canon\0") at 60
  w16(10, 0x010f);
  w16(12, 2);
  w32(14, 6);
  w32(18, 60);
  // Entry 1: Model (0x0110), ASCII(2), len 3 ("R5\0") inline
  w16(22, 0x0110);
  w16(24, 2);
  w32(26, 3);
  wStr(30, "R5");
  // Entry 2: GPS IFD pointer (0x8825), LONG(4), count 1, value = 80
  w16(34, 0x8825);
  w16(36, 4);
  w32(38, 1);
  w32(42, 80);
  wStr(60, "Canon");
  // GPS IFD at 80: 4 entries (LatRef="N", Lat=44°25'0", LonRef="E", Lon=26°6'0")
  w16(80, 4);
  // LatRef (0x0001) = "N\0"
  w16(82, 1);
  w16(84, 2);
  w32(86, 2);
  wStr(90, "N");
  // Lat (0x0002) = 3 rationals at 140
  w16(94, 2);
  w16(96, 5);
  w32(98, 3);
  w32(102, 140);
  // LonRef (0x0003) = "E\0"
  w16(106, 3);
  w16(108, 2);
  w32(110, 2);
  wStr(114, "E");
  // Lon (0x0004) = 3 rationals at 164
  w16(118, 4);
  w16(120, 5);
  w32(122, 3);
  w32(126, 164);
  // Lat rationals: 44/1, 30/1, 0/1 => 44.5
  w32(140, 44); w32(144, 1); w32(148, 30); w32(152, 1); w32(156, 0); w32(160, 1);
  // Lon rationals: 26/1, 15/1, 0/1 => 26.25
  w32(164, 26); w32(168, 1); w32(172, 15); w32(176, 1); w32(180, 0); w32(184, 1);

  const seg = (marker: number, body: Uint8Array) => {
    const out = new Uint8Array(4 + body.length);
    out[0] = 0xff;
    out[1] = marker;
    const len = body.length + 2;
    out[2] = (len >> 8) & 0xff;
    out[3] = len & 0xff;
    out.set(body, 4);
    return out;
  };
  const exifBody = new Uint8Array(6 + tiff.length);
  exifBody.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00]); // "Exif\0\0"
  exifBody.set(tiff, 6);

  // SOF0: 8-bit, height 480 (0x01E0), width 640 (0x0280), 3 comps
  const sof0 = new Uint8Array([8, 0x01, 0xe0, 0x02, 0x80, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]);
  const jfif = new Uint8Array([0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const comment = new TextEncoder().encode("Secret comment");
  const sosAndEoi = new Uint8Array([0xff, 0xda, 0x00, 0x04, 0x01, 0x00, 0xaa, 0xbb, 0xff, 0xd9]);

  const parts = [new Uint8Array([0xff, 0xd8]), seg(0xe0, jfif), seg(0xe1, exifBody), seg(0xfe, comment), seg(0xc0, sof0), sosAndEoi];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const full = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    full.set(p, off);
    off += p.length;
  }
  return full;
}

/** Builds a minimal synthetic PNG with IHDR, tEXt metadata, IDAT, and IEND. */
function makePngWithText(): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    // CRC left 0 for structural test
    return out;
  };
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, 320);
  new DataView(ihdr.buffer).setUint32(4, 240);
  const txt = new TextEncoder().encode("Author\0Secret Photographer");
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("tEXt", txt),
    chunk("IDAT", new Uint8Array([1, 2, 3, 4])),
    chunk("IEND", new Uint8Array(0)),
  ];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const full = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    full.set(p, off);
    off += p.length;
  }
  return full;
}

test("inspectImageBytes parses JPEG EXIF camera, dimensions, and GPS, and stripImageMetadata removes them losslessly", () => {
  const raw = makeJpegWithExifAndGps();
  const report = inspectImageBytes(raw, "iphone.jpg");
  assert.equal(report.format, "jpeg");
  assert.equal(report.width, 640);
  assert.equal(report.height, 480);
  assert.equal(report.hasExif, true);
  assert.equal(report.camera, "Canon R5");
  assert.equal(report.hasGps, true);
  assert.deepEqual(report.gps, { lat: 44.5, lon: 26.25 });

  const formatted = formatMetadataReport(report, "text");
  assert.match(formatted, /Canon R5/);
  assert.match(formatted, /GPS location found: 44\.5, 26\.25/);

  const stripped = stripImageMetadata(raw);
  assert.equal(stripped.lossless, true);
  assert.equal(stripped.stripped, 2); // APP1 + COM
  const after = inspectImageBytes(stripped.bytes, "iphone-clean.jpg");
  assert.equal(after.format, "jpeg");
  assert.equal(after.width, 640);
  assert.equal(after.height, 480);
  assert.equal(after.hasExif, false);
  assert.equal(after.hasGps, false);
  assert.equal(after.camera, undefined);
});

test("inspectImageBytes parses PNG text chunks and stripImageMetadata drops tEXt while keeping IHDR/IDAT/IEND", () => {
  const raw = makePngWithText();
  const report = inspectImageBytes(raw, "art.png");
  assert.equal(report.format, "png");
  assert.equal(report.width, 320);
  assert.equal(report.height, 240);
  assert.equal(report.textChunks?.Author, "Secret Photographer");

  const stripped = stripImageMetadata(raw);
  assert.equal(stripped.lossless, true);
  assert.equal(stripped.stripped, 1);
  const after = inspectImageBytes(stripped.bytes, "art-clean.png");
  assert.equal(after.width, 320);
  assert.equal(after.height, 240);
  assert.equal(after.textChunks, undefined);
});
