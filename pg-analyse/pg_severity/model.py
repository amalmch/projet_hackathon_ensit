"""Le modèle : SegFormer (Transformer de segmentation, Xie et al., 2021), version B0 (≈ 3,7 M paramètres),
assez léger pour un téléphone. Trois classes : fond, tissu sain, tissu abîmé."""
from __future__ import annotations

from . import LABELS

PRETRAINED = "nvidia/mit-b0"   # encodeur pré-entraîné ImageNet (Hugging Face)


def build(pretrained: bool = True, tiny_for_tests: bool = False):
    from transformers import SegformerConfig, SegformerForSemanticSegmentation
    kw = dict(num_labels=len(LABELS), id2label=LABELS, label2id={v: k for k, v in LABELS.items()})
    if pretrained and not tiny_for_tests:
        try:
            return SegformerForSemanticSegmentation.from_pretrained(PRETRAINED, ignore_mismatched_sizes=True, **kw), True
        except Exception as e:
            print(f"[severity] poids pré-entraînés indisponibles ({str(e)[:80]}…) : départ de zéro")
    cfg = SegformerConfig(**kw) if not tiny_for_tests else SegformerConfig(
        hidden_sizes=[16, 32, 64, 128], num_attention_heads=[1, 2, 4, 8], depths=[1, 1, 1, 1],
        decoder_hidden_size=64, **kw)   # chaque taille doit être divisible par son nombre de têtes
    return SegformerForSemanticSegmentation(cfg), False


def load(path: str):
    from transformers import SegformerForSemanticSegmentation
    m = SegformerForSemanticSegmentation.from_pretrained(path)
    m.eval()
    return m
