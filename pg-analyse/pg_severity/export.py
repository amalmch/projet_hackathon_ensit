"""Export ONNX du Transformer (pour le téléphone de Chaima : ONNX Runtime Mobile, ou conversion TFLite).

    python -m pg_severity.export --model models/severity --out models/severity.onnx
"""
from __future__ import annotations

import argparse
from pathlib import Path


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default="models/severity")
    ap.add_argument("--out", default="models/severity.onnx")
    ap.add_argument("--size", type=int, default=256)
    a = ap.parse_args(argv)
    import torch
    from .model import load
    m = load(a.model)

    class Wrap(torch.nn.Module):
        def __init__(self, inner):
            super().__init__()
            self.inner = inner

        def forward(self, x):
            return self.inner(pixel_values=x).logits

    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(Wrap(m).eval(), torch.randn(1, 3, a.size, a.size), a.out, input_names=["image"],
                      output_names=["logits"], opset_version=17, dynamo=False)
    print(f"ONNX : {a.out} ({Path(a.out).stat().st_size/1e6:.1f} Mo)")


if __name__ == "__main__":
    main()
