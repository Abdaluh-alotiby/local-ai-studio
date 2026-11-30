/**
 * Integration test against a running studio (no mocks). Skipped unless LAS_LIVE_URL is set:
 *   $env:LAS_LIVE_URL='http://127.0.0.1:8420'; pnpm --filter @las/api-client test
 * Pairs through the loopback-only /auth/local endpoint and revokes the device afterwards.
 * Runs one real Z-Image draft job end to end (REST submit + WebSocket progress).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Job, WsEvent } from '@las/types';
import { applyJobEvent, isTerminal } from '@las/core';
import { ApiClient, ApiError, EventSocket, MemoryTokenStore, newIdempotencyKey } from '../src';

const URL_ = process.env.LAS_LIVE_URL;
const d = URL_ ? describe : describe.skip;

d('live server', () => {
  const api = new ApiClient({ baseUrl: URL_!, tokens: new MemoryTokenStore() });

  beforeAll(async () => {
    const dataDir = process.env.LAS_DATA_DIR ?? resolve(__dirname, '../../../data');
    const secret = readFileSync(resolve(dataDir, 'secrets/local-bootstrap.token'), 'utf8').trim();
    await api.pairLocal('api-client-live-test', secret);
  });
  afterAll(async () => {
    if (api.deviceId) await api.revoke(api.deviceId).catch(() => undefined);
  });

  it('probes, authenticates and reads system state', async () => {
    expect(await api.probe(['http://127.0.0.1:1', URL_!])).toBe(URL_!.replace(/\/+$/, ''));
    const me = await api.me();
    expect(me.device_id).toBe(api.deviceId);
    const info = await api.systemInfo();
    expect(JSON.stringify(info.gpu)).toMatch(/RTX/);
    const models = await api.models();
    expect(models.items.map((m) => m.id)).toContain('z-image-turbo');
  });

  it('returns typed errors', async () => {
    const e = await api.job('does-not-exist').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).status).toBe(404);
    const bad = await api.createJob({ task: 'text_to_image', model_id: 'z-image-turbo', params: { steps: 999, prompt: 'x' } },
      newIdempotencyKey()).catch((x: unknown) => x);
    expect((bad as ApiError).status).toBe(422);
    expect((bad as ApiError).fieldErrors.steps).toBeTruthy();
  });

  it('refreshes an expired access token transparently', async () => {
    const creds = (api as unknown as { creds: { access_token: string; access_expires_at: string } }).creds;
    const old = creds.access_token;
    creds.access_expires_at = new Date(Date.now() - 1000).toISOString();
    const fresh = await api.accessToken();
    expect(fresh).toBeTruthy();
    expect(fresh).not.toBe(old);
    expect((await api.me()).device_id).toBe(api.deviceId);
  });

  it('runs a real job and follows it over the WebSocket', async () => {
    const events: WsEvent[] = [];
    let jobs: Record<string, Job> = {};
    const states: string[] = [];
    const sock = new EventSocket({
      channel: 'jobs', url: () => api.wsUrl('jobs'), token: () => api.accessToken(),
      onEvent: (e) => { events.push(e); jobs = applyJobEvent(jobs, e); },
      onState: (s) => states.push(s),
    });
    sock.start();
    await waitFor(() => sock.status === 'open', 10_000);

    const key = newIdempotencyKey();
    const body = { task: 'text_to_image' as const, model_id: 'z-image-turbo', preset: 'draft',
      params: { prompt: 'a red apple on a wooden table, studio light', seed: Date.now() % 1_000_000 } };
    const created = await api.createJob(body, key);
    const again = await api.createJob(body, key);
    expect(again.job.id).toBe(created.job.id); // idempotent resubmission

    await waitFor(() => jobs[created.job.id] !== undefined && isTerminal(jobs[created.job.id]!.status), 240_000);
    sock.stop();
    const done = jobs[created.job.id]!;
    expect(done.status).toBe('completed');
    const kinds = events.filter((e) => e.job_id === created.job.id).map((e) => e.event);
    expect(kinds).toContain('job.started');
    expect(kinds).toContain('job.progress');
    expect(kinds.at(-1)).toBe('job.completed');
    const seqs = events.map((e) => e.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(states).toContain('open');

    const outId = done.result_media_ids[0]!;
    const media = await api.mediaItem(outId);
    expect(media.kind).toBe('image');
    const r = await fetch(api.mediaUrl(media.urls.file), { headers: await api.mediaHeaders() });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/image\//);
    expect(await fetch(api.mediaUrl(media.urls.file)).then((x) => x.status)).toBe(401);
  }, 300_000);

  it('resumes from the last seq after a reconnect without duplicates', async () => {
    const first: WsEvent[] = [];
    const s1 = new EventSocket({ channel: 'jobs', url: () => api.wsUrl('jobs'), token: () => api.accessToken(),
      onEvent: (e) => first.push(e), since: 0 });
    s1.start();
    await waitFor(() => s1.status === 'open' && first.length > 0, 10_000).catch(() => undefined);
    const last = s1.seq.value;
    s1.stop();
    const second: WsEvent[] = [];
    const s2 = new EventSocket({ channel: 'jobs', url: () => api.wsUrl('jobs'), token: () => api.accessToken(),
      onEvent: (e) => second.push(e), since: last });
    s2.start();
    await waitFor(() => s2.status === 'open', 10_000);
    await new Promise((r) => setTimeout(r, 1000));
    s2.stop();
    expect(second.every((e) => e.seq > last)).toBe(true);
  }, 30_000);
});

async function waitFor(cond: () => boolean, timeoutMs: number): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
}
