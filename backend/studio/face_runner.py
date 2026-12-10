"""Face prints: aligned 112x112 face crops in, one 512-number signature per face out.

Runs in ComfyUI's Python (it has torch), never in the server: ``studio.face.embed`` starts it as a subprocess and
reads its JSON answer. The model is AdaFace ViT-Tiny (patch 8, 112 px) trained on MS1MV3, loaded from one
.safetensors file into the plain ViT below; no downloaded code runs.

    python face_runner.py < {"model": "...safetensors", "images": ["a.png", ...]}
    -> {"embeddings": [[512 floats], ...]}
"""

from __future__ import annotations

import json
import sys

import torch
from PIL import Image
from safetensors.torch import load_file
from torch import nn

DIM, DEPTH, HEADS, PATCH, SIZE, OUT = 192, 12, 3, 8, 112, 512


class Block(nn.Module):
    def __init__(self) -> None:
        super().__init__()
        self.norm1 = nn.LayerNorm(DIM, eps=1e-6)
        self.attn = nn.Module()
        self.attn.qkv = nn.Linear(DIM, DIM * 3)
        self.attn.proj = nn.Linear(DIM, DIM)
        self.norm2 = nn.LayerNorm(DIM, eps=1e-6)
        self.mlp = nn.Module()
        self.mlp.fc1 = nn.Linear(DIM, DIM * 4)
        self.mlp.fc2 = nn.Linear(DIM * 4, DIM)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        b, n, _ = x.shape
        qkv = self.attn.qkv(self.norm1(x)).reshape(b, n, 3, HEADS, DIM // HEADS).permute(2, 0, 3, 1, 4)
        a = nn.functional.scaled_dot_product_attention(qkv[0], qkv[1], qkv[2])
        x = x + self.attn.proj(a.transpose(1, 2).reshape(b, n, DIM))
        return x + self.mlp.fc2(nn.functional.gelu(self.mlp.fc1(self.norm2(x))))


class FaceViT(nn.Module):
    def __init__(self) -> None:
        super().__init__()
        self.patch_embed = nn.Module()
        self.patch_embed.proj = nn.Conv2d(3, DIM, PATCH, PATCH)
        self.cls_token = nn.Parameter(torch.zeros(1, 1, DIM))
        self.pos_embed = nn.Parameter(torch.zeros(1, (SIZE // PATCH) ** 2 + 1, DIM))
        self.blocks = nn.ModuleList(Block() for _ in range(DEPTH))
        self.norm = nn.LayerNorm(DIM, eps=1e-6)
        self.head = nn.Linear(DIM, OUT)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = self.patch_embed.proj(x).flatten(2).transpose(1, 2)
        x = torch.cat([self.cls_token.expand(x.shape[0], -1, -1), x], 1) + self.pos_embed
        for blk in self.blocks:
            x = blk(x)
        return nn.functional.normalize(self.head(self.norm(x)[:, 0]), dim=1)


def load(path: str) -> FaceViT:
    m = FaceViT()
    m.load_state_dict(load_file(path), strict=True)
    return m.eval()


def tensor(path: str) -> torch.Tensor:
    with Image.open(path) as im:
        im = im.convert("RGB").resize((SIZE, SIZE), Image.BICUBIC)
        t = torch.frombuffer(bytearray(im.tobytes()), dtype=torch.uint8).reshape(SIZE, SIZE, 3)
    return (t.permute(2, 0, 1).float() / 255.0 - 0.5) / 0.5


def main() -> None:
    req = json.load(sys.stdin)
    model = load(req["model"])
    with torch.inference_mode():
        out = model(torch.stack([tensor(p) for p in req["images"]])) if req["images"] else torch.zeros(0, OUT)
    json.dump({"embeddings": [[round(float(v), 6) for v in row] for row in out]}, sys.stdout)


if __name__ == "__main__":
    main()
