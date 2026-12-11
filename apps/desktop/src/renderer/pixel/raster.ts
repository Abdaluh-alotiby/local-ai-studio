import type { PixelAsset, PixelFrame, PixelLayer } from '@las/types';
import { decode, encode, flood, newFrame, newLayer, transparent } from '@las/core';

export { applyRegion, colorBytes, colorHex, decode, directions, drawLine, encode, flood, id, inside, kinds,
  newAsset, newFrame, newLayer, normalize, transparent } from '@las/core';
export type { AssetKind, Color, Direction, Doc, Point, Rect, Scene } from '@las/core';

export function insertGeneratedFrames(asset: PixelAsset, anchorId: string, layers: PixelLayer[]): PixelAsset | null {
  const index = asset.frames.findIndex((frame) => frame.id === anchorId);
  const anchor = asset.frames[index];
  if (asset.approved || !anchor || !layers.length || asset.frames.length + layers.length > 48) return null;
  const inserted = layers.map((layer) => ({ ...newFrame([layer]), duration_ms: anchor.duration_ms }));
  return { ...asset, frames: [...asset.frames.slice(0, index + 1), ...inserted, ...asset.frames.slice(index + 1)] };
}

export function canvasImage(canvas: HTMLCanvasElement, width: number, height: number, layers: PixelLayer[]) {
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = false;
  const top = document.createElement('canvas');
  top.width = width;
  top.height = height;
  const topCtx = top.getContext('2d');
  if (!topCtx) return;
  for (const layer of layers) {
    if (!layer.visible || layer.rgba === null) continue;
    topCtx.putImageData(new ImageData(decode(layer.rgba, width, height), width, height), 0, 0);
    ctx.drawImage(top, 0, 0);
  }
}

export function difference(a: PixelFrame, b: PixelFrame, width: number, height: number): PixelLayer {
  const make = (f: PixelFrame) => {
    const c = document.createElement('canvas');
    canvasImage(c, width, height, f.layers);
    return c.getContext('2d')?.getImageData(0, 0, width, height).data ?? decode(null, width, height);
  };
  const before = make(a), after = make(b);
  const marked = decode(null, width, height);
  for (let i = 0; i < marked.length; i += 4) {
    if (before[i + 3] === 0 && after[i + 3] === 0) continue;
    marked.set(before.subarray(i, i + 4).some((channel, k) => channel !== after[i + k])
      ? [255, 76, 117, 255] : [after[i]!, after[i + 1]!, after[i + 2]!, 90], i);
  }
  return newLayer('Changed pixels', encode(marked));
}

export async function importPixels(file: File, width: number, height: number, conversion: boolean): Promise<PixelLayer> {
  if (file.size > 40 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    throw new Error('Choose a PNG, JPEG, or WebP under 40 MB.');
  }
  const image = await createImageBitmap(file);
  try {
    if (!conversion && (image.width !== width || image.height !== height)) {
      throw new Error(`Sprite import requires ${width} x ${height}. Use Photo conversion to resize this image.`);
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Image canvas is unavailable.');
    ctx.imageSmoothingEnabled = false;
    const scale = Math.min(width / image.width, height / image.height);
    const w = Math.max(1, Math.round(image.width * scale)), h = Math.max(1, Math.round(image.height * scale));
    ctx.drawImage(image, Math.floor((width - w) / 2), Math.floor((height - h) / 2), w, h);
    const bytes = ctx.getImageData(0, 0, width, height).data;
    if (conversion && !bytes.some((v, i) => i % 4 === 3 && v === 0)) {
      flood(bytes, width, height, { x: 0, y: 0 }, transparent, null, 32);
    }
    return newLayer(conversion ? 'Photo conversion' : 'Imported sprite', encode(bytes));
  } finally {
    image.close();
  }
}
