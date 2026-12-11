"""Isolated PyTorch entry point run by the Studio worker's GPU Python."""

from __future__ import annotations

import hashlib
import json
import os
import sys
from pathlib import Path

CANVAS_REPO = "ihor-umanets/pixelsprite-canvas-v2"
ANIM_REPO = "ihor-umanets/pixelsprite-animgpt"
ANIM_FILES = ("model.safetensors", "config.json", "code/anim_model.py", "code/pixelsprite_model.py", "code/palette.npy")
CANVAS_FILES = ("model.safetensors", "config.json", "palette.json")
ANIMATION_CYCLE_FRAMES = 8
CONTINUATION_FRAMES = 10


def install(root: Path, selection: str) -> None:
    from huggingface_hub import HfApi, snapshot_download

    for repo, directory, files in ((CANVAS_REPO, "canvas", CANVAS_FILES), (ANIM_REPO, "anim", ANIM_FILES)):
        if selection not in ("all", directory):
            continue
        print(f"Resolving {repo}", flush=True)
        model = HfApi().model_info(repo, files_metadata=True)
        if not model.sha:
            raise RuntimeError(f"No immutable revision was returned for {repo}")
        local = root / directory
        snapshot_download(repo, revision=model.sha, local_dir=local, allow_patterns=list(files))
        expected = next((entry for entry in model.siblings or [] if entry.rfilename == "model.safetensors"), None)
        if expected is None or expected.lfs is None:
            raise RuntimeError(f"No published weight checksum was returned for {repo}")
        with (local / "model.safetensors").open("rb") as data:
            digest = hashlib.file_digest(data, "sha256").hexdigest()
        if digest != expected.lfs.sha256:
            raise RuntimeError(f"Weight SHA-256 mismatch for {repo}")
        if directory == "canvas":
            from pixelsprite import SpritePipeline

            # Loading on CPU primes the text encoder cache required for later offline requests.
            SpritePipeline.from_pretrained(str(local), device="cpu")
        temp = local / ".installed.tmp"
        temp.write_text(json.dumps({"repo": repo, "revision": model.sha, "sha256": digest}, indent=2), encoding="utf-8")
        temp.replace(local / "installed.json")
        print(f"Verified {repo} at {model.sha}", flush=True)


def canvas(root: Path, job: dict, stage: Path, device: str) -> None:
    from PIL import Image
    from pixelsprite import SpritePipeline

    pipeline = SpritePipeline.from_pretrained(str(root / "canvas"), device=device)
    result = pipeline.generate(job["prompt"], n=1, size=job["size"], seed=job["seed"])
    Image.fromarray(result.sprites[0], "RGBA").save(stage / "frame-000.png")


def animate(root: Path, job: dict, stage: Path, device: str) -> None:
    import numpy as np
    import torch
    from PIL import Image
    from safetensors.torch import load_file

    local = root / "anim"
    sys.path.insert(0, str(local / "code"))
    from anim_model import ACTIONS, AZIMUTHS, KINDS, AnimGPT
    from pixelsprite_model import CanvasConfig

    size = job["size"]
    cfg = json.loads((local / "config.json").read_text("utf-8"))
    model = AnimGPT(CanvasConfig.from_dict(cfg["model"])).eval()
    model.load_state_dict(load_file(str(local / "model.safetensors")))
    model.to(device)
    palette = np.load(local / "code" / "palette.npy", allow_pickle=False).astype(np.int32)
    if palette.shape != (1024, 3):
        raise RuntimeError("AnimGPT palette is not the expected 1024-colour RGB palette")
    transparent = 1024

    def tokenize(path: Path):
        with Image.open(path) as source:
            if source.size != (size, size) or source.mode != "RGBA":
                raise ValueError("AnimGPT requires a native 16 or 32 pixel RGBA sprite")
            rgba = np.asarray(source).reshape(-1, 4).astype(np.int32)
        colors, inverse = np.unique(rgba[:, :3], axis=0, return_inverse=True)
        indices = ((colors[:, None, :] - palette[None, :, :]) ** 2).sum(axis=2).argmin(axis=1)[inverse]
        indices[rgba[:, 3] < 128] = transparent
        return torch.as_tensor(indices, device=device, dtype=torch.long).unsqueeze(0)

    def tensor(value: int):
        return torch.tensor([value], device=device)

    def save(frame, i: int) -> None:
        indices = frame.detach().cpu().numpy().reshape(size, size)
        rgba = np.zeros((size, size, 4), dtype=np.uint8)
        visible = indices != transparent
        rgba[visible, :3] = palette[indices[visible]]
        rgba[visible, 3] = 255
        Image.fromarray(rgba, "RGBA").save(stage / f"frame-{i:03}.png")

    action = ("view", "walk", "punch")[job["motion"]]
    ref = tokenize(stage / "master.png")
    allowed = torch.zeros(1, 1025, dtype=torch.bool, device=device)
    allowed[0, ref[0].unique()] = True
    allowed[0, transparent] = True
    continuation = job.get("continue_from_reference", False)
    cond = dict(kind=tensor(KINDS.index("human")), action=tensor(ACTIONS.index("view")),
                az=tensor(AZIMUTHS.index(job["azimuth"])), el=tensor(0), frame=tensor(0), nfr=tensor(1),
                refk=tensor(1 if continuation else 0))
    approved = stage / "approved-view.png"
    # The published sampler stores its CUDA attention cache in bfloat16.
    with torch.inference_mode(), torch.autocast(device_type=device, dtype=torch.bfloat16, enabled=device == "cuda"):
        if continuation:
            view = ref
        elif approved.exists() and action != "view":
            view = tokenize(approved)
        else:
            view = model.sample(size, cond, ref, ref, temperature=0.8, allowed=allowed)
        if action == "view":
            save(view, 0)
            return
        num_frames = CONTINUATION_FRAMES if continuation else ANIMATION_CYCLE_FRAMES
        cond.update(action=tensor(ACTIONS.index(action)), nfr=tensor(num_frames))
        previous = view
        for i in range(num_frames):
            cond["frame"] = tensor(i)
            previous = model.sample(size, cond, ref, previous, temperature=0.8, allowed=allowed)
            save(previous, i)


def main() -> None:
    command, path, *args = sys.argv[1:]
    root = Path(path)
    os.environ["HF_HOME"] = str(root / "cache")
    if command == "install":
        install(root, args[0])
        return
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    import torch

    stage = Path(args[0])
    job = json.loads((stage / "input.json").read_text("utf-8"))
    device = "cuda" if torch.cuda.is_available() else "cpu"
    torch.manual_seed(job["seed"])
    if device == "cuda":
        torch.cuda.reset_peak_memory_stats()
    if command == "canvas":
        canvas(root, job, stage, device)
    elif command == "anim":
        animate(root, job, stage, device)
    else:
        raise ValueError(f"Unknown pixel inference command {command!r}")
    stats = {"device": device, "gpu": torch.cuda.get_device_name() if device == "cuda" else None,
             "peak_vram_bytes": torch.cuda.max_memory_allocated() if device == "cuda" else None}
    (stage / "stats.json").write_text(json.dumps(stats), encoding="utf-8")


if __name__ == "__main__":
    main()
