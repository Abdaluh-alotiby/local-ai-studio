import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PROD_CSP } from '../electron.vite.config';
import { BackendController, isBackendRoot, resolveDataDir, scriptCommand, type BackendDeps, type ChildLike } from '../src/main/backend';
import { appFilePath, mediaApiPath, proxyMedia } from '../src/main/protocol';
import { isAppUrl, secureWebPreferences } from '../src/main/security';
import { SecureSession, type Crypter } from '../src/main/session';
import { SettingsStore } from '../src/main/settings';

let tmp: string;
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'las-unit-')); });
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

describe('security configuration', () => {
  it('uses the Electron security checklist for the window', () => {
    const p = secureWebPreferences('preload.js', false);
    expect(p).toMatchObject({
      contextIsolation: true, sandbox: true, nodeIntegration: false, nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false,
      navigateOnDragDrop: false, devTools: false,
    });
  });

  it('the production CSP has no inline or remote script, and no network access of its own', () => {
    expect(PROD_CSP).toContain("script-src 'self'");
    expect(PROD_CSP).not.toMatch(/script-src[^;]*(unsafe-inline|unsafe-eval|http)/);
    expect(PROD_CSP).toContain("connect-src 'self'");
    expect(PROD_CSP).toContain("object-src 'none'");
    expect(PROD_CSP).toContain("base-uri 'none'");
  });

  it('the built index.html carries the production CSP', () => {
    const built = resolve(__dirname, '../out/renderer/index.html');
    if (!existsSync(built)) return; // `pnpm build` first; CI builds before testing
    expect(readFileSync(built, 'utf8')).toContain(`content="${PROD_CSP}"`);
  });

  it('only the bundle origin (or the local dev server in development) counts as the app', () => {
    expect(isAppUrl('app://bundle/index.html', undefined)).toBe(true);
    expect(isAppUrl('app://other/index.html', undefined)).toBe(false);
    expect(isAppUrl('https://example.com', undefined)).toBe(false);
    expect(isAppUrl('http://localhost:5173/', undefined)).toBe(false);
    expect(isAppUrl('http://localhost:5173/x', 'http://localhost:5173')).toBe(true);
    expect(isAppUrl('http://evil.com:5173/', 'http://evil.com:5173')).toBe(false);
  });
});

describe('protocols', () => {
  it('maps las-media URLs to API paths and nothing else', () => {
    expect(mediaApiPath('las-media://media/abc123/thumbnail')).toEqual({ path: '/api/v1/media/abc123/thumbnail' });
    expect(mediaApiPath('las-media://job/abc/preview?t=123')).toEqual({ path: '/api/v1/jobs/abc/preview', query: { t: '123' } });
    expect(mediaApiPath('las-media://job/abc/preview?t=1;drop')).toEqual({ path: '/api/v1/jobs/abc/preview', query: undefined });
    expect(mediaApiPath('las-media://media/..%2F..%2Fauth/stream')).toBeNull();
    expect(mediaApiPath('las-media://media/abc/delete')).toBeNull();
    expect(mediaApiPath('las-media://auth/me/x')).toBeNull();
    expect(mediaApiPath('https://media/abc/stream')).toBeNull();
  });

  it('serves app:// files only from inside the bundle', () => {
    const root = join(tmp, 'renderer');
    expect(appFilePath(root, 'app://bundle/index.html')).toBe(join(root, 'index.html'));
    expect(appFilePath(root, 'app://bundle/')).toBe(join(root, 'index.html'));
    expect(appFilePath(root, 'app://bundle/assets/x.js')).toBe(join(root, 'assets', 'x.js'));
    expect(appFilePath(root, 'app://bundle/../secret.txt')).toBe(join(root, 'secret.txt')); // URL parsing normalizes ..
    expect(appFilePath(root, 'app://bundle/%2e%2e/%2e%2e/secret.txt')).toBe(join(root, 'secret.txt')); // also normalized, stays inside
    if (process.platform === 'win32') expect(appFilePath(root, 'app://bundle/..%5C..%5Csecret.txt')).toBeNull(); // \ is a separator only on Windows
    expect(appFilePath(root, 'app://evil/index.html')).toBeNull();
    expect(appFilePath(root, 'app://bundle/a%00b')).toBeNull();
  });

  it('the media proxy adds the token, forwards Range, and never leaks other headers', async () => {
    let seen: { url: string; headers: Record<string, string> } | null = null;
    const fake = (async (url: string, init: { headers: Record<string, string> }) => {
      seen = { url, headers: init.headers };
      return new Response('x', { status: 206, headers: { 'content-range': 'bytes 0-0/10', 'set-cookie': 'a=b', 'content-type': 'video/mp4' } });
    }) as unknown as typeof fetch;
    const src = { url: (p: string) => `http://127.0.0.1:8420${p}`, mediaHeaders: async () => ({ Authorization: 'Bearer t' }) };
    const req = new Request('las-media://media/abc/stream', { headers: { range: 'bytes=0-0', cookie: 'c=d' } });
    const res = await proxyMedia(req, src, fake);
    expect(seen).toEqual({ url: 'http://127.0.0.1:8420/api/v1/media/abc/stream', headers: { Authorization: 'Bearer t', Range: 'bytes=0-0' } });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 0-0/10');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect((await proxyMedia(new Request('las-media://media/abc/nope'), src, fake)).status).toBe(404);
  });
});

describe('backend process control', () => {
  const root = 'C:\\studio';
  const files = new Set([join(root, 'scripts', 'start.ps1'), join(root, 'backend', 'pyproject.toml'), join(root, 'models', 'registry.yaml')]);

  function harness(opts: { exit?: number; healthy?: boolean[] } = {}) {
    const calls: { file: string; args: readonly string[]; env: NodeJS.ProcessEnv }[] = [];
    const health = [...(opts.healthy ?? [])];
    let now = 0;
    const deps: BackendDeps = {
      spawn: (file, args, o) => {
        calls.push({ file, args, env: o.env });
        const child: ChildLike = { on: (ev: string, cb: (x: never) => void) => { if (ev === 'exit') setTimeout(() => cb((opts.exit ?? 0) as never), 0); return child; }, stderr: null } as ChildLike;
        return child;
      },
      health: async () => (health.length ? health.shift()! : false),
      exists: (p) => files.has(p),
      readText: () => null,
      setInterval: () => 1,
      clearInterval: () => undefined,
      now: () => now,
    };
    const c = new BackendController(deps, () => root, () => 8420, {});
    const states: string[] = [];
    c.on('state', (s: { status: string }) => states.push(s.status));
    let crashes = 0;
    c.on('crash', () => { crashes += 1; });
    return { c, calls, states, advance: (ms: number) => { now += ms; }, crashes: () => crashes };
  }

  it('recognises a studio folder', () => {
    expect(isBackendRoot(root, (p) => files.has(p))).toBe(true);
    expect(isBackendRoot('C:\\Windows', (p) => files.has(p))).toBe(false);
    expect(isBackendRoot(null, () => true)).toBe(false);
  });

  it('runs the repository scripts with fixed arguments only', () => {
    expect(scriptCommand(root, 'start')).toEqual({
      file: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', 'start.ps1'), '-Background'],
    });
    expect(scriptCommand(root, 'stop').args.at(-1)).toBe(join(root, 'scripts', 'stop.ps1'));
  });

  it('start: starting → running, with the configured port passed to the scripts', async () => {
    const h = harness({ healthy: [true] });
    const s = await h.c.start();
    expect(s.status).toBe('running');
    expect(h.states).toEqual(['starting', 'running']);
    expect(h.calls[0]!.env.LAS_API_PORT).toBe('8420');
  });

  it('stop: stopping → stopped', async () => {
    const h = harness({ healthy: [true, false] });
    await h.c.poll();
    const s = await h.c.stop();
    expect(s.status).toBe('stopped');
    expect(h.states).toEqual(['running', 'stopping', 'stopped']);
  });

  it('a server that stops answering is reported as crashed (once)', async () => {
    const h = harness({ healthy: [true, false, false] });
    await h.c.poll();
    await h.c.poll();
    await h.c.poll();
    expect(h.states).toEqual(['running', 'crashed']);
    expect(h.crashes()).toBe(1);
  });

  it('a failing start script is surfaced, not hidden', async () => {
    const h = harness({ exit: 1 });
    const s = await h.c.start();
    expect(s.status).toBe('crashed');
    expect(s.detail).toBe('exit 1');
  });

  it('no folder → not_found, and nothing is spawned', async () => {
    const calls: unknown[] = [];
    const c = new BackendController({
      spawn: () => { calls.push(1); return { on: () => undefined } as unknown as ChildLike; }, health: async () => true, exists: () => false,
      readText: () => null, setInterval: () => 1, clearInterval: () => undefined, now: () => 0,
    }, () => null, () => 8420, {});
    expect((await c.start()).status).toBe('not_found');
    expect(calls).toHaveLength(0);
  });

  it('finds the data folder like the backend does', () => {
    expect(resolveDataDir(root, { LAS_DATA_DIR: 'E:\\d' }, () => null)).toBe('E:\\d');
    expect(resolveDataDir(root, {}, () => 'X=1\nLAS_DATA_DIR = "F:\\studio data"\n')).toBe('F:\\studio data');
    expect(resolveDataDir(root, {}, () => null)).toBe(join(root, 'data'));
  });
});

describe('session storage', () => {
  const pair = { access_token: 'a', access_expires_at: 'x', refresh_token: 'r', refresh_expires_at: 'y', device_id: 'd', token_type: 'bearer' };
  const xor = (b: Buffer) => Buffer.from(b.map((c) => c ^ 0x5a));
  const crypt = (available: boolean): Crypter => ({
    isEncryptionAvailable: () => available,
    encryptString: (s) => xor(Buffer.from(s, 'utf8')),
    decryptString: (b) => xor(b).toString('utf8'),
  });

  it('tokens are encrypted at rest and bound to their server', () => {
    const file = join(tmp, 'session.bin');
    new SecureSession(file, crypt(true), 'http://127.0.0.1:8420').save(pair as never);
    expect(readFileSync(file).toString('utf8')).not.toContain('refresh');
    expect(new SecureSession(file, crypt(true), 'http://127.0.0.1:8420').load()).toEqual(pair);
    expect(new SecureSession(file, crypt(true), 'http://other:8420').load()).toBeNull();
  });

  it('clearing another server does not delete the saved session', () => {
    const file = join(tmp, 'session.bin');
    new SecureSession(file, crypt(true), 'http://a:8420').save(pair as never);
    new SecureSession(file, crypt(true), 'http://b:8420').save(null);
    expect(existsSync(file)).toBe(true);
    new SecureSession(file, crypt(true), 'http://a:8420').save(null);
    expect(existsSync(file)).toBe(false);
  });

  it('without OS encryption nothing is written to disk', () => {
    const file = join(tmp, 'session.bin');
    const s = new SecureSession(file, crypt(false), 'http://a:8420');
    s.save(pair as never);
    expect(existsSync(file)).toBe(false);
    expect(s.load()).toEqual(pair); // memory only, for this run
  });
});

describe('settings', () => {
  it('ignores invalid and unknown values from disk', () => {
    const file = join(tmp, 'settings.json');
    writeFileSync(file, JSON.stringify({ port: 22, language: 'fr', theme: 'dark', hardwareAcceleration: false, evil: 1, mode: 'x' }));
    const s = new SettingsStore(file).get();
    expect(s.port).toBe(8420);
    expect(s.language).toBe('en');
    expect(s.theme).toBe('dark');
    expect(s.hardwareAcceleration).toBe(false);
    expect(s.mode).toBe('local');
    expect('evil' in s).toBe(false);
  });

  it('persists patches atomically', () => {
    const file = join(tmp, 'settings.json');
    new SettingsStore(file).patch({ language: 'ar' });
    expect(new SettingsStore(file).get().language).toBe('ar');
    expect(existsSync(`${file}.tmp`)).toBe(false);
  });
});
