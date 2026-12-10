import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';

/**
 * A small stand-in for the studio gateway, enough for the desktop e2e tests in CI (no GPU there).
 * Shapes come from e2e/fixtures.json, captured from the real API. It records every request so tests
 * can assert what the app sent (bootstrap header, idempotency key, revoke target…).
 */
export interface Recorded { method: string; path: string; headers: IncomingMessage['headers']; body: unknown }

const fixtures = JSON.parse(readFileSync(join(__dirname, 'fixtures.json'), 'utf8')) as {
  model: Record<string, unknown>; media: Record<string, unknown>[]; job: Record<string, unknown>[];
};
const PNG = readFileSync(join(__dirname, '..', 'resources', 'icon.png'));

export class MockBackend {
  readonly requests: Recorded[] = [];
  readonly bootstrap = 'e2e-bootstrap-secret-0123456789abcdef';
  jobs: Record<string, unknown>[] = [...fixtures.job];
  media: Record<string, unknown>[] = [...fixtures.media, ...fixtures.media.map((m, i) => ({ ...m, id: `${'b'.repeat(31)}${i}`, prompt: 'second item' }))];
  devices = [
    { id: 'dev-desktop', name: 'e2e (desktop)', platform: 'desktop', created_at: '2026-11-29T10:00:00Z', last_seen_at: '2026-11-29T10:00:00Z', revoked: false, current: true },
    { id: 'dev-phone', name: 'Test iPhone', platform: 'ios', created_at: '2026-11-29T09:00:00Z', last_seen_at: '2026-11-29T09:30:00Z', revoked: false, current: false },
  ];
  queuePaused = false;
  private server: Server | null = null;
  port = 0;

  async start(): Promise<number> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r) => this.server!.listen(0, '127.0.0.1', () => r()));
    this.port = (this.server.address() as { port: number }).port;
    return this.port;
  }

  async stop(): Promise<void> {
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }

  private authed(req: IncomingMessage): boolean { return req.headers.authorization === 'Bearer e2e-access'; }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x');
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body: unknown = null;
    try { body = raw && req.headers['content-type']?.includes('json') ? JSON.parse(raw) : raw || null; } catch { body = raw; }
    this.requests.push({ method: req.method ?? 'GET', path: url.pathname, headers: req.headers, body });
    const json = (status: number, data: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    const err = (status: number, code: string) => json(status, { error: { code, message: code }, request_id: 'e2e' });
    const p = url.pathname;
    const m = `${req.method} ${p}`;

    if (m === 'GET /api/v1/health') return json(200, { status: 'ok', version: '0.8.0' });
    if (m === 'POST /api/v1/auth/local') {
      if (req.headers['x-local-bootstrap'] !== this.bootstrap) return err(403, 'local_only');
      const far = '2099-01-01T00:00:00Z';
      return json(200, { access_token: 'e2e-access', access_expires_at: far, refresh_token: 'e2e-refresh', refresh_expires_at: far, device_id: 'dev-desktop', token_type: 'bearer' });
    }
    if (!p.startsWith('/api/v1/')) return err(404, 'not_found');
    if (!this.authed(req)) return err(401, 'unauthorized');

    if (m === 'GET /api/v1/auth/me') return json(200, { device_id: 'dev-desktop', name: 'e2e (desktop)', platform: 'desktop' });
    if (m === 'GET /api/v1/auth/devices') return json(200, { items: this.devices });
    if (m === 'POST /api/v1/auth/revoke') {
      const id = (body as { device_id?: string }).device_id;
      this.devices = this.devices.map((d) => (d.id === id ? { ...d, revoked: true } : d));
      return json(200, { revoked: id });
    }
    if (m === 'POST /api/v1/auth/pairing-code') {
      return json(200, { code: 'ABCD-2345', expires_at: new Date(Date.now() + 300_000).toISOString(), urls: [`http://127.0.0.1:${this.port}`],
        qr_uri: 'localaistudio://pair?c=ABCD-2345&u=aHR0cDovLzEyNy4wLjAuMTo4NDIw' });
    }
    if (m === 'GET /api/v1/models') {
      const expand = { ...fixtures.model, id: 'minimax-h3-image-expand', name: 'Expand Image',
        tasks: ['image_expand'], is_default: false, capabilities: null };
      return json(200, { items: [fixtures.model, expand], defaults: { image: fixtures.model.id } });
    }
    if (m === 'GET /api/v1/downloads') return json(200, { items: [] });
    if (m === 'GET /api/v1/system/storage') return json(200, { models: { path: 'D:/models', free_gb: 500, total_gb: 1000 } });
    if (m === 'GET /api/v1/system/settings') return json(200, { idle_unload_minutes: 10, queue_paused: this.queuePaused });
    if (m === 'POST /api/v1/system/queue/pause') { this.queuePaused = true; return json(200, { paused: true }); }
    if (m === 'POST /api/v1/system/queue/resume') { this.queuePaused = false; return json(200, { paused: false }); }
    if (m === 'GET /api/v1/jobs') return json(200, { items: this.jobs, next_cursor: null });
    if (m === 'POST /api/v1/jobs') {
      const b = body as Record<string, unknown>;
      const job = { ...fixtures.job[0], id: `e2e${Date.now().toString(16).padStart(29, '0')}`, task: b.task, model_id: b.model_id, preset: b.preset,
        params: b.params, input_media_ids: b.input_media_ids, status: 'queued', stage: 'queued', progress: null, step: null, result_media_ids: [],
        queue_position: 1, created_at: new Date().toISOString(), started_at: null, finished_at: null };
      this.jobs = [job, ...this.jobs];
      return json(202, { created: true, job });
    }
    const jobMatch = /^\/api\/v1\/jobs\/([^/]+)$/.exec(p);
    if (req.method === 'GET' && jobMatch) { const j = this.jobs.find((x) => x.id === jobMatch[1]); return j ? json(200, j) : err(404, 'not_found'); }
    if (m === 'GET /api/v1/media') return json(200, { items: this.media, next_cursor: null });
    const mediaMatch = /^\/api\/v1\/media\/([^/]+)(?:\/(thumbnail|stream|download))?$/.exec(p);
    if (req.method === 'GET' && mediaMatch) {
      if (mediaMatch[2]) { res.writeHead(200, { 'content-type': 'image/png', 'content-length': PNG.length }); res.end(PNG); return; }
      const it = this.media.find((x) => x.id === mediaMatch[1]);
      return it ? json(200, it) : err(404, 'not_found');
    }
    return err(404, 'not_found');
  }
}
