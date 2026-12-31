import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

import { MockBackend } from './mock-backend';

const APP_DIR = resolve(__dirname, '..');
let mock: MockBackend;
let app: ElectronApplication;
let page: Page;
let tmp: string;

/** A fake studio folder: what isBackendRoot() checks, plus the owner-only bootstrap secret. */
function fakeStudio(root: string, secret: string): void {
  for (const d of ['scripts', 'backend', 'models', 'data/secrets']) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, 'scripts', 'start.ps1'), '# e2e stub: never run (LAS_E2E disables auto-start)\n');
  writeFileSync(join(root, 'backend', 'pyproject.toml'), '[project]\nname = "e2e"\n');
  writeFileSync(join(root, 'models', 'registry.yaml'), 'models: []\n');
  writeFileSync(join(root, 'data', 'secrets', 'local-bootstrap.token'), `${secret}\n`);
}

test.beforeAll(async () => {
  mock = new MockBackend();
  const port = await mock.start();
  tmp = mkdtempSync(join(tmpdir(), 'las-e2e-'));
  const profile = join(tmp, 'profile');
  mkdirSync(profile, { recursive: true });
  writeFileSync(join(profile, 'settings.json'), JSON.stringify({ port, startBackendOnLaunch: false, notifications: false }));
  fakeStudio(join(tmp, 'studio'), mock.bootstrap);
  const env = { ...process.env, LAS_E2E: '1', LAS_USER_DATA: profile, LAS_HOME: join(tmp, 'studio') } as Record<string, string>;
  delete env.ELECTRON_RENDERER_URL;
  delete env.LAS_DATA_DIR;
  app = await electron.launch({ args: [APP_DIR], cwd: APP_DIR, env });
  page = await app.firstWindow();
  await page.waitForSelector('.sidebar');
});

test.afterAll(async () => {
  await app?.close();
  await mock?.stop();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

test('renderer is locked down: no Node, strict CSP, app:// origin, only the typed bridge', async () => {
  expect(page.url()).toBe('app://bundle/index.html');
  const probe = await page.evaluate(() => ({
    require: typeof (window as unknown as { require?: unknown }).require,
    process: typeof (window as unknown as { process?: unknown }).process,
    bridge: Object.keys(window.las).sort(),
    csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '',
  }));
  expect(probe.require).toBe('undefined');
  expect(probe.process).toBe('undefined');
  expect(probe.bridge).toEqual(['api', 'app', 'backend', 'conn', 'media', 'on', 'settings', 'startDrag', 'upload']);
  expect(probe.csp).toContain("script-src 'self'");
  expect(probe.csp).not.toMatch(/script-src[^;]*unsafe-inline/);
  expect(probe.csp).toContain("connect-src 'self'");
  // Inline script is refused by the CSP.
  const inline = await page.evaluate(() => {
    const s = document.createElement('script');
    s.textContent = 'window.__inline = 1';
    document.body.appendChild(s);
    return (window as unknown as { __inline?: number }).__inline ?? null;
  });
  expect(inline).toBeNull();
});

test('pairs locally with the bootstrap secret and never exposes the token', async () => {
  await expect(page.locator('.conn-badge.connected')).toBeVisible();
  const pairReq = mock.requests.find((r) => r.path === '/api/v1/auth/local');
  expect(pairReq?.headers['x-local-bootstrap']).toBe(mock.bootstrap);
  const leaked = await page.evaluate(() => document.documentElement.outerHTML.includes('e2e-access') || JSON.stringify(localStorage).includes('e2e'));
  expect(leaked).toBe(false);
});

test('IPC rejects calls outside the allowlist and malformed arguments', async () => {
  const r = await page.evaluate(async () => ({
    secret: await window.las.api('pairLocal', ['x', 'y']),
    tokens: await window.las.api('mediaHeaders', []),
    traversal: await window.las.api('revoke', ['../../etc']),
    tooMany: await window.las.api('health', [1]),
    badSettings: await window.las.settings({ action: 'set', patch: { backendRoot: 'C:\\Windows' } } as never),
    badUrl: await window.las.app({ action: 'openExternal', url: 'https://evil.example.com' }),
    badChannel: (() => { try { window.las.on('las:api' as never, () => undefined); return 'subscribed'; } catch { return 'refused'; } })(),
  }));
  for (const k of ['secret', 'tokens', 'traversal', 'tooMany', 'badSettings', 'badUrl'] as const) {
    expect((r[k] as { ok: boolean }).ok, k).toBe(false);
    expect((r[k] as { error: { code: string } }).error.code, k).toBe('invalid_ipc');
  }
  expect(r.badChannel).toBe('refused');
});

test('create: Ctrl+Enter queues a job with an idempotency key, shown live in the session column', async () => {
  await page.keyboard.press('Control+1');
  const prompt = page.getByPlaceholder('Describe the image…');
  await prompt.fill('a lighthouse at dusk, e2e');
  await prompt.press('Control+Enter');
  await expect(page.locator('.session').getByText('a lighthouse at dusk, e2e')).toBeVisible();
  const post = mock.requests.find((r) => r.method === 'POST' && r.path === '/api/v1/jobs');
  expect(post?.headers['idempotency-key']).toBeTruthy();
  const body = post?.body as { task: string; model_id: string; params: Record<string, unknown> };
  expect(body.task).toBe('text_to_image');
  expect(body.model_id).toBe('z-image-turbo');
  expect(body.params.prompt).toBe('a lighthouse at dusk, e2e');
});

test('gallery: media loads through las-media://, viewer keys, compare slider', async () => {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Gallery', exact: true }).click();
  const tiles = page.locator('.grid .thumb');
  await expect(tiles).toHaveCount(2);
  const natural = await tiles.first().locator('img').evaluate(async (img: HTMLImageElement) => {
    if (!img.complete) await new Promise((r) => img.addEventListener('load', r, { once: true }));
    return { w: img.naturalWidth, src: img.getAttribute('src') };
  });
  expect(natural.src).toMatch(/^las-media:\/\/media\/[0-9a-f]{32}\/thumbnail$/);
  expect(natural.w).toBeGreaterThan(0);
  // The proxy added the token; the renderer's URL never contained it.
  expect(mock.requests.some((r) => r.path.endsWith('/thumbnail') && r.headers.authorization === 'Bearer e2e-access')).toBe(true);

  await tiles.first().click();
  await expect(page.locator('.viewer')).toBeVisible();
  await expect(page.locator('.viewer-info')).toContainText('a red apple');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.viewer-info')).toContainText('second item');
  await page.keyboard.press('Escape');
  await expect(page.locator('.viewer')).toBeHidden();

  await tiles.nth(0).click({ modifiers: ['Control'] });
  await tiles.nth(1).click({ modifiers: ['Control'] });
  await page.getByRole('button', { name: 'Compare' }).click();
  await expect(page.locator('.ab')).toBeVisible();
  await page.locator('.ab input[type=range]').fill('20');
  await expect(page.locator('.ab img').nth(1)).toHaveAttribute('style', /inset\(0px 0px 0px 20%\)|inset\(0 0 0 20%\)/);
  await page.keyboard.press('Escape');
});

test('devices: pairing QR is rendered locally and another device can be revoked', async () => {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Devices', exact: true }).click();
  await page.getByRole('button', { name: 'Make a pairing code' }).click();
  await expect(page.locator('.code')).toHaveText('ABCD-2345');
  await expect(page.locator('img.qr')).toHaveAttribute('src', /^data:image\/png;base64,/);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.locator('.modal').getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByText('Test iPhone')).toBeHidden();
  expect(mock.requests.find((r) => r.path === '/api/v1/auth/revoke')?.body).toEqual({ device_id: 'dev-phone' });
});

test('expand: drag edges, reset, and generate with the displayed sides', async () => {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Gallery', exact: true }).click();
  await page.locator('.grid .thumb').first().click();
  await page.getByRole('button', { name: 'Expand picture', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Expand picture' });
  const generate = editor.getByRole('button', { name: 'Generate', exact: true });
  const left = editor.getByRole('slider', { name: 'Left edge' });
  const top = editor.getByRole('slider', { name: 'Top edge' });
  const source = editor.getByRole('img', { name: 'Original image' });
  await expect(generate).toBeDisabled();

  await left.hover();
  const image = await source.boundingBox();
  const grip = await left.boundingBox();
  if (!image || !grip) throw new Error('The source and its left edge must be visible');
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  try {
    await page.mouse.move(x - image.width * 0.15, y);
    await expect(left).toHaveAttribute('aria-valuenow', '15');
  } finally {
    await page.mouse.up();
  }
  await expect(generate).toBeEnabled();

  await editor.getByRole('button', { name: 'Reset edges' }).click();
  await expect(left).toHaveAttribute('aria-valuenow', '0');
  await expect(generate).toBeDisabled();
  await top.press('Shift+ArrowUp');
  await expect(top).toHaveAttribute('aria-valuenow', '10');
  await editor.getByRole('textbox', { name: 'What to add (optional)' }).fill('More sky');
  await generate.click();
  await expect.poll(() => mock.requests.findLast((r) => r.method === 'POST' && r.path === '/api/v1/jobs')?.body)
    .toMatchObject({ task: 'image_expand', model_id: 'minimax-h3-image-expand',
      params: { left: 0, top: 10, right: 0, bottom: 0, prompt: 'More sky' } });
  await expect(editor).toBeHidden();
});

test('queue pause/resume reaches the server', async () => {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Server', exact: true }).click();
  await page.getByRole('button', { name: 'Pause queue' }).click();
  await expect.poll(() => mock.queuePaused).toBe(true);
  await page.getByRole('button', { name: 'Resume queue' }).click();
  await expect.poll(() => mock.queuePaused).toBe(false);
});

test('Arabic switches the whole layout to RTL without a restart', async () => {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'العربية' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('.sidebar')).toContainText('الإعدادات');
  await page.getByRole('tab', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
});

// Last: Playwright keeps waiting on the navigation the app refused.
test('navigation away from the bundle and new windows are blocked', async () => {
  await page.evaluate(() => { window.location.href = 'https://example.com/'; });
  await page.waitForTimeout(500);
  expect(page.url()).toBe('app://bundle/index.html');
  await page.evaluate(() => window.open('https://example.com/', '_blank'));
  await page.waitForTimeout(500);
  expect(app.windows().length).toBe(1);
});
