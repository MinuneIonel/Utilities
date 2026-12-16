# BEN3 background model (Remove background → "Finest")

Toolbox's "Finest" Remove background models (`ben3-512-fp16.onnx`, `ben3-1024-fp16.onnx`) are the open
BEN3 hypothesis generator by Prama LLC (BackgroundErase), https://github.com/PramaLLC/BEN3, converted
to ONNX for Toolbox (fp16 weights). They are downloaded once, on first use, from
https://github.com/MinuneIonel/Utilities/releases/tag/models-ben3-v1 and are not part of the installer.

- BEN3 implementation and released weights: MIT License, Copyright (c) Prama LLC, as stated in the
  BEN3 README and model card ("subject to applicable third-party licensing terms").
- The weights contain Meta's DINOv3 ViT-B/16 encoder, so they are also distributed under the
  DINOv3 License, included here as DINOv3-LICENSE.md
  (https://ai.meta.com/resources/models-and-libraries/dinov3-license/).

Built with DINOv3.

## MIT License (BEN3)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or
substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES
OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
