import type { Converter, NodeDef } from "../runtime/types";
import { ASCII_CONVERTERS, asciiConvert, asciiRender, asciiText } from "./ascii";
import { audioAnalyze } from "./analyze";
import { AUDIO_CONVERTERS, audioConvert, audioCut, audioInput, audiosInput } from "./audio";
import { ditherRecipe } from "./dither";
import { download } from "./download";
import { fileInput, imagesInput } from "./file";
import { folderInput } from "./folder";
import { imageEncode, imageTransform } from "./media";
import { mediaInspect, mediaStripMetadata } from "./metadata";
import { blend } from "./blend";
import { overlay } from "./overlay";
import { imagePalette } from "./palette";
import { imagesToPdf, PDF_CONVERTERS, pdfCompact, pdfInput, pdfMerge, pdfPages, pdfProtect, pdfsInput, pdfStamp, pdfToImages } from "./pdf";
import { SAVE_CONVERTERS, saveFile, saveImage } from "./save";
import { qrCode } from "./qr";
import { removeBackground } from "./remove-bg";
import { splitClips } from "./split";
import { syphonIn, syphonOut } from "./syphon";
import { diacritics, saveText, textInput } from "./text";
import { extractAudio, videoEncode, videoInput, videosInput, webcam } from "./video";
import { videoMuxAudio, videoQuick } from "./video-quick";

export const NODE_DEFS: NodeDef[] = [
  fileInput,
  imagesInput,
  folderInput,
  videoInput,
  videosInput,
  webcam,
  syphonIn,
  download,
  audioInput,
  audiosInput,
  pdfInput,
  pdfsInput,
  textInput,
  qrCode,
  imageTransform,
  overlay,
  blend,
  imagePalette,
  mediaInspect,
  mediaStripMetadata,
  removeBackground,
  ditherRecipe,
  asciiConvert,
  asciiRender,
  imageEncode,
  videoEncode,
  videoQuick,
  videoMuxAudio,
  splitClips,
  extractAudio,
  audioConvert,
  audioCut,
  audioAnalyze,
  asciiText,
  diacritics,
  pdfMerge,
  pdfPages,
  pdfStamp,
  pdfProtect,
  pdfCompact,
  imagesToPdf,
  pdfToImages,
  saveImage,
  saveFile,
  saveText,
  syphonOut,
];

export const REGISTRY: ReadonlyMap<string, NodeDef> = new Map(NODE_DEFS.map((d) => [d.type, d]));

export const CONVERTERS: readonly Converter[] = [...ASCII_CONVERTERS, ...AUDIO_CONVERTERS, ...PDF_CONVERTERS, ...SAVE_CONVERTERS];

export { inputNodeFor } from "../drop-match";

/** Input nodes that take several files at once (their params hold assetIds, paths and names), by the single-file node they stand for. */
export const MULTI_INPUTS: Record<string, string> = {
  "input.images": "input.file",
  "input.videos": "input.video",
  "input.audios": "input.audio",
  "input.pdfs": "input.pdf",
};

/** File chooser filter for each input node. */
export const INPUT_ACCEPT: Record<string, string> = {
  "input.file": "image/*,.heic,.heif",
  "input.images": "image/*,.heic,.heif",
  "input.video": "video/*,.mkv",
  "input.videos": "video/*,.mkv",
  "input.audio": "audio/*",
  "input.audios": "audio/*",
  "input.pdf": "application/pdf,.pdf",
  "input.pdfs": "application/pdf,.pdf",
};
