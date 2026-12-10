/// <reference types="node" />

import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { encode, newLayer } from '@las/core';
import { rasterPreview } from '../src/components/pixel/previewPng';

function readPreview(uri: string | undefined) {
  expect(uri).toBeDefined();
  const png = Buffer.from(uri!.split(',')[1]!, 'base64');
  expect(png.subarray(0, 8)).toEqual(Buffer.of(137, 80, 78, 71, 13, 10, 26, 10));
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const length = png.readUInt32BE(33);
  expect(png.subarray(37, 41).toString('ascii')).toBe('IDAT');
  return { width, height, pixels: inflateSync(png.subarray(41, 41 + length)) };
}

describe('phone pixel preview', () => {
  it('composites alpha over a visible layer and ignores hidden layers', () => {
    const red = newLayer('Base', encode(Uint8Array.of(240, 0, 0, 255, 0, 0, 0, 0)));
    const blue = newLayer('Tint', encode(Uint8Array.of(0, 0, 240, 128, 0, 0, 0, 0)));
    const hidden = { ...red, visible: false };
    const result = readPreview(rasterPreview(2, 1, [red, blue, hidden], 2));
    expect([result.width, result.height]).toEqual([2, 1]);
    expect([...result.pixels]).toEqual([0, 120, 0, 120, 255, 0, 0, 0, 0]);
  });

  it('scales the chosen tile by nearest neighbor across a large PNG', () => {
    const layer = newLayer('Tiles', encode(Uint8Array.of(0, 0, 0, 0, 10, 20, 30, 255)));
    const { width, height, pixels } = readPreview(rasterPreview(2, 1, [layer], 160, { x: 1, y: 0, width: 1, height: 1 }));
    expect([width, height]).toEqual([160, 160]);
    expect(pixels.length).toBe(160 * (160 * 4 + 1));
    expect([...pixels.subarray(0, 9)]).toEqual([0, 10, 20, 30, 255, 10, 20, 30, 255]);
    expect([...pixels.subarray(-4)]).toEqual([10, 20, 30, 255]);
  });
});
