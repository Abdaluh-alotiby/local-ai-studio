import { describe, expect, it } from 'vitest';

import { applyRegion, decode, drawLine, encode, flood, insertGeneratedFrames, newAsset, newFrame, newLayer } from
  '../src/renderer/pixel/raster';

describe('pixel editing', () => {
  it('applies a candidate only inside the selected rectangle, including transparency', () => {
    const source = new Uint8ClampedArray(3 * 2 * 4);
    const candidate = new Uint8ClampedArray(source.length);
    for (let i = 0; i < source.length; i += 4) {
      source.set([20, 40, 60, 255], i);
      candidate.set([90, 70, 50, 255], i);
    }
    candidate.fill(0, 4, 8);
    const current = newLayer('Source', encode(source));
    const replacement = applyRegion(current, newLayer('Candidate', encode(candidate)), 3, 2, {
      x: 1, y: 0, width: 1, height: 2,
    });
    expect(decode(replacement.rgba, 3, 2)).toEqual(new Uint8ClampedArray([
      20, 40, 60, 255, 0, 0, 0, 0, 20, 40, 60, 255,
      20, 40, 60, 255, 90, 70, 50, 255, 20, 40, 60, 255,
    ]));
    expect(decode(current.rgba, 3, 2)).toEqual(source);
  });

  it('fills connected pixels without crossing a colour boundary', () => {
    const bytes = new Uint8ClampedArray([
      20, 40, 60, 255, 70, 10, 60, 255, 20, 40, 60, 255,
      20, 40, 60, 255, 70, 10, 60, 255, 20, 40, 60, 255,
    ]);
    flood(bytes, 3, 2, { x: 0, y: 0 }, [0, 0, 0, 0], null);
    expect([...bytes.filter((_, i) => i % 4 === 3)]).toEqual([0, 255, 255, 0, 255, 255]);
  });

  it('connects fast pointer movements without gaps', () => {
    const points: Array<[number, number]> = [];
    drawLine({ x: 4, y: 2 }, { x: 0, y: 0 }, ({ x, y }) => points.push([x, y]));
    expect(points).toEqual([[4, 2], [3, 1], [2, 1], [1, 0], [0, 0]]);
  });

  it('inserts ten generated frames after the reference and preserves the original timeline', () => {
    const asset = newAsset('Knight', 'character', 32, 32);
    const anchor = { ...newFrame(), duration_ms: 125 };
    const later = newFrame();
    asset.frames = [anchor, later];
    const layers = Array.from({ length: 10 }, (_, index) => newLayer(`Generated ${index + 1}`));
    const updated = insertGeneratedFrames(asset, anchor.id, layers);
    expect(updated?.frames[0]).toBe(anchor);
    expect(updated?.frames[11]).toBe(later);
    expect(updated?.frames.slice(1, 11).map((frame) => frame.layers[0])).toEqual(layers);
    expect(updated?.frames.slice(1, 11).map((frame) => frame.duration_ms)).toEqual(Array(10).fill(125));
    expect(asset.frames).toEqual([anchor, later]);
    expect(insertGeneratedFrames(asset, 'missing-frame', layers)).toBeNull();
    expect(insertGeneratedFrames({ ...asset, approved: true }, anchor.id, layers)).toBeNull();
  });
});
