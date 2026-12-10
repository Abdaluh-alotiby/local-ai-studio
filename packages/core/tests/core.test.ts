import { describe, expect, it } from 'vitest';
import type { Capabilities, Job, WsEvent } from '@las/types';
import {
  ASPECT_RATIOS, DURATION_PRESETS, RESOLUTION_PRESETS, SeqTracker, applyCameraMove, applyJobEvent, aspectOf,
  canCancel, canRetry, decodeBase64Url, emptyHistory, estimateSamplingRemaining, formatBytes, formatDuration,
  frameChoices, framesForDuration, isHeldByPause, nearestChoice, normalizePairingCode, normalizeServerUrl, parsePairingUri, progressView, recordStep,
  secondsForFrames, sizeForAspect, sizeForResolution,
} from '../src';
import wan5b from './fixtures/caps-wan2.2-ti2v-5b.json';
import wan14b from './fixtures/caps-wan2.2-i2v-14b.json';
import zimage from './fixtures/caps-z-image-turbo.json';

const W5 = wan5b as unknown as Capabilities;
const W14 = wan14b as unknown as Capabilities;
const Z = zimage as unknown as Capabilities;

const job = (over: Partial<Job> = {}): Job => ({
  id: 'j1', task: 'image_to_video', model_id: 'wan2.2-ti2v-5b', status: 'queued', stage: 'queued', progress: null,
  step: null, total_steps: null, sampler_index: null, sampler_count: null, params: {}, preset: null,
  input_media_ids: [], result_media_ids: [], error: null, created_at: '2026-11-29T10:00:00', started_at: null,
  finished_at: null, priority: 0, queue_position: null, ...over,
} as unknown as Job);

const ev = (seq: number, event: string, data: Record<string, unknown>): WsEvent =>
  ({ type: 'event', seq, channel: 'jobs', event, job_id: 'j1', data, at: '2026-11-29T10:00:00' } as unknown as WsEvent);

describe('jobs', () => {
  it('reports progress only when the server measured real steps', () => {
    expect(progressView(job({ status: 'loading_model', stage: 'loading_model' }))).toEqual({ kind: 'indeterminate', stage: 'loading_model' });
    expect(progressView(job({ status: 'decoding', stage: 'decoding', progress: 1 }))).toEqual({ kind: 'indeterminate', stage: 'decoding' });
    const v = progressView(job({ status: 'generating', stage: 'generating', progress: 0.25, step: 3, total_steps: 12 }));
    expect(v).toMatchObject({ kind: 'determinate', fraction: 0.25, step: 3, totalSteps: 12 });
    expect(progressView(job({ status: 'completed', stage: 'completed', progress: 1 })).kind).toBe('done');
  });

  it('a paused queue holds only waiting jobs', () => {
    expect(isHeldByPause(job({ status: 'queued' }), true)).toBe(true);
    expect(isHeldByPause(job({ status: 'queued' }), false)).toBe(false);
    expect(isHeldByPause(job({ status: 'queued' }), undefined)).toBe(false);
    // A job already on the GPU finishes even after a pause.
    expect(isHeldByPause(job({ status: 'generating' }), true)).toBe(false);
    expect(isHeldByPause(job({ status: 'completed' }), true)).toBe(false);
  });

  it('cancel/retry rules', () => {
    expect(canCancel(job({ status: 'generating' }))).toBe(true);
    expect(canCancel(job({ status: 'completed' }))).toBe(false);
    expect(canRetry(job({ status: 'failed' }))).toBe(true);
    expect(canRetry(job({ status: 'generating' }))).toBe(false);
  });

  it('applies snapshots and merges progress', () => {
    let jobs: Record<string, Job> = {};
    jobs = applyJobEvent(jobs, ev(1, 'job.started', { job: job({ status: 'preparing', stage: 'preparing' }) }));
    expect(jobs.j1!.status).toBe('preparing');
    jobs = applyJobEvent(jobs, ev(2, 'job.progress', { stage: 'generating', progress: 0.5, step: 6, total_steps: 12 }));
    expect(jobs.j1).toMatchObject({ status: 'generating', progress: 0.5, step: 6 });
    const same = applyJobEvent(jobs, ev(3, 'job.preview', { url: '/x' }));
    expect(same).toBe(jobs);
    const gone = applyJobEvent(jobs, ev(4, 'job.deleted', { media_ids: ['m1'] }));
    expect(gone.j1).toBeUndefined();
    expect(applyJobEvent(gone, ev(5, 'job.deleted', {}))).toBe(gone); // already gone: unchanged
    const back = applyJobEvent(gone, ev(6, 'job.restored', { job: jobs.j1, media_ids: ['m1'] })); // Undo
    expect(back.j1).toEqual(jobs.j1);
  });

  it('estimates remaining sampling time from measured steps only', () => {
    let h = emptyHistory();
    h = recordStep(h, 1, 0, 1000);
    expect(estimateSamplingRemaining(h, 10, 0, 1)).toBeNull();
    h = recordStep(h, 3, 0, 5000); // 2 s/step
    expect(estimateSamplingRemaining(h, 10, 0, 1)).toBeCloseTo(14);
    expect(estimateSamplingRemaining(h, 10, 0, 2)).toBeCloseTo(34); // + a second sampler of 10 steps
    h = recordStep(h, 1, 1, 9000); // new sampler resets the history
    expect(h.points).toHaveLength(1);
  });

  it('drops duplicate and replayed events', () => {
    const t = new SeqTracker(5);
    expect(t.accept(5)).toBe(false);
    expect(t.accept(6)).toBe(true);
    expect(t.accept(6)).toBe(false);
    expect(t.accept(9)).toBe(true);
    expect(t.value).toBe(9);
  });
});

describe('sizing', () => {
  const zw = Z.tasks.text_to_image!.params.width!;
  const zh = Z.tasks.text_to_image!.params.height!;
  const w5w = W5.tasks.image_to_video!.params.width!;
  const w5h = W5.tasks.image_to_video!.params.height!;

  it('keeps the pixel budget and model multiples for every aspect', () => {
    for (const r of ASPECT_RATIOS) {
      const s = sizeForAspect(r, 1024 * 1024, zw, zh);
      expect(s.width % 16).toBe(0);
      expect(s.height % 16).toBe(0);
      expect(Math.abs((s.width * s.height) / (1024 * 1024) - 1)).toBeLessThan(0.08);
      expect(aspectOf(s)?.id).toBe(r.id);
    }
  });

  it('marks resolutions the model cannot produce natively', () => {
    const r169 = ASPECT_RATIOS.find((a) => a.id === '16:9')!;
    const byId = Object.fromEntries(RESOLUTION_PRESETS.map((p) => [p.id, sizeForResolution(p, r169, w5w, w5h)]));
    expect(byId['720p']).toMatchObject({ supported: true, size: { width: 1280, height: 704 } });
    expect(byId['1080p']).toMatchObject({ supported: false, reason: 'above_native' });
    expect(byId['256p']).toMatchObject({ supported: false, reason: 'below_min' });
  });

  it('maps durations to valid frame counts and flags lengths a model cannot reach', () => {
    const f5 = W5.tasks.image_to_video!.params.frames!;
    const f14 = W14.tasks.image_to_video!.params.frames!;
    const d = Object.fromEntries(DURATION_PRESETS.map((p) => [p.id, framesForDuration(p.seconds, 24, f5)]));
    expect(d['2s']).toMatchObject({ preset: 49, supported: true });
    expect(d['3s']).toMatchObject({ preset: 73, supported: true });
    expect(d['5s']).toMatchObject({ preset: 121, supported: true });
    expect(d['10s']!.supported).toBe(false);
    expect(framesForDuration(5, 16, f14)).toMatchObject({ preset: 81, supported: true });
    expect(secondsForFrames(121, 24)).toBe(5);
  });

  it('lists every length a model accepts as slider stops', () => {
    const f14 = W14.tasks.image_to_video!.params.frames!;
    const stops14 = frameChoices(f14);
    expect(stops14[0]).toBe(f14.min);
    expect(stops14.at(-1)).toBe(81);
    expect(stops14.every((v) => (v - 1) % 4 === 0)).toBe(true);
    const ltx = frameChoices({ type: 'int', min: 49, max: 241, frames_rule: '8n+1' } as never);
    expect([ltx[0], ltx[1], ltx.at(-1), ltx.length]).toEqual([49, 57, 241, 25]);
    const h3 = frameChoices({ type: 'int', min: 22, max: 362, frames_rule: '17n+5' });
    expect([h3[0], h3[1], h3.at(-1), h3.length]).toEqual([22, 39, 362, 21]);
    expect(secondsForFrames(h3.at(-1)!, 24)).toBeCloseTo(15, 1);
    expect(h3[nearestChoice(h3, 241)]).toBe(243);
    expect(ltx[nearestChoice(ltx, 121)]).toBe(121);
  });
});

describe('camera', () => {
  it('appends one phrase and replaces a previous move', () => {
    const a = applyCameraMove('a fox in snow', 'zoom_in');
    expect(a).toBe('a fox in snow, the camera slowly zooms in');
    expect(applyCameraMove(a, 'orbit')).toBe('a fox in snow, the camera orbits around the subject');
    expect(applyCameraMove(a, null)).toBe('a fox in snow');
    expect(applyCameraMove('', 'static')).toBe('static camera, locked-off shot');
  });
});

describe('format', () => {
  it('formats sizes and durations', () => {
    expect(formatBytes(14_300_000_000, 'en')).toBe('14.3 GB');
    expect(formatBytes(512, 'en')).toBe('512 B');
    expect(formatDuration(7.4)).toBe('7 s');
    expect(formatDuration(65)).toBe('1 m 05 s');
    expect(formatDuration(3720)).toBe('1 h 02 m');
    expect(formatDuration(null)).toBe('–');
  });
});

describe('pairing', () => {
  // Same encoding as backend routes_auth.new_pairing_code: urlsafe base64 without padding.
  const payload = { v: 1, name: 'Studio-PC é', urls: ['http://100.64.0.5:8420', 'http://192.168.1.20:8420', 'javascript:alert(1)'], code: 'ABCD2345' };
  const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(payload))))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  it('decodes the QR payload and drops non-http URLs', () => {
    const p = parsePairingUri(`localaistudio://pair?d=${b64}`);
    expect(p).toEqual({ v: 1, name: 'Studio-PC é', urls: ['http://100.64.0.5:8420', 'http://192.168.1.20:8420'], code: 'ABCD2345' });
    expect(decodeBase64Url(b64)).toBe(JSON.stringify(payload));
  });

  it('rejects other URIs', () => {
    expect(parsePairingUri('https://evil.example/pair?d=abc')).toBeNull();
    expect(parsePairingUri('localaistudio://pair?d=!!!')).toBeNull();
  });

  it('normalizes codes and server addresses', () => {
    expect(normalizePairingCode(' abcd-2345 ')).toBe('ABCD2345');
    expect(normalizeServerUrl('192.168.1.20')).toBe('http://192.168.1.20:8420');
    expect(normalizeServerUrl('http://studio-pc:9000/')).toBe('http://studio-pc:9000');
    expect(normalizeServerUrl('https://studio.tailnet.ts.net')).toBe('https://studio.tailnet.ts.net');
    expect(normalizeServerUrl('https://studio.tailnet.ts.net:8443')).toBe('https://studio.tailnet.ts.net:8443');
    expect(normalizeServerUrl('ftp://x')).toBeNull();
    expect(normalizeServerUrl('http://a/b')).toBeNull();
  });
});
