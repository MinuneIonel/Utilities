"""Convert the open BEN3 model (PramaLLC/BEN3, MIT + DINOv3 License) to ONNX for Toolbox.

The exported graph takes the same input as Toolbox's other background models
(1x3xNxN, RGB 0-1 minus ImageNet mean, divided by ImageNet std) and returns one
0-1 mask (1x1xNxN): the sigmoid and the pick of the best of BEN3's 3 candidate
masks happen inside the graph. One file per size, fp32 and fp16 (fp16 weights,
fp32 input/output).

Usage: python export.py OUT_DIR [sizes...]
"""
import hashlib
import json
import sys
import time
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
import torch
from huggingface_hub import hf_hub_download
from onnx import helper, numpy_helper

from ben3.model import DPTSegmentation

REPO = "PramaLLC/BEN3"
REVISION = "7b3e49e2b12e5ea3fc18ca52a410dc9fe3e9f538"  # Hugging Face commit checked on 2026-12-09


class Ben3Mask(torch.nn.Module):
    def __init__(self, net):
        super().__init__()
        self.net = net

    def forward(self, x):
        masks, scores = self.net(x)  # (B,3,N,N) logits, (B,3) quality scores
        best = scores.argmax(dim=1)  # (B,)
        idx = best.view(-1, 1, 1, 1).expand(-1, 1, masks.shape[2], masks.shape[3])
        return torch.sigmoid(torch.gather(masks, 1, idx))


def weights_fp16(m):
    """Stores the big float weights as fp16 with a Cast back to fp32 after each one.
    Halves the download; ONNX Runtime folds the casts when it loads the model, so it
    computes in fp32 like the original."""
    g = m.graph
    keep, casts = [], []
    for t in g.initializer:
        if t.data_type == onnx.TensorProto.FLOAT and np.prod(t.dims) >= 1024:
            a = numpy_helper.to_array(t).astype(np.float16)
            h = numpy_helper.from_array(a, t.name + "_fp16")
            keep.append(h)
            casts.append(helper.make_node("Cast", [h.name], [t.name], to=onnx.TensorProto.FLOAT, name=t.name + "_cast"))
        else:
            keep.append(t)
    del g.initializer[:]
    g.initializer.extend(keep)
    nodes = casts + list(g.node)
    del g.node[:]
    g.node.extend(nodes)
    return m


def full_fp16(src, dst):
    """Everything in fp16 (faster on GPUs), fp32 input and output. May not convert."""
    from onnxruntime.transformers.float16 import convert_float_to_float16
    m = onnx.load(src)
    onnx.save(convert_float_to_float16(m, keep_io_types=True, op_block_list=["Cos", "Sin", "Range", "ArgMax"]), dst)


def sha256(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main():
    out = Path(sys.argv[1])
    sizes = [int(s) for s in sys.argv[2:] if s.isdigit()] or [512, 1024]
    out.mkdir(parents=True, exist_ok=True)
    ckpt = hf_hub_download(REPO, "ben3.pth", revision=REVISION)
    print("checkpoint", ckpt, Path(ckpt).stat().st_size, "bytes")
    net = DPTSegmentation().eval()
    # Plain attention exports to every ONNX runtime; the result is the same.
    net.encoder.config._attn_implementation = "eager"
    net.load_state_dict(torch.load(ckpt, map_location="cpu", weights_only=True), strict=True)
    model = Ben3Mask(net).eval()
    print("parameters", sum(p.numel() for p in net.parameters()))

    report = {"revision": REVISION, "files": {}}
    rng = np.random.default_rng(0)
    mean = np.array([0.485, 0.456, 0.406], np.float32).reshape(1, 3, 1, 1)
    std = np.array([0.229, 0.224, 0.225], np.float32).reshape(1, 3, 1, 1)
    for n in sizes:
        # A smooth random picture, normalised the way Toolbox will feed it.
        img = rng.random((1, 3, n // 32, n // 32), dtype=np.float32)
        img = torch.nn.functional.interpolate(torch.from_numpy(img), size=(n, n), mode="bilinear").numpy()
        x = (img - mean) / std
        with torch.inference_mode():
            t0 = time.time()
            ref = model(torch.from_numpy(x)).numpy()
            torch_s = time.time() - t0

        f32 = out / f"ben3-{n}.onnx"
        torch.onnx.export(model, (torch.from_numpy(x),), str(f32), input_names=["input"], output_names=["mask"],
                          opset_version=17, do_constant_folding=True, dynamo=False)
        m = onnx.load(str(f32))
        onnx.checker.check_model(m)
        f16 = out / f"ben3-{n}-fp16.onnx"
        onnx.save(weights_fp16(m), str(f16))
        files = [f32, f16]
        del m
        if "--full-fp16" in sys.argv:
            full = out / f"ben3-{n}-fp16full.onnx"
            try:
                full_fp16(str(f32), str(full))
                files.append(full)
            except Exception as e:
                print("full fp16 conversion failed:", e)

        for f in files:
            try:
                sess = ort.InferenceSession(str(f), providers=["CPUExecutionProvider"])
            except Exception as e:
                print(f.name, "does not load:", str(e)[:300])
                report["files"][f.name] = {"error": str(e)[:300]}
                f.unlink()
                continue
            sess.run(None, {"input": x})  # warm-up
            t0 = time.time()
            got = sess.run(None, {"input": x})[0]
            ort_s = time.time() - t0
            diff = float(np.abs(got - ref).max())
            agree = float(((got > 0.5) == (ref > 0.5)).mean())
            ops = sorted({node.op_type for node in onnx.load(str(f), load_external_data=False).graph.node})
            report["files"][f.name] = {
                "size": n, "bytes": f.stat().st_size, "sha256": sha256(f),
                "max_abs_diff_vs_torch": diff, "mask_agreement": agree,
                "ort_cpu_seconds": round(ort_s, 3), "torch_cpu_seconds": round(torch_s, 3), "ops": ops,
            }
            print(f.name, json.dumps(report["files"][f.name], indent=None)[:400])
            del sess
    rp = out / "report.json"
    if rp.exists():  # one run per size: merge
        old = json.loads(rp.read_text())
        old["files"].update(report["files"])
        report = old
    rp.write_text(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
