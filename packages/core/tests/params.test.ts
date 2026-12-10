import { describe, expect, it } from 'vitest';
import type { Capabilities } from '@las/types';
import {
  EMPTY_EXPANSION, cleanParams, dragExpandEdge, expandAllowed, framesForDuration, framesOffset, framesStep,
  isExpandModel, layoutExpansion, resolveDefaults, snapToSpec, taskNeedsImage, validateParams,
} from '../src';
import zimage from './fixtures/caps-z-image-turbo.json';
import wan5b from './fixtures/caps-wan2.2-ti2v-5b.json';
import wan14b from './fixtures/caps-wan2.2-i2v-14b.json';

// Captured from the running server (GET /api/v1/models/{id}/capabilities).
const Z = zimage as unknown as Capabilities;
const W5 = wan5b as unknown as Capabilities;
const W14 = wan14b as unknown as Capabilities;

describe('resolveDefaults', () => {
  it('applies spec defaults then the preset, like the server', () => {
    expect(resolveDefaults(W5, 'image_to_video', 'draft')).toMatchObject({ steps: 12, width: 832, height: 480, frames: 49 });
    expect(resolveDefaults(Z, 'text_to_image')).toMatchObject({ steps: 8, width: 1024, height: 1024 });
  });

  it('every preset of every installed model passes client validation', () => {
    for (const caps of [Z, W5, W14]) {
      for (const task of Object.keys(caps.tasks)) {
        for (const preset of Object.keys(caps.presets)) {
          const p = { ...resolveDefaults(caps, task as never, preset), prompt: 'a cat' };
          expect(validateParams(caps, task as never, p), `${caps.model_id} ${task} ${preset}`).toEqual({});
        }
      }
    }
  });
});

describe('validateParams', () => {
  it('mirrors the server rules', () => {
    expect(validateParams(W5, 'image_to_video', { frames: 50 })).toEqual({ frames: 'frames_rule' });
    expect(validateParams(W5, 'image_to_video', { width: 840 })).toEqual({ width: 'not_multiple' });
    expect(validateParams(W5, 'image_to_video', { steps: 9 })).toEqual({ steps: 'too_small' });
    expect(validateParams(Z, 'text_to_image', { steps: 8.5, prompt: 'x' })).toEqual({ steps: 'not_an_integer' });
    expect(validateParams(Z, 'text_to_image', {})).toEqual({ prompt: 'required' });
    expect(validateParams(Z, 'image_to_image', {})).toEqual({}); // prompt optional for i2i
    expect(validateParams(Z, 'text_to_image', { prompt: 'x', negative_prompt: 'blur' })).toEqual({ negative_prompt: 'unsupported' });
    expect(validateParams(Z, 'text_to_image', { prompt: 'x'.repeat(4001) })).toEqual({ prompt: 'too_long' });
  });

  it('validates the seed, which every model accepts outside the specs', () => {
    expect(validateParams(Z, 'text_to_image', { prompt: 'x', seed: -1 })).toEqual({});
    expect(validateParams(Z, 'text_to_image', { prompt: 'x', seed: 42 })).toEqual({});
    expect(validateParams(Z, 'text_to_image', { prompt: 'x', seed: 1.5 })).toEqual({ seed: 'invalid_seed' });
    expect(validateParams(Z, 'text_to_image', { prompt: 'x', seed: -5 })).toEqual({ seed: 'invalid_seed' });
  });
});

describe('cleanParams', () => {
  it('keeps only accepted keys, keeps a fixed seed, drops random seed and empties', () => {
    const out = cleanParams(Z, 'text_to_image', {
      prompt: 'a cat', steps: '6', width: '', seed: 7, negative_prompt: 'x', denoise: 0.5, bogus: 1,
    });
    expect(out).toEqual({ prompt: 'a cat', steps: 6, seed: 7 });
    expect(cleanParams(Z, 'text_to_image', { prompt: 'a', seed: -1 })).toEqual({ prompt: 'a' });
    expect(cleanParams(W5, 'image_to_video', { negative_prompt: 'blur' })).toEqual({ negative_prompt: 'blur' });
  });
});

describe('snapToSpec', () => {
  const frames = W5.tasks.image_to_video!.params.frames!;
  const width = W5.tasks.image_to_video!.params.width!;
  it('snaps to 4n+1, multiples and bounds', () => {
    expect(snapToSpec(frames, 50)).toBe(49);
    expect(snapToSpec(frames, 500)).toBe(121);
    expect(snapToSpec(frames, 1)).toBe(25);
    expect(snapToSpec(width, 845)).toBe(832);
    expect(snapToSpec(width, 100)).toBe(480);
    expect(snapToSpec(width, 9999)).toBe(1280);
  });

  it('snaps LTX-2.x lengths to 8n+1', () => {
    const ltx = { type: 'int', min: 49, max: 241, default: 121, frames_rule: '8n+1' } as typeof frames;
    expect(framesStep(ltx)).toBe(8);
    expect(framesStep(frames)).toBe(4);
    expect(framesStep({ frames_rule: null })).toBeNull();
    expect(snapToSpec(ltx, 120)).toBe(121);
    expect(snapToSpec(ltx, 73)).toBe(73);
    expect(snapToSpec(ltx, 77)).toBe(81);
    expect(snapToSpec(ltx, 10)).toBe(49);
    expect(snapToSpec(ltx, 999)).toBe(241);
    expect(framesForDuration(5, 24, ltx)).toMatchObject({ preset: 121, supported: true });
    expect(framesForDuration(3, 24, ltx)).toMatchObject({ preset: 73, supported: true });
  });

  it('snaps MiniMax H3 lengths to 17n+5', () => {
    const h3 = { type: 'int', min: 22, max: 124, default: 124, frames_rule: '17n+5' } as typeof frames;
    expect([framesStep(h3), framesOffset(h3), framesOffset(frames)]).toEqual([17, 5, 1]);
    expect(snapToSpec(h3, 121)).toBe(124);
    expect(snapToSpec(h3, 50)).toBe(56);
    expect(snapToSpec(h3, 1)).toBe(22);
    expect(snapToSpec(h3, 999)).toBe(124);
    expect(framesForDuration(5, 24, h3)).toMatchObject({ preset: 124, supported: true });
    expect(framesForDuration(2, 24, h3)).toMatchObject({ preset: 56, supported: true });
  });
});

describe('validateParams frame rules', () => {
  it('rejects LTX lengths that are 4n+1 but not 8n+1', () => {
    const ltxCaps = {
      ...W5,
      tasks: { text_to_video: { ...W5.tasks.image_to_video!, params: { frames: { type: 'int', min: 49, max: 241, default: 121, frames_rule: '8n+1' } } } },
    } as unknown as Capabilities;
    expect(validateParams(ltxCaps, 'text_to_video', { prompt: 'x', frames: 77 })).toEqual({ frames: 'frames_rule' });
    expect(validateParams(ltxCaps, 'text_to_video', { prompt: 'x', frames: 121 })).toEqual({});
  });
});

describe('image expand', () => {
  it('finds the expand pipeline and needs one picture', () => {
    expect(isExpandModel({ tasks: ['image_expand'] })).toBe(true);
    expect(isExpandModel({ tasks: ['image_to_image'] })).toBe(false);
    expect(taskNeedsImage('image_expand')).toBe(true);
  });

  it('moves one edge at a time and bounds the percentage in either direction', () => {
    const left = dragExpandEdge(EMPTY_EXPANSION, 'left', -20, 200);
    const top = dragExpandEdge(left, 'top', -18, 100);
    const right = dragExpandEdge(top, 'right', 240, 200);
    const bottom = dragExpandEdge(right, 'bottom', 12, 100);
    expect(bottom).toEqual({ left: 10, top: 18, right: 100, bottom: 12 });
    expect(dragExpandEdge(bottom, 'top', 24, 100).top).toBe(0);
  });

  it('requires a changed canvas within the server 4:1 limit', () => {
    const wider = { ...EMPTY_EXPANSION, left: 50, right: 50 };
    expect(expandAllowed(1024, 1024, EMPTY_EXPANSION)).toBe(false);
    expect(expandAllowed(2000, 1000, wider)).toBe(true);
    expect(expandAllowed(3000, 1000, wider)).toBe(false);
    expect(expandAllowed(1000, 3000, { ...EMPTY_EXPANSION, top: 100 })).toBe(false);
    expect(expandAllowed(1000, 3000, wider)).toBe(true);
    expect(expandAllowed(null, 1024, wider)).toBe(false);
  });

  it('previews the source and padded canvas with one scale and leaves room for handles', () => {
    const sides = { left: 80, top: 0, right: 20, bottom: 30 };
    const { canvas, source } = layoutExpansion(1200, 800, sides, 320, 440, 26);
    expect(source.width / source.height).toBeCloseTo(1.5);
    expect(source.left / source.width).toBeCloseTo(0.8);
    expect(canvas.width / source.width).toBeCloseTo(2);
    expect(canvas.height / source.height).toBeCloseTo(1.3);
    expect(canvas.left).toBeGreaterThanOrEqual(26);
    expect(canvas.left + canvas.width).toBeLessThanOrEqual(294);
  });
});
