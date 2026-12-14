import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyDrop, inputNodeFor, matchingWorkflows, payloadLabel, type MatchableWorkflow } from "../src/drop-match.ts";

const mkFile = (name: string, type = "") => ({ name, type }) as File;

const WF: MatchableWorkflow[] = [
  {
    id: "compress-image",
    form: {
      input: {
        node: 0,
        kind: "file",
        accept: "image/*,.heic,.heif",
        variants: {
          files: { type: "input.images" },
          folder: { type: "input.folder", params: { kind: "images" } },
        },
      },
      fields: [],
      action: "Compress",
      topic: "image",
    },
  },
  {
    id: "dither",
    form: {
      input: { node: 0, kind: "file", accept: "image/*,.heic,.heif" },
      fields: [],
      action: "Dither",
      topic: "image",
    },
  },
  {
    id: "trim-video",
    form: {
      input: { node: 0, kind: "file", accept: "video/*,.mkv" },
      fields: [],
      action: "Trim",
      topic: "video",
    },
  },
  {
    id: "shrink-video",
    form: {
      input: {
        node: 0,
        kind: "file",
        accept: "video/*,.mkv",
        variants: {
          files: { type: "input.videos" },
          folder: { type: "input.folder", params: { kind: "videos" } },
        },
      },
      fields: [],
      action: "Shrink",
      topic: "video",
    },
  },
  {
    id: "merge-pdfs",
    form: {
      input: { node: 0, kind: "files", accept: "application/pdf,.pdf" },
      fields: [],
      action: "Merge",
      topic: "pdf",
    },
  },
  {
    id: "split-pdf",
    form: {
      input: { node: 0, kind: "file", accept: "application/pdf,.pdf" },
      fields: [],
      action: "Split",
      topic: "pdf",
    },
  },
  {
    id: "download-video",
    form: {
      input: { node: 0, kind: "link" },
      fields: [],
      action: "Download",
      topic: "link",
    },
  },
  {
    id: "qr-code",
    form: {
      input: { node: 0, kind: "text" },
      fields: [],
      action: "Make QR",
      topic: "link",
    },
  },
  {
    id: "romanian",
    form: {
      input: { node: 0, kind: "text" },
      fields: [],
      action: "Clean",
      topic: "text",
    },
  },
];

test("inputNodeFor classifies common image, video, audio, pdf, and text files", () => {
  assert.equal(inputNodeFor(mkFile("photo.png", "image/png")), "input.file");
  assert.equal(inputNodeFor(mkFile("IMG_1234.HEIC", "")), "input.file");
  assert.equal(inputNodeFor(mkFile("clip.mkv", "")), "input.video");
  assert.equal(inputNodeFor(mkFile("song.flac", "")), "input.audio");
  assert.equal(inputNodeFor(mkFile("doc.pdf", "application/pdf")), "input.pdf");
  assert.equal(inputNodeFor(mkFile("notes.md", "")), "input.text");
  assert.equal(inputNodeFor(mkFile("archive.zip", "application/zip")), undefined);
});

test("classifyDrop detects single files, batches, mixed drops, links, and plain text", () => {
  const img = classifyDrop([mkFile("a.jpg", "image/jpeg")]);
  assert.equal(img?.kind, "files");
  assert.equal(img?.kind === "files" && img.mediaKind, "image");

  const mixed = classifyDrop([mkFile("a.jpg", "image/jpeg"), mkFile("b.mp4", "video/mp4")]);
  assert.equal(mixed?.kind === "files" && mixed.mediaKind, "mixed");

  const link = classifyDrop([], "  https://youtu.be/abc123  ");
  assert.deepEqual(link, { kind: "link", url: "https://youtu.be/abc123" });

  const txt = classifyDrop([], "Buna ziua lume");
  assert.deepEqual(txt, { kind: "text", text: "Buna ziua lume" });

  assert.equal(classifyDrop([], "   "), null);
  assert.equal(classifyDrop([mkFile("app.dmg", "application/octet-stream")]), null);
});

test("matchingWorkflows filters single vs multi files, folders, links, and text", () => {
  const oneImg = classifyDrop([mkFile("a.png", "image/png")])!;
  assert.deepEqual(
    matchingWorkflows(WF, oneImg).map((w) => w.id),
    ["compress-image", "dither"],
  );

  const manyImgs = classifyDrop([mkFile("a.png", "image/png"), mkFile("b.png", "image/png")])!;
  assert.deepEqual(
    matchingWorkflows(WF, manyImgs).map((w) => w.id),
    ["compress-image"],
  );

  const manyPdfs = classifyDrop([mkFile("1.pdf", "application/pdf"), mkFile("2.pdf", "application/pdf")])!;
  assert.deepEqual(
    matchingWorkflows(WF, manyPdfs).map((w) => w.id),
    ["merge-pdfs"],
  );

  const link = classifyDrop([], "https://example.com/video")!;
  assert.deepEqual(
    matchingWorkflows(WF, link).map((w) => w.id),
    ["download-video", "qr-code"],
  );

  const text = classifyDrop([], "Lipeste text aici")!;
  assert.deepEqual(
    matchingWorkflows(WF, text).map((w) => w.id),
    ["qr-code", "romanian"],
  );

  assert.deepEqual(
    matchingWorkflows(WF, { kind: "folder", path: "/Users/me/Photos" }).map((w) => w.id),
    ["compress-image", "shrink-video"],
  );
});

test("payloadLabel formats concise summaries", () => {
  assert.equal(payloadLabel({ kind: "folder", path: "/Users/me/Holiday" }), "Folder ready: Holiday");
  assert.equal(payloadLabel({ kind: "files", files: [mkFile("a.png"), mkFile("b.png")], mediaKind: "image" }), "2 images ready");
  assert.match(payloadLabel({ kind: "link", url: "https://example.com" }), /^Link ready: https:\/\/example\.com$/);
});
