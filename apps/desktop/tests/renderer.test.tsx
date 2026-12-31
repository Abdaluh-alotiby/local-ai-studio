// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Job } from '@las/types';

import { JobCard } from '../src/renderer/components';
import { ar, en, setupI18n } from '../src/renderer/i18n';
import { confirmDialog, useStudio } from '../src/renderer/lib';
import Dreamer from '../src/renderer/screens/Dreamer';
import { Dialogs, Progress } from '../src/renderer/ui';

function keys(o: object, prefix = ''): string[] {
  return Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${prefix}${k}.`) : [`${prefix}${k}`]));
}

const job = (p: Partial<Job>): Job => ({
  id: 'j1', task: 'text_to_image', model_id: 'z-image-turbo', preset: 'balanced', params: { prompt: 'a cat' }, input_media_ids: [],
  template: 't', status: 'generating', stage: 'generating', priority: 0, progress: 0.5, step: 4, total_steps: 8, sampler_index: 0,
  sampler_count: 1, queue_position: null, attempts: 1, error: null, result_media_ids: [], timings: null, retry_of: null,
  created_at: '2026-11-29T10:00:00Z', started_at: null, finished_at: null, ...p,
} as Job);

beforeAll(() => {
  setupI18n('en');
  (window as unknown as { las: unknown }).las = { startDrag: () => undefined, media: async () => ({ ok: true, data: true }) };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  act(() => useStudio.getState().set({ conn: null, previews: {}, screen: 'create' }));
});

describe('i18n', () => {
  it('Arabic has exactly the English keys', () => {
    expect(keys(ar).sort()).toEqual(keys(en).sort());
  });

  it('Arabic flips the document direction', async () => {
    const { changeLanguage } = await import('../src/renderer/i18n');
    await changeLanguage('ar');
    expect(document.documentElement.dir).toBe('rtl');
    await changeLanguage('en');
    expect(document.documentElement.dir).toBe('ltr');
  });
});

describe('The Dreamer', () => {
  it('creates a conversation and only loads the model after clicking Load', async () => {
    const warmup = job({ id: 'load1', task: 'dreamer_load', status: 'completed' });
    const chat = { id: 'c1', title: null, created_at: '2026-11-29T10:00:00Z', updated_at: '2026-11-29T10:00:00Z' };
    const calls: string[] = [];
    let created = false;
    vi.stubGlobal('las', {
      api: async (method: string) => {
        calls.push(method);
        switch (method) {
          case 'dreamerConversations': return { ok: true, data: { items: created ? [chat] : [] } };
          case 'createDreamerConversation':
            created = true;
            return { ok: true, data: chat };
          case 'dreamerConversation': return { ok: true, data: { ...chat, messages: [] } };
          case 'loadDreamer': return { ok: true, data: { job: warmup } };
          case 'dreamerJob': return { ok: true, data: warmup };
          default: throw new Error(`Unexpected API method ${method}`);
        }
      },
    });
    const first = render(<Dreamer />);
    await screen.findByText('No saved chats yet.');
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    await screen.findByRole('button', { name: 'Load' });
    expect(calls).toContain('createDreamerConversation');
    expect(calls).not.toContain('loadDreamer');
    await act(async () => { screen.getByRole('button', { name: 'Load' }).click(); });
    expect(calls.filter((method) => method === 'loadDreamer' || method === 'dreamerJob')).toEqual(['loadDreamer', 'dreamerJob']);
    expect(screen.getByRole('textbox', { name: 'Message The Dreamer' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Make image' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Make video' })).toBeTruthy();
    first.unmount();
    render(<Dreamer />);
    await screen.findByText('Select a conversation');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('opens a saved transcript and copies a reply before loading the model', async () => {
    const chat = { id: 'fixture-chat', title: 'Story rehearsal', created_at: '2026-11-29T10:00:00Z', updated_at: '2026-11-29T10:01:00Z' };
    const writeText = vi.fn(async (_value: string) => {});
    const request = vi.fn(async (method: string) => {
      switch (method) {
        case 'dreamerConversations': return { ok: true, data: { items: [chat] } };
        case 'dreamerConversation': return { ok: true, data: { ...chat, messages: [
          { id: 'fixture-message-1', role: 'user', text: 'Help name a character.' },
          { id: 'fixture-message-2', role: 'assistant', text: 'Saved model reply' },
        ] } };
        default: throw new Error(`Unexpected API method ${method}`);
      }
    });
    vi.stubGlobal('las', { api: request });
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<Dreamer />);
    fireEvent.click(await screen.findByRole('button', { name: /Story rehearsal/ }));
    expect(await screen.findByText('Saved model reply')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Load' })).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    await act(async () => { screen.getAllByRole('button', { name: 'Copy message' }).at(-1)?.click(); });
    expect(writeText).toHaveBeenCalledWith('Saved model reply');
    expect(request.mock.calls.map(([method]) => method)).toEqual(['dreamerConversations', 'dreamerConversation']);
  });
});

describe('JobCard', () => {
  it('shows real sampler progress, never an invented number', () => {
    render(<JobCard job={job({})} />);
    expect(screen.getByText('Step 4 of 8')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50');
  });

  it('is indeterminate while loading the model', () => {
    render(<JobCard job={job({ status: 'loading_model', stage: 'loading_model', progress: null, step: null })} />);
    expect(screen.getByText('Loading model')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBeNull();
  });

  it('a waiting job in a paused queue says so and offers Resume, without a busy bar', async () => {
    const calls: unknown[] = [];
    const w = window as unknown as { las: Record<string, unknown> };
    w.las = { ...w.las, api: async (method: string) => { calls.push(method); return { ok: true, data: { paused: false } }; } };
    act(() => useStudio.getState().set({ telemetry: { queue: { paused: true, running: 0, queued: 2 } } as never }));
    render(<JobCard job={job({ status: 'queued', stage: 'queued', progress: null, step: null, queue_position: 1 })} />);
    expect(screen.getByText('Queue paused')).toBeTruthy();
    expect(screen.getByText(/Nothing starts until you resume the queue/)).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
    await act(async () => { screen.getByRole('button', { name: /Resume queue/ }).click(); });
    expect(calls).toEqual(['resumeQueue']);
    act(() => useStudio.getState().set({ telemetry: null }));
  });

  it('explains an out-of-memory failure in plain words and offers a retry', () => {
    render(<JobCard job={job({ status: 'failed', stage: 'failed', error: { code: 'out_of_memory', message: 'CUDA OOM' } as Job['error'] })} />);
    expect(screen.getByText(/The GPU ran out of memory/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Try again/ })).toBeTruthy();
  });

  it('shows the live preview through las-media:// after a preview event', () => {
    act(() => useStudio.getState().set({ previews: { j1: 123 } }));
    const { container } = render(<JobCard job={job({})} />);
    expect(container.querySelector('img.preview')?.getAttribute('src')).toBe('las-media://job/j1/preview?t=123');
  });

  it('probes an account job preview and shows it once the image loads', () => {
    const requests: string[] = [];
    class PreviewProbe {
      onload: (() => void) | null = null;
      set src(url: string) { requests.push(url); this.onload?.(); }
    }
    vi.stubGlobal('Image', PreviewProbe);
    vi.spyOn(Date, 'now').mockReturnValue(456);
    act(() => useStudio.getState().set({
      conn: { mode: 'local', status: 'connected', baseUrl: null, deviceId: null, accountMode: true,
        sockets: { jobs: 'idle', downloads: 'idle', system: 'idle' } },
    }));
    const { container } = render(<JobCard job={job({})} big />);
    expect(requests).toEqual(['las-media://job/j1/preview?t=456']);
    expect(container.querySelector('img.preview')?.getAttribute('src')).toBe(requests[0]);
  });

  it('does not probe an account job before generation starts', () => {
    const requests: string[] = [];
    class PreviewProbe { set src(url: string) { requests.push(url); } }
    vi.stubGlobal('Image', PreviewProbe);
    act(() => useStudio.getState().set({
      conn: { mode: 'local', status: 'connected', baseUrl: null, deviceId: null, accountMode: true,
        sockets: { jobs: 'idle', downloads: 'idle', system: 'idle' } },
    }));
    render(<JobCard job={job({ status: 'queued', stage: 'queued' })} big />);
    expect(requests).toEqual([]);
  });

  it('result thumbnails are draggable out of the app', () => {
    const { container } = render(<JobCard job={job({ status: 'completed', stage: 'completed', result_media_ids: ['m1'] })} />);
    const tile = container.querySelector('.thumb') as HTMLElement;
    expect(tile.getAttribute('draggable')).toBe('true');
    expect(tile.querySelector('img')?.getAttribute('src')).toBe('las-media://media/m1/thumbnail');
  });
});

describe('ui', () => {
  it('Progress clamps and labels its value', () => {
    render(<Progress value={1.7} />);
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('170');
    expect((screen.getByRole('progressbar').firstChild as HTMLElement).style.width).toBe('100%');
  });

  it('confirmDialog resolves with the user choice', async () => {
    render(<Dialogs />);
    let answer: Promise<boolean> = Promise.resolve(false);
    act(() => { answer = confirmDialog({ title: 'Delete?', confirm: 'Delete', danger: true }); });
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(await answer).toBe(true);
  });
});
