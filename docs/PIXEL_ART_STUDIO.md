# Pixel Art Studio

Open **More → Pixel Art Studio** in Local AI Studio Desktop. Use **Back to More** to return to Studio. Pixel projects, edits, and generation requests live in the same account-scoped SQLite database as the rest of Studio. The server saves each edit against the current project revision and rejects changes to approved snapshots.

## Open the phone workspace

In the iOS or Android app, open **Settings**, then **Studio → Pixel Art Studio**. Create a project or open one saved from desktop. In the editor, draw with a finger, use the phone photo picker to import a sprite or convert a photo, and manage frames and layers. The **Generate** panel uses the same models and queue as desktop. Use **Scene** to place assets and **Export project ZIP** to share the spritesheet, manifest and frames through the phone's share sheet.

## Start the desktop workspace

From the checkout in Windows PowerShell, run the backend using the same configuration as your existing Studio. Start a second terminal for the desktop app.

```powershell
Set-Location -LiteralPath 'D:\projects\Local AI Studio'
uv run --project backend python -m studio.supervisor --no-qr
```

```powershell
Set-Location -LiteralPath 'D:\projects\Local AI Studio'
pnpm --filter @las/desktop dev
```

For a production renderer build, run `pnpm --filter @las/desktop build`. After the app connects, sign in if the server is running in account mode. Manual editing, local file import, scene composition and export work without any native sprite model installed. Installed Studio text-to-image models can generate candidates through **Image model → conversion**.

## Acquire the native models

Run these commands from the checkout in regular Windows PowerShell with network access. They create a dedicated GPU environment for Pixel Art Studio. The model manager verifies the model weight hashes against the Hub metadata, records the resolved revisions, and primes the Canvas text encoder cache. If the AnimGPT page requires access, authenticate through Hugging Face before installing that model.

```powershell
uv venv --python 3.12 data/runtime/pixelsprite/.venv
$pixelPython = (Resolve-Path 'data/runtime/pixelsprite/.venv/Scripts/python.exe').Path
uv pip install --python "$pixelPython" torch --index-url https://download.pytorch.org/whl/cu128
uv pip install --python "$pixelPython" 'pixelsprite @ git+https://github.com/umanets/pixelsprite' safetensors
& $pixelPython -c "import torch; print(torch.cuda.is_available()); print(torch.cuda.get_device_name() if torch.cuda.is_available() else 'CPU')"
uv run --project backend python -m studio.model_manager pixel-download canvas
uv run --project backend python -m studio.model_manager pixel-download anim
```

A separately installed Python can be selected with `LAS_PIXEL_PYTHON`. The gateway and worker must use the same path. Models, their revision manifests, and the encoder cache are stored under the configured Studio model directory in `pixel-art`. After setup the native runner uses offline Hugging Face and Transformers settings.

| Model | Studio workflow | License and limits |
| --- | --- | --- |
| [Canvas v2](https://huggingface.co/ihor-umanets/pixelsprite-canvas-v2) | Native 16×16 or 32×32 RGBA sprite generation from written direction and style notes | Weights are CC BY-NC 4.0. The model card identifies 24×24 as a window in a 32×32 canvas. Studio offers the two native sizes. |
| [AnimGPT](https://huggingface.co/ihor-umanets/pixelsprite-animgpt) | Humanoid views, eight-frame walks, and eight-frame punch requests from an approved master | The publisher labels weights non-commercial and identifies Qwen Research License terms in the training data. Facing values are front 0°, left 90°, back 180°, and right 270°. Accessories and silhouettes can drift. |
| [LiliPixel V1 190M](https://huggingface.co/Pinkstack/LiliPixel-V1-190M) | Optional model under evaluation | Its publisher lists OpenMDW 1.1. This checkout does not offer it as a generator or claim compatibility with AnimGPT. |

## Create and review a character

1. Create a project and save its theme, palette, scale, lighting and style details. Create a 32×32 **character** asset. Import a matching PNG, draw on the canvas, or queue a native Canvas v2 candidate. **Photo conversion** fits a normal JPEG, PNG or WebP into the canvas with nearest-neighbour sampling. Its basic background removal uses the corner colour and can require cleanup with **Clear area**.
2. Review a candidate alongside the current frame. Choose **Save as new asset**, **Insert as frame**, **Insert as layer**, **Replace frame**, **Apply inside selection**, or **Discard**. Applying inside a selection copies only the selected pixels from the candidate to the active layer. Conversion models generate a full candidate first.
3. Click **Approve snapshot** to retain an immutable version. Use **Duplicate to edit** for an editable variant. Pin an approved asset and write the style properties it should guide. Canvas v2 and Studio conversion models consume written guidance in this workflow. AnimGPT consumes the approved sprite and, when linked, the matching approved initial view.
4. On the approved humanoid master, click **Generate four views**. Each direction queues its own job. Review and approve the views independently. Click **Queue four walks** on the master to queue one walk per direction with the available approved views. To generate a punch, create an **animation** asset, select the master and right-facing direction, then choose **Punch**. Select **Review sequence** to inspect frames before explicitly applying a sequence or a single frame.
5. Use the timeline to play, step, insert, reorder, or delete frames. Set per-frame duration, use **Undo** to recover a deletion, and use **Compare** to see adjacent frames, a previous edit, or the approved reference at the same dimensions. The pivot marker defines the frame-local ground anchor. Use the **Pivot** tool to adjust it in a draft.

## Assemble and export a scene

Create background, tileset, prop and effect assets with their own dimensions. Select **Test scene** to assign a background, set the tile grid, and paint cells with a tileset brush. Choose the source tile by column and row. Use **object** to place props, animated effects or a character. The placed item controls set facing, move or remove the placement, and open the original asset. **Play scene** previews the selected character direction and looping effects together.

Export one asset or the current project as a ZIP. It includes standalone RGBA PNGs, `spritesheet.png`, and `spritesheet.json`. Each exported asset occupies one sheet row, with its frames ordered left to right. Different sizes use their own row heights. The manifest includes each frame's pixel rectangle, duration in milliseconds, and pivot relative to the frame's top-left pixel edge. Sheet coordinates start at the top-left. Empty cells are transparent. The JSON includes the tileset grid and saved scene placements.

## Verify

```powershell
pnpm lint
pnpm typecheck
pnpm test
uv run --project backend ruff check backend
uv run --project backend pytest backend/tests/test_pixel.py
```

For a real acceptance run, use a native 32×32 humanoid with an asymmetric accessory, generate four views and four walks, then request a right punch. Repeat at native 16×16. Inspect individual frame PNGs and the sheet at nearest-neighbour zoom. Check accessory placement, face, silhouette, palette, feet sliding and the loop seam. The worker records total seconds and the GPU name and PyTorch peak allocated VRAM in output metadata when CUDA was used. Test fallback image conversion separately.

The Windows test machine detected the RTX 5080 with 16,303 MiB and CUDA available. This session could not resolve Hugging Face, and the native sprite runtime and weights were absent. Native inference, the LiliPixel pairing, identity quality, motion quality, duration and peak VRAM therefore remain unmeasured. Fixture exports exercise storage, PNG alpha, frame order, timing, rectangles, and queue handoff using synthetic art.

The disposable-account browser run exercised project reopen, manual edits while a shared job was queued, explicit candidate approval, frame delete and undo, ZIP export, scene placement, and tile edits that propagated to both placements. The exported fixture uses two copies of a test sprite with a coral shoulder accent and includes individual PNGs, a 64×32 RGBA sheet, and matching JSON.
