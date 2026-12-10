import type { PixelAsset, PixelDocument, PixelFrame, PixelLayer, PixelScene } from '@las/types';

export type AssetKind = PixelAsset['kind'];
export type Direction = NonNullable<PixelAsset['direction']>;
export const directions: Direction[] = ['front', 'back', 'left', 'right'];
export const kinds: AssetKind[] = ['character', 'view', 'animation', 'background', 'tileset', 'prop', 'effect'];
export type Point = { x: number; y: number };
export type Rect = Point & { width: number; height: number };
export type Color = readonly [number, number, number, number];
export const transparent: Color = [0, 0, 0, 0];
export type Scene = Required<PixelScene>;
export type Doc = Required<PixelDocument> & { scene: Scene; theme: Required<NonNullable<PixelDocument['theme']>> };

export function normalize(document: PixelDocument): Doc {
  return {
    assets: document.assets ?? [], selected_asset_id: document.selected_asset_id ?? null,
    dismissed: document.dismissed ?? [],
    scene: { width: 16, height: 10, grid: 16, background_id: null, placements: [], ...document.scene },
    theme: { description: '', palette: [], pixel_scale: 1, lighting: '', details: '', references: [], ...document.theme },
  };
}

export const id = () => globalThis.crypto?.randomUUID?.().replaceAll('-', '') ??
  Array.from({ length: 4 }, () => Math.floor(Math.random() * 2 ** 32).toString(16).padStart(8, '0')).join('');
export const newLayer = (name = 'Pixels', rgba: string | null = null): PixelLayer => ({ id: id(), name, visible: true, rgba });
export const newFrame = (layers = [newLayer()]): PixelFrame => ({ id: id(), duration_ms: 100, layers });

export function newAsset(name: string, kind: AssetKind, width: number, height: number): PixelAsset {
  return {
    id: id(), name, kind, width, height, pivot: { x: Math.floor(width / 2), y: height - 1 },
    frames: [newFrame()], loop: true, approved: false, direction: null, animation: null,
    master_id: null, reference_id: null, notes: '', tile_width: Math.min(width, 16), tile_height: Math.min(height, 16),
  };
}

export const colorBytes = (hex: string): Color => [
  Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16), 255,
];
export const colorHex = (bytes: Uint8ClampedArray, offset: number) =>
  '#' + [...bytes.slice(offset, offset + 3)].map((channel) => channel.toString(16).padStart(2, '0')).join('');

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function decodeBase64(value: string) {
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  const bytes = new Uint8Array(Math.floor(value.length * 3 / 4) - padding);
  for (let i = 0, j = 0; i < value.length; i += 4, j += 3) {
    const a = alphabet.indexOf(value[i]!), b = alphabet.indexOf(value[i + 1]!);
    const c = Math.max(alphabet.indexOf(value[i + 2]!), 0);
    const d = Math.max(alphabet.indexOf(value[i + 3]!), 0);
    bytes[j] = (a << 2) | (b >> 4);
    if (j + 1 < bytes.length) bytes[j + 1] = ((b & 15) << 4) | (c >> 2);
    if (j + 2 < bytes.length) bytes[j + 2] = ((c & 3) << 6) | d;
  }
  return bytes;
}

export function decode(rgba: string | null, width: number, height: number): Uint8ClampedArray<ArrayBuffer> {
  const bytes = new Uint8ClampedArray(width * height * 4);
  if (rgba) bytes.set(decodeBase64(rgba));
  return bytes;
}

export function encode(bytes: Uint8Array | Uint8ClampedArray): string {
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 12_288) {
    let chunk = '';
    for (let i = offset; i < Math.min(offset + 12_288, bytes.length); i += 3) {
      const a = bytes[i]!, b = bytes[i + 1] ?? 0, c = bytes[i + 2] ?? 0;
      chunk += alphabet[a >> 2]! + alphabet[((a & 3) << 4) | (b >> 4)]!;
      chunk += i + 1 < bytes.length ? alphabet[((b & 15) << 2) | (c >> 6)]! : '=';
      chunk += i + 2 < bytes.length ? alphabet[c & 63]! : '=';
    }
    chunks.push(chunk);
  }
  return chunks.join('');
}

export const inside = (p: Point, rect: Rect | null) => !rect ||
  (p.x >= rect.x && p.x < rect.x + rect.width && p.y >= rect.y && p.y < rect.y + rect.height);

export function drawLine(start: Point, end: Point, draw: (p: Point) => void) {
  let { x, y } = start;
  const dx = Math.abs(end.x - x), dy = -Math.abs(end.y - y);
  const sx = x < end.x ? 1 : -1, sy = y < end.y ? 1 : -1;
  let error = dx + dy;
  for (;;) {
    draw({ x, y });
    if (x === end.x && y === end.y) return;
    const twice = 2 * error;
    if (twice >= dy) { error += dy; x += sx; }
    if (twice <= dx) { error += dx; y += sy; }
  }
}

export function applyRegion(current: PixelLayer, candidate: PixelLayer, width: number, height: number, r: Rect): PixelLayer {
  const result = decode(current.rgba, width, height);
  const source = decode(candidate.rgba, width, height);
  for (let y = r.y; y < r.y + r.height; y++) {
    const offset = (y * width + r.x) * 4;
    result.set(source.subarray(offset, offset + r.width * 4), offset);
  }
  return { ...current, rgba: encode(result) };
}

export function flood(bytes: Uint8ClampedArray, width: number, height: number, start: Point,
  replacement: Color, limit: Rect | null, tolerance = 0) {
  if (!inside(start, limit)) return;
  const origin = start.y * width + start.x;
  const target = bytes.slice(origin * 4, origin * 4 + 4);
  const seen = new Uint8Array(width * height);
  const pending = [origin];
  seen[origin] = 1;
  while (pending.length) {
    const index = pending.pop();
    if (index === undefined) break;
    const x = index % width, y = Math.floor(index / width);
    const offset = index * 4;
    if (!inside({ x, y }, limit) || target.some((channel, i) => Math.abs(channel - bytes[offset + i]!) > tolerance)) continue;
    bytes.set(replacement, offset);
    for (const adjacent of [x > 0 ? index - 1 : -1, x + 1 < width ? index + 1 : -1,
      y > 0 ? index - width : -1, y + 1 < height ? index + width : -1]) {
      if (adjacent >= 0 && !seen[adjacent]) {
        seen[adjacent] = 1;
        pending.push(adjacent);
      }
    }
  }
}
