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

function setup(conversationId?: string) {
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
    recordDreamerGeneration: vi.fn(async (_conversationId: string, _jobId: string) => undefined),
  };
  return { api, session: new DreamerSession(api, () => 'test-key', conversationId) };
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

  it('opens saved messages before Load and sends only the new turn to the saved conversation', async () => {
    const { api, session } = setup('conversation');
    session.restore([
      { id: 'first', role: 'user', text: 'What is pictured?', image_id: 'photo' },
      { id: 'second', role: 'assistant', text: 'A flower.' },
      { id: 'third', role: 'assistant', text: '', job_id: 'earlier-generation' },
    ]);
    expect(session.snapshot().messages[0]).toMatchObject({ id: 'first', imageId: 'photo' });
    expect(session.snapshot().messages[2]).toMatchObject({ jobId: 'earlier-generation' });
    expect(await session.send('Follow-up', undefined)).toBe(false);
    await session.load();
    expect(await session.send('Follow-up', undefined)).toBe(true);
    expect(api.chatDreamer).toHaveBeenCalledWith({
      conversation_id: 'conversation', load_id: 'load', turns: [{ role: 'user', text: 'Follow-up' }],
    }, 'test-key');
    expect(await session.send('/image A red flower', undefined)).toBe(true);
    expect(api.recordDreamerGeneration).toHaveBeenCalledWith('conversation', 'generation');
  });

  it('resumes a saved pending reply without loading the model or submitting again', async () => {
    const { api, session } = setup('conversation');
    session.restore([{ id: 'first', role: 'user', text: 'Hello' }], 'chat');
    expect(session.snapshot().pending).toBe('chat');
    await vi.waitFor(() => expect(session.snapshot().messages[1]?.role).toBe('assistant'));
    expect(api.dreamerJob).toHaveBeenCalledWith('chat');
    expect(api.loadDreamer).not.toHaveBeenCalled();
    expect(api.chatDreamer).not.toHaveBeenCalled();
  });
});
