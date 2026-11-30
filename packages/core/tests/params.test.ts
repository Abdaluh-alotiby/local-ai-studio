import { describe, expect, it } from 'vitest';
import type { Capabilities } from '@las/types';
import { cleanParams, resolveDefaults, snapToSpec, validateParams } from '../src';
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
});
