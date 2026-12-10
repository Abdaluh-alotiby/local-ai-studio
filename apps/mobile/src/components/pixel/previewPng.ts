import { decodeBase64, encode } from '@las/core';
import type { PixelLayer } from '@las/types';

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let crc = i;
  for (let bit = 0; bit < 8; bit++) crc = (crc & 1 ? 0xedb88320 : 0) ^ (crc >>> 1);
  return crc;
});

function chunk(type: string, bytes: Uint8Array) {
  const result = new Uint8Array(bytes.length + 12);
  const view = new DataView(result.buffer);
  view.setUint32(0, bytes.length);
  for (let i = 0; i < 4; i++) result[i + 4] = type.charCodeAt(i);
  result.set(bytes, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < result.length - 4; i++) crc = crcTable[(crc ^ result[i]!) & 255]! ^ (crc >>> 8);
  view.setUint32(result.length - 4, (crc ^ 0xffffffff) >>> 0);
  return result;
}

function deflate(bytes: Uint8Array) {
  // PNG accepts uncompressed DEFLATE blocks. The preview is bounded to the on-screen size.
  const result = new Uint8Array(bytes.length + Math.ceil(bytes.length / 65535) * 5 + 6);
  const view = new DataView(result.buffer);
  result.set([0x78, 0x01]);
  let offset = 2;
  let a = 1, b = 0;
  for (let i = 0; i < bytes.length; i += 65535) {
    const block = bytes.subarray(i, i + 65535);
    result[offset] = Number(i + block.length === bytes.length);
    view.setUint16(offset + 1, block.length, true);
    view.setUint16(offset + 3, ~block.length & 65535, true);
    result.set(block, offset + 5);
    offset += block.length + 5;
    for (const value of block) {
      a = (a + value) % 65521;
      b = (b + a) % 65521;
    }
  }
  view.setUint32(offset, (b << 16) | a);
  return result;
}

export function rasterPreview(width: number, height: number, layers: PixelLayer[], longest: number,
  region = { x: 0, y: 0, width, height }) {
  const sources = layers.flatMap((layer) => layer.visible && layer.rgba ? [decodeBase64(layer.rgba)] : []);
  if (!sources.length) return undefined;
  const scale = longest / Math.max(region.width, region.height);
  const w = Math.max(1, Math.round(region.width * scale));
  const h = Math.max(1, Math.round(region.height * scale));
  const stride = w * 4 + 1;
  const rows = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const sy = region.y + Math.floor(y * region.height / h);
    for (let x = 0; x < w; x++) {
      const sx = region.x + Math.floor(x * region.width / w);
      const from = (sy * width + sx) * 4;
      const to = y * stride + x * 4 + 1;
      for (const pixels of sources) {
        const alpha = (pixels[from + 3] ?? 0) / 255;
        if (!alpha) continue;
        const previous = rows[to + 3]! / 255 * (1 - alpha);
        const combined = alpha + previous;
        for (let channel = 0; channel < 3; channel++) {
          rows[to + channel] = Math.round((pixels[from + channel]! * alpha +
            rows[to + channel]! * previous) / combined);
        }
        rows[to + 3] = Math.round(combined * 255);
      }
    }
  }
  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, w);
  headerView.setUint32(4, h);
  header.set([8, 6], 8);
  const parts = [Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
    chunk('IHDR', header), chunk('IDAT', deflate(rows)), chunk('IEND', new Uint8Array(0))];
  const png = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    png.set(part, offset);
    offset += part.length;
  }
  return `data:image/png;base64,${encode(png)}`;
}
