"""Private pixel projects and native-resolution PNG exports."""

from __future__ import annotations

import base64
import json
from io import BytesIO
from typing import Annotated, Literal
from zipfile import ZIP_DEFLATED, ZipFile

from PIL import Image
from pydantic import BaseModel, ConfigDict, Field, model_validator

PixelId = Annotated[str, Field(pattern=r"^[0-9a-f]{32}$")]
Color = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]
Direction = Literal["front", "back", "left", "right"]
AssetKind = Literal["character", "view", "animation", "background", "tileset", "prop", "effect"]
PROJECT_LIMIT = 12_000_000
PROJECT_PREFIX = "pixel:project:"


def pixel_job_key(project_id: str, job_id: str = "") -> str:
    return f"pixel:job:{project_id}:{job_id}"


class PixelRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PixelPoint(PixelRecord):
    x: int = Field(ge=0, le=4096)
    y: int = Field(ge=0, le=4096)


class PixelLayer(PixelRecord):
    id: PixelId
    name: str = Field(min_length=1, max_length=80)
    visible: bool
    rgba: str | None = Field(max_length=5_600_000)


class PixelFrame(PixelRecord):
    id: PixelId
    duration_ms: int = Field(ge=16, le=60_000)
    layers: list[PixelLayer] = Field(min_length=1, max_length=12)


class PixelAsset(PixelRecord):
    id: PixelId
    name: str = Field(min_length=1, max_length=100)
    kind: AssetKind
    width: int = Field(ge=1, le=1024)
    height: int = Field(ge=1, le=1024)
    pivot: PixelPoint
    frames: list[PixelFrame] = Field(min_length=1, max_length=48)
    loop: bool
    approved: bool
    direction: Direction | None
    animation: str | None = Field(max_length=80)
    master_id: PixelId | None
    reference_id: PixelId | None
    notes: str = Field(max_length=1000)
    tile_width: int = Field(ge=1, le=1024)
    tile_height: int = Field(ge=1, le=1024)

    @model_validator(mode="after")
    def check_image(self) -> PixelAsset:
        if self.pivot.x > self.width or self.pivot.y > self.height:
            raise ValueError("The pivot must be within the canvas edges")
        if len({f.id for f in self.frames}) != len(self.frames):
            raise ValueError("Frame IDs must be unique within the asset")
        expected = self.width * self.height * 4
        for frame in self.frames:
            if len({layer.id for layer in frame.layers}) != len(frame.layers):
                raise ValueError("Layer IDs must be unique within the frame")
            for layer in frame.layers:
                if layer.rgba is None:
                    continue
                if len(layer.rgba) != ((expected + 2) // 3) * 4 or len(
                    base64.b64decode(layer.rgba, validate=True)
                ) != expected:
                    raise ValueError("Layer pixels must match the canvas size")
        return self


class PixelReference(PixelRecord):
    asset_id: PixelId
    guide: str = Field(max_length=300)


class PixelTheme(PixelRecord):
    description: str = Field(default="", max_length=900)
    palette: list[Color] = Field(default_factory=list, max_length=32)
    pixel_scale: int = Field(default=1, ge=1, le=32)
    lighting: str = Field(default="", max_length=180)
    details: str = Field(default="", max_length=400)
    references: list[PixelReference] = Field(default_factory=list, max_length=20)


class PixelPlacement(PixelRecord):
    id: PixelId
    asset_id: PixelId
    x: int = Field(ge=0, le=4096)
    y: int = Field(ge=0, le=4096)
    layer: Literal["tile", "object"]
    tile_x: int = Field(ge=0, le=1024)
    tile_y: int = Field(ge=0, le=1024)
    direction: Direction


class PixelScene(PixelRecord):
    width: int = Field(default=16, ge=1, le=64)
    height: int = Field(default=10, ge=1, le=64)
    grid: int = Field(default=16, ge=1, le=64)
    background_id: PixelId | None = None
    placements: list[PixelPlacement] = Field(default_factory=list, max_length=4096)


class PixelDocument(PixelRecord):
    theme: PixelTheme = Field(default_factory=PixelTheme)
    assets: list[PixelAsset] = Field(default_factory=list, max_length=150)
    scene: PixelScene = Field(default_factory=PixelScene)
    selected_asset_id: PixelId | None = None
    dismissed: list[PixelId] = Field(default_factory=list, max_length=3000)

    @model_validator(mode="after")
    def check_references(self) -> PixelDocument:
        assets = {asset.id: asset for asset in self.assets}
        if len(assets) != len(self.assets):
            raise ValueError("Asset IDs must be unique within the project")
        refs = [ref.asset_id for ref in self.theme.references]
        if len(set(refs)) != len(refs) or any(key not in assets or not assets[key].approved for key in refs):
            raise ValueError("Only approved assets can be pinned as theme references")
        links = [self.selected_asset_id, self.scene.background_id]
        links.extend(x for a in self.assets for x in (a.master_id, a.reference_id))
        links.extend(p.asset_id for p in self.scene.placements)
        if any(key is not None and key not in assets for key in links):
            raise ValueError("An asset reference is outside this project")
        if len({p.id for p in self.scene.placements}) != len(self.scene.placements):
            raise ValueError("Scene placement IDs must be unique")
        if len(self.model_dump_json()) > PROJECT_LIMIT:
            raise ValueError("Project exceeds the 12 MB document limit")
        return self


def composite(asset: PixelAsset, frame: PixelFrame) -> Image.Image:
    size = (asset.width, asset.height)
    result = Image.new("RGBA", size)
    for layer in frame.layers:
        if layer.visible and layer.rgba is not None:
            result.alpha_composite(Image.frombytes("RGBA", size, base64.b64decode(layer.rgba, validate=True)))
    return result


def export_assets(document: PixelDocument, selected: str | None = None) -> bytes:
    assets = [asset for asset in document.assets if selected is None or asset.id == selected]
    if not assets:
        raise ValueError("There are no assets to export")
    sheet_width = max(asset.width * len(asset.frames) for asset in assets)
    sheet_height = sum(asset.height for asset in assets)
    if sheet_width > 16384 or sheet_height > 16384 or sheet_width * sheet_height > 32_000_000:
        raise ValueError("The combined sheet is too large. Export individual assets.")
    sheet = Image.new("RGBA", (sheet_width, sheet_height))
    manifest: dict = {
        "version": 1, "sheet": "spritesheet.png", "width": sheet.width, "height": sheet.height,
        "origin": "top-left", "pivot_space": "frame-local pixel edges", "duration_unit": "ms",
        "animations": [], "tilesets": [], "scene": document.scene.model_dump(),
    }

    def add_image(archive: ZipFile, name: str, image: Image.Image) -> None:
        data = BytesIO()
        image.save(data, format="PNG")
        archive.writestr(name, data.getvalue())

    out = BytesIO()
    y = 0
    with ZipFile(out, "w", ZIP_DEFLATED) as archive:
        for row, asset in enumerate(assets):
            frames = []
            for order, frame in enumerate(asset.frames):
                image = composite(asset, frame)
                x = order * asset.width
                sheet.paste(image, (x, y))
                path = f"frames/{asset.id}/{order + 1:03}.png"
                add_image(archive, path, image)
                frames.append({"id": frame.id, "order": order, "file": path, "duration_ms": frame.duration_ms,
                               "rect": {"x": x, "y": y, "width": asset.width, "height": asset.height},
                               "pivot": asset.pivot.model_dump()})
            manifest["animations"].append({
                "id": asset.id, "name": asset.animation or asset.name, "kind": asset.kind, "row": row,
                "direction": asset.direction, "loop": asset.loop, "reference_id": asset.reference_id,
                "frames": frames,
            })
            if asset.kind == "tileset":
                manifest["tilesets"].append({
                    "asset_id": asset.id, "file": frames[0]["file"],
                    "tile_width": asset.tile_width, "tile_height": asset.tile_height,
                    "columns": asset.width // asset.tile_width, "rows": asset.height // asset.tile_height,
                })
            y += asset.height
        add_image(archive, "spritesheet.png", sheet)
        archive.writestr("spritesheet.json", json.dumps(manifest, indent=2))
    return out.getvalue()
