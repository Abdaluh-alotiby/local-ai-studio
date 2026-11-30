# Adding a model

The server only downloads, loads and runs what's in [`models/registry.yaml`](../models/registry.yaml).
Clients can't add sources, URLs or graphs. Adding a model is a code change: the registry, a
workflow template, a benchmark and a test, reviewed together.

## Rules

- **`.safetensors` only.** The registry refuses `.ckpt`, `.pt`, `.pth`, `.bin` and every other
  pickle-capable format, because loading those can execute code.
- **Pinned.** Each source has a 40-character commit `revision`. Each file has its exact `size` and
  `sha256`. Downloads are verified before use, and a mismatch deletes the file.
- **License first.** Record the license and a link to it. The app shows both before every
  download. Prefer permissive licenses (Apache-2.0, MIT). Non-commercial or seat-limited licenses
  need a note in [MODEL_RESEARCH.md](MODEL_RESEARCH.md) explaining why.
- **No gated models by default.** If a model needs a Hugging Face token, set `HF_TOKEN` in the
  PC's `.env` (git-ignored) or environment. It is never sent to clients, logged or committed.
- **Measured, not guessed.** VRAM, RAM and speed claims come only from `studio.bench` runs.

## Steps

### 1. Find the exact files

Use the Hugging Face API, not the web page:

```powershell
curl.exe -s https://huggingface.co/api/models/<org>/<repo> | python -m json.tool        # sha = revision, cardData.license
curl.exe -s "https://huggingface.co/api/models/<org>/<repo>/tree/main/<folder>?expand=true"  # size, lfs.oid = sha256
```

### 2. Add it to the registry

```yaml
sources:
  my_source:
    repo: Org/Repo
    revision: <40-char commit sha>

files:
  my_model_fp8:
    source: my_source
    path: split_files/diffusion_models/my_model_fp8.safetensors
    dest: diffusion_models          # ComfyUI models sub-folder: diffusion_models, text_encoders, vae, loras, ...
    size: 12345678901
    sha256: <64 hex chars>

models:
  my-model:
    name: My Model
    kind: image                     # or video
    version: "1.0"
    provider: comfyui
    license: Apache-2.0
    license_url: https://huggingface.co/Org/Repo
    description: >-
      One or two sentences shown in the app.
    quantization: fp8 diffusion model
    files: [my_model_fp8, ...]      # files may be shared between models (e.g. a text encoder)
    tasks: [text_to_image]
    templates:
      text_to_image: my_model_t2i
    supports_negative_prompt: false
    params:                         # the ONLY parameters a client may send, with hard limits
      steps: { type: int, min: 4, max: 30, default: 8 }
      width: { type: int, min: 512, max: 2048, default: 1024, multiple_of: 16 }
      height: { type: int, min: 512, max: 2048, default: 1024, multiple_of: 16 }
    presets:
      draft: { steps: 6, width: 768, height: 768 }
      balanced: { steps: 8, width: 1024, height: 1024 }
```

`prompt`, `negative_prompt` (when supported) and `seed` are added automatically. Video models
can use `frames` with `frames_rule: "4n+1"` and a fixed `fps`. A `tasks:` list on a param limits it
to those tasks.

### 3. Add a workflow template

Start from the model's official ComfyUI template (`comfyui-workflow-templates`). Export it in
**API format**, and save it as `workflows/<template id>.json` in the format described in
[`workflows/README.md`](../workflows/README.md). Every registry param, plus `prompt` and `seed`,
must have a binding. Check that every node class exists in the running ComfyUI:

```powershell
curl.exe -s http://127.0.0.1:8188/object_info | python -c "import json,sys; print(len(json.load(sys.stdin)))"
```

Custom nodes are avoided. If one is unavoidable, pin it to a commit in `scripts/runtime.lock.json`
and document why in [DECISIONS.md](DECISIONS.md).

### 4. Test

```powershell
cd backend
uv run python -X utf8 -m pytest -q     # registry is pinned and safe; every template binds every param
uv run python -m studio.model_manager download my-model
```

`test_every_template_binds_every_param` runs for every model in the registry automatically.

### 5. Benchmark it

Add cases to `CASES` in `backend/studio/bench.py` and to the default list in
`scripts/benchmark.ps1`, then run them on real hardware, both unloaded and warm:

```powershell
.\scripts\benchmark.ps1 -Cases my-model-draft,my-model-balanced -Warm
```

Set the presets from what you measured. A preset that only works by spilling into system RAM is
too big.

### 6. End to end and docs

Run `python -m studio.e2e` with a check for the new task, if it adds one, and regenerate the API
types if schemas changed (`pnpm gen:types`). Add a section to
[MODEL_RESEARCH.md](MODEL_RESEARCH.md) with the source, revision, files, sizes, quantization,
license and measured results.

The app needs no changes. It builds its forms from `GET /api/v1/models/{id}/capabilities`.
