import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

import { resolveDataDir } from '../src/main/backend';

/**
 * Drives the real studio on this PC (real GPU). Opt-in: LAS_E2E_LIVE=1, with the studio running.
 *   pnpm build; $env:LAS_E2E_LIVE='1'; pnpm e2e e2e/live.spec.ts
 */
test.skip(process.env.LAS_E2E_LIVE !== '1', 'live studio tests are opt-in (LAS_E2E_LIVE=1)');
test.describe.configure({ mode: 'serial' });

const APP_DIR = resolve(__dirname, '..');
const ROOT = resolve(APP_DIR, '../..');
const BASE = 'http://127.0.0.1:8420';
const STAMP = Date.now().toString(36);
const readText = (p: string) => { try { return readFileSync(p, 'utf8'); } catch { return null; } };
const bootstrap = () => readText(join(resolveDataDir(ROOT, process.env, readText), 'secrets', 'local-bootstrap.token'))!.trim();

let app: ElectronApplication;
let page: Page;
let profile: string;
let phone: { token: string; deviceId: string };

async function http<T>(method: string, path: string, token?: string, body?: unknown, extra: Record<string, string> = {}): Promise<{ status: number; data: T }> {
  const res = await fetch(`${BASE}${path}`, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra },
  });
  return { status: res.status, data: (await res.json().catch(() => null)) as T };
}

function vramUsedMb(): number {
  const out = execFileSync('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], { encoding: 'utf8' });
  return Number(out.trim().split(/\r?\n/)[0]);
}

async function launch(settings: Record<string, unknown> = {}): Promise<void> {
  profile = mkdtempSync(join(tmpdir(), 'las-live-'));
  mkdirSync(profile, { recursive: true });
  writeFileSync(join(profile, 'settings.json'), JSON.stringify({ startBackendOnLaunch: false, notifications: false, ...settings }));
  const env = { ...process.env, LAS_E2E: '1', LAS_USER_DATA: profile } as Record<string, string>;
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ args: [APP_DIR], cwd: APP_DIR, env });
  page = await app.firstWindow();
  await expect(page.locator('.conn-badge.connected')).toBeVisible({ timeout: 30_000 });
}

async function close(): Promise<void> {
  // Sign this test profile out so test runs don't pile up paired devices.
  await page?.evaluate(() => window.las.conn({ action: 'forget' })).catch(() => undefined);
  await app?.close();
  rmSync(profile, { recursive: true, force: true });
}

test.beforeAll(async () => {
  expect((await http<{ status: string }>('GET', '/api/v1/health')).data.status).toBe('ok');
  // A second device, as the phone would be.
  const r = await http<{ access_token: string; device_id: string }>('POST', '/api/v1/auth/local', undefined,
    { device_name: `e2e phone ${STAMP}`, platform: 'ios' }, { 'X-Local-Bootstrap': bootstrap() });
  expect(r.status).toBe(200);
  phone = { token: r.data.access_token, deviceId: r.data.device_id };
  await launch();
});

test.afterAll(async () => { await close(); });

test('telemetry shows the real GPU', async () => {
  await expect(page.locator('.telemetry')).toContainText(/RTX|GeForce|NVIDIA/, { timeout: 20_000 });
});

test('generates an image on the GPU with live progress, then shows it in the gallery', async () => {
  test.setTimeout(6 * 60_000);
  await page.keyboard.press('Control+1');
  await page.locator('.params').getByRole('button', { name: 'Draft', exact: true }).click();
  const prompt = `a paper boat on a calm lake at sunrise, desktop e2e ${STAMP}`;
  await page.getByPlaceholder('Describe the image…').fill(prompt);
  await page.keyboard.press('Control+Enter');
  const card = page.locator('.canvas .job');
  await expect(card).toContainText(prompt.slice(0, 30));
  // Real sampler steps arrive over the WebSocket (no invented progress).
  await expect(card).toContainText(/Step \d+ of \d+|Done/, { timeout: 4 * 60_000 });
  await expect(card.locator('.status.completed')).toBeVisible({ timeout: 4 * 60_000 });
  const img = card.locator('.results img').first();
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth), { timeout: 20_000 }).toBeGreaterThan(0);

  await page.keyboard.press('Control+2');
  await page.getByPlaceholder('Search prompts').fill(STAMP);
  await expect(page.locator('.grid .thumb')).toHaveCount(1, { timeout: 20_000 });
});

test('a job queued from the phone appears live, and the desktop can cancel it', async () => {
  test.setTimeout(3 * 60_000);
  await page.keyboard.press('Control+3');
  const prompt = `cross-device job ${STAMP}`;
  const created = await http<{ job: { id: string } }>('POST', '/api/v1/jobs', phone.token,
    { task: 'text_to_image', model_id: 'z-image-turbo', preset: 'draft', params: { prompt }, input_media_ids: [] },
    { 'Idempotency-Key': `e2e-${STAMP}` });
  expect(created.status).toBe(202);
  const card = page.locator('.job', { hasText: prompt }).first();
  await expect(card).toBeVisible({ timeout: 10_000 }); // pushed over the WebSocket, no refresh
  await card.getByRole('button', { name: 'Cancel' }).click();
  await page.locator('.modal').getByRole('button', { name: 'Stop generation' }).click();
  await expect.poll(async () => (await http<{ status: string }>('GET', `/api/v1/jobs/${created.data.job.id}`, phone.token)).data.status,
    { timeout: 60_000 }).toBe('cancelled');
});

test('revoking the phone from the desktop signs it out immediately', async () => {
  await page.keyboard.press('Control+5');
  const row = page.locator('.device', { hasText: `e2e phone ${STAMP}` });
  await row.getByRole('button', { name: 'Sign out' }).click();
  await page.locator('.modal').getByRole('button', { name: 'Sign out' }).click();
  await expect(row).toBeHidden();
  expect((await http('GET', '/api/v1/auth/me', phone.token)).status).toBe(401);
});

test('Electron VRAM use, with and without hardware acceleration', async () => {
  test.setTimeout(4 * 60_000);
  const results: Record<string, number> = {};
  await http('POST', '/api/v1/system/unload', phone.token).catch(() => undefined);
  const settle = () => new Promise((r) => setTimeout(r, 4000));
  for (const hw of [true, false]) {
    await close();
    await settle();
    const before = vramUsedMb();
    await launch({ hardwareAcceleration: hw });
    await settle();
    results[`${hw ? 'hw' : 'nohw'}_idle_mb`] = vramUsedMb() - before;
    // Play a video in the viewer if there is one (the heaviest thing the UI draws).
    await page.keyboard.press('Control+2');
    await page.getByRole('tab', { name: 'Videos' }).click();
    const tile = page.locator('.grid .thumb').first();
    await tile.waitFor({ timeout: 15_000 }).catch(() => undefined);
    if (await tile.count()) {
      await tile.click();
      const poster = page.locator('.viewer .poster');
      if (await poster.count()) await poster.click();
      await expect.poll(() => page.locator('.viewer video').evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 20_000 }).toBeGreaterThan(0.5);
      await settle();
      results[`${hw ? 'hw' : 'nohw'}_video_mb`] = vramUsedMb() - before;
      await page.keyboard.press('Escape');
    }
  }
  console.log('ELECTRON_VRAM', JSON.stringify(results));
  writeFileSync(join(APP_DIR, 'test-results', 'electron-vram.json'), JSON.stringify(results, null, 2));
  // Sanity only: the numbers are documented in docs/DESKTOP.md, not asserted to a budget.
  expect(results.nohw_idle_mb!).toBeLessThanOrEqual(results.hw_idle_mb! + 64);
});
