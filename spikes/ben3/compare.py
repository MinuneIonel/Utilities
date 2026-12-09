"""Side-by-side of Toolbox's current Best model (IS-Net) and BEN3 on a few photos.

Writes OUT_DIR/compare-<name>.jpg (original | IS-Net cut-out | BEN3 cut-out, on a
checkerboard) and OUT_DIR/compare.json with the CPU time of each model.
Usage: python compare.py BEN3_ONNX ISNET_ONNX IMAGES_DIR OUT_DIR
"""
import json
import sys
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort
from PIL import Image, ImageDraw

MEAN = np.array([0.485, 0.456, 0.406], np.float32)


def prep(img, n, std):
    a = np.asarray(img.convert("RGB").resize((n, n), Image.BILINEAR), np.float32) / 255
    return ((a - MEAN) / std).transpose(2, 0, 1)[None].astype(np.float32)


def stretch(m):
    lo, hi = float(m.min()), float(m.max())
    return (m - lo) / (hi - lo) if hi - lo > 0.05 else np.clip(m, 0, 1)


def run(sess, img, n, std):
    x = prep(img, n, std)
    t0 = time.time()
    y = sess.run(None, {sess.get_inputs()[0].name: x})[0]
    dt = time.time() - t0
    m = stretch(y[0, 0])
    mask = Image.fromarray((m * 255).astype(np.uint8)).resize(img.size, Image.BILINEAR)
    return mask, dt


def checker(size, s=16):
    w, h = size
    c = Image.new("RGB", size, (255, 255, 255))
    d = ImageDraw.Draw(c)
    for y in range(0, h, s):
        for x in range(0, w, s):
            if (x // s + y // s) % 2:
                d.rectangle([x, y, x + s - 1, y + s - 1], fill=(204, 204, 204))
    return c


def cutout(img, mask):
    bg = checker(img.size)
    bg.paste(img.convert("RGB"), (0, 0), mask)
    return bg


def main():
    ben3_path, isnet_path, images, out = sys.argv[1:5]
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    opts = ort.SessionOptions()
    ben3 = ort.InferenceSession(ben3_path, opts, providers=["CPUExecutionProvider"])
    isnet = ort.InferenceSession(isnet_path, opts, providers=["CPUExecutionProvider"])
    n_ben3 = ben3.get_inputs()[0].shape[2]
    report = {}
    for p in sorted(Path(images).iterdir()):
        if p.suffix.lower() not in (".jpg", ".jpeg", ".png", ".webp"):
            continue
        img = Image.open(p).convert("RGB")
        img.thumbnail((1280, 1280))
        m1, t1 = run(isnet, img, 1024, np.ones(3, np.float32))
        m2, t2 = run(ben3, img, n_ben3, np.array([0.229, 0.224, 0.225], np.float32))
        w, h = img.size
        sheet = Image.new("RGB", (w * 3, h + 28), (30, 30, 30))
        for i, (tile, label) in enumerate([(img, "original"), (cutout(img, m1), f"IS-Net (current Best) {t1:.1f}s"),
                                           (cutout(img, m2), f"BEN3 {n_ben3}px {t2:.1f}s")]):
            sheet.paste(tile, (i * w, 28))
            ImageDraw.Draw(sheet).text((i * w + 8, 8), label, fill=(255, 255, 255))
        sheet.save(out / f"compare-{p.stem}.jpg", quality=88)
        m1.save(out / f"mask-{p.stem}-isnet.png")
        m2.save(out / f"mask-{p.stem}-ben3.png")
        report[p.name] = {"isnet_cpu_s": round(t1, 2), "ben3_cpu_s": round(t2, 2)}
        print(p.name, report[p.name])
    (out / "compare.json").write_text(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
