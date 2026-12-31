import type { DreamerChatBody, Job, JobBody, Model } from '@las/types';
import { describe, expect, it, vi } from 'vitest';

import { DreamerSession } from '../src';

function job(id: string, task: Job['task'], output_text?: string): Job {
  return {
    id, task, model_id: 'test-model', preset: null, params: {}, input_media_ids: [], template: 'test',
    status: 'completed', stage: 'completed', priority: 0, progress: null, step: null, total_steps: null,
    sampler_index: null, sampler_count: null, queue_position: null, attempts: 1, error: null, result_media_ids: [],
    output_text, timings: null, retry_of: null, created_at: '', started_at: null, finished_at: null,
  };
}

function model(id: string, tasks: Model['tasks'], is_default: boolean): Model {
  return {
    id, tasks, is_default, kind: id === 'video' ? 'video' : 'image', name: id, version: '1',
    provider: 'comfyui', license: 'test', description: '', quantization: '', installed: true, resident: false,
    registry_defaults: [], download_bytes: 0, missing_bytes: 0, download: null, license_url: '',
  };
}

function setup() {
  const ready = job('load', 'dreamer_load');
  const reply = job('chat', 'dreamer_chat', 'What would you like to discuss?');
  const api = {
    loadDreamer: vi.fn(async () => ({ job: ready })),
    chatDreamer: vi.fn(async (_body: DreamerChatBody) => ({ job: reply })),
    dreamerJob: vi.fn(async (id: string) => id === ready.id ? ready : reply),
    models: vi.fn(async () => ({ defaults: {}, items: [
      model('alternate-image', ['text_to_image'], false),
      model('default-image', ['text_to_image'], true),
      model('video', ['text_to_video'], true),
    ] })),
    createJob: vi.fn(async (body: JobBody, _key: string) => ({ job: job('generation', body.task), created: true })),
  };
  return { api, session: new DreamerSession(api, () => 'test-key') };
}

describe('The Dreamer', () => {
  it('requires manual Load and keeps normal chat text-only on each visit', async () => {
    const { api, session } = setup();
    expect(await session.send('Hello', undefined)).toBe(false);
    expect(api.loadDreamer).not.toHaveBeenCalled();
    expect(api.chatDreamer).not.toHaveBeenCalled();
    await session.load();
    expect(await session.send('Could you make an image?', undefined)).toBe(true);
    expect(api.chatDreamer).toHaveBeenCalledOnce();
    expect(api.createJob).not.toHaveBeenCalled();
    expect(session.snapshot().messages[1]?.text).toContain('discuss');
    session.reset();
    expect(await session.send('Hello again', undefined)).toBe(false);
  });

  it('routes only explicit tool actions to installed models and preserves chat turns', async () => {
    const { api, session } = setup();
    await session.load();
    await session.send('Hello', undefined);
    await session.send('A purple moon', undefined, 'image');
    await session.send('/video A rotating planet', undefined);
    await session.send('You mentioned a discussion', undefined);
    expect(api.createJob).toHaveBeenNthCalledWith(1, {
      task: 'text_to_image', model_id: 'default-image', params: { prompt: 'A purple moon' }, input_media_ids: [],
    }, 'test-key');
    expect(api.createJob).toHaveBeenNthCalledWith(2, {
      task: 'text_to_video', model_id: 'video', params: { prompt: 'A rotating planet' }, input_media_ids: [],
    }, 'test-key');
    expect(api.chatDreamer.mock.calls[1]?.[0].turns.map((turn) => turn.role)).toEqual(['user', 'assistant', 'user']);
    expect(await session.send('/image', undefined)).toBe(false);
    expect(api.createJob).toHaveBeenCalledTimes(2);
  });
});
