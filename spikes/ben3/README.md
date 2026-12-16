# BEN3 spike

Checks whether the open [BEN3](https://github.com/PramaLLC/BEN3) background model can be Toolbox's
"Best quality" option. Not part of the app.

- `export.py`: BEN3 → ONNX (512/1024 px, fp32 + fp16), same input as Toolbox's models (ImageNet
  mean/std), one 0–1 mask out. Checks the ONNX against PyTorch. Runs in the `BEN3 spike` workflow;
  the ONNX files are its `ben3-onnx` artifact, the comparison sheets its `ben3-compare` artifact.
- `compare.py`: IS-Net (current Best) vs BEN3 on a few photos.
- `bench/`: times each model with onnxruntime-web (WebGPU, WASM) and onnxruntime-node (CPU, CoreML on
  Mac, DirectML on Windows) inside Electron 45:
  `cd spikes/ben3/bench && npm install && npm run bench -- path/to/ben3-1024-fp16.onnx path/to/isnet-general-use.onnx`

License: BEN3 is MIT, and its weights include Meta's DINOv3 encoder (DINOv3 License). Built with DINOv3.
