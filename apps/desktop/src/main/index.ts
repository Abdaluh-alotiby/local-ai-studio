import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';

import type { Job, WsEvent, WsTelemetry } from '@las/types';
import {
  app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, Notification, protocol, safeStorage, shell,
} from 'electron';

import { CH, type ConnState } from '../shared/contract';
import { BackendController, isBackendRoot } from './backend';
import { Connection } from './connection';
import { registerIpc } from './ipc';
import { APP_ORIGIN, SCHEME_PRIVILEGES, appFilePath, fileUrl, proxyMedia } from './protocol';
import { lockDown, secureWebPreferences } from './security';
import { SecureSession } from './session';
import { SettingsStore } from './settings';
import { StudioTray } from './tray';

// ---- before ready -------------------------------------------------------------------------------
app.setName('Local AI Studio');
app.setAppUserModelId('com.almorjy.localaistudio.desktop');
const SMOKE = process.argv.includes('--smoke-test');
const E2E = process.env.LAS_E2E === '1';
if (process.env.LAS_USER_DATA) app.setPath('userData', process.env.LAS_USER_DATA); // tests only: isolated profile

const settings = new SettingsStore(join(app.getPath('userData'), 'settings.json'));
// Chromium's GPU process uses VRAM that generation jobs need. Off = no GPU compositing or video decode.
if (!settings.get().hardwareAcceleration) app.disableHardwareAcceleration();
protocol.registerSchemesAsPrivileged(SCHEME_PRIVILEGES.map((s) => ({ scheme: s.scheme, privileges: { ...s.privileges } })));

if (!SMOKE && !E2E && !app.requestSingleInstanceLock()) app.quit();

const DEV_SERVER = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
const RESOURCES = app.isPackaged ? process.resourcesPath : join(__dirname, '../../resources');
const readText = (p: string): string | null => { try { return readFileSync(p, 'utf8'); } catch { return null; } };

/** Repository folder: the saved choice, LAS_HOME, or (when developing) this checkout. */
function backendRoot(): string | null {
  const candidates = [settings.get().backendRoot, process.env.LAS_HOME ?? null,
    !app.isPackaged ? resolve(app.getAppPath(), '../..') : null];
  return candidates.find((c) => isBackendRoot(c, existsSync)) ?? settings.get().backendRoot ?? null;
}

let win: BrowserWindow | null = null;
let tray: StudioTray | null = null;
let quitting = false;

const backend = new BackendController({
  spawn: (file, args, opts) => spawn(file, args, opts),
  health: async (url) => {
    const r = await net.fetch(`${url}/api/v1/health`, { signal: AbortSignal.timeout(2500) }).catch(() => null);
    return !!r && r.ok;
  },
  exists: existsSync,
  readText,
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as NodeJS.Timeout),
  now: () => Date.now(),
}, backendRoot, () => settings.get().port);

const session = new SecureSession(join(app.getPath('userData'), 'session.bin'), safeStorage, null);
const conn = new Connection(session, settings, backend, `${hostname()} (desktop)`, readText);

function send(channel: string, payload: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function show(): void {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function notify(ev: WsEvent): void {
  if (!settings.get().notifications || !Notification.isSupported() || win?.isFocused()) return;
  const job = (ev.data as { job?: Job }).job;
  if (!job || (ev.event !== 'job.completed' && ev.event !== 'job.failed')) return;
  const ar = settings.get().language === 'ar';
  const prompt = typeof job.params?.prompt === 'string' ? job.params.prompt.slice(0, 90) : '';
  const n = new Notification({
    title: ev.event === 'job.completed' ? (ar ? 'اكتمل التوليد' : 'Generation finished')
      : (ar ? 'فشل التوليد' : 'Generation failed'),
    body: ev.event === 'job.completed' ? prompt : (job.error?.message ?? prompt),
    icon: join(RESOURCES, 'icon.png'),
  });
  n.on('click', () => { show(); send(CH.navigate, { screen: 'create', jobId: job.id }); });
  n.show();
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1100, minHeight: 700, show: false, backgroundColor: '#000000',
    title: 'Local AI Studio', icon: join(RESOURCES, 'icon.png'), autoHideMenuBar: true,
    webPreferences: secureWebPreferences(join(__dirname, '../preload/index.js'), !app.isPackaged),
  });
  lockDown(win.webContents, DEV_SERVER, shell);
  win.once('ready-to-show', () => { if (!SMOKE) win?.show(); });
  win.on('close', (e) => {
    if (!quitting && settings.get().closeToTray && !SMOKE && !E2E) { e.preventDefault(); win?.hide(); }
  });
  win.on('closed', () => { win = null; });
  void win.loadURL(DEV_SERVER ?? `${APP_ORIGIN}/index.html`);
}

function quit(): void {
  quitting = true;
  app.quit();
}

app.on('second-instance', () => show());
app.on('before-quit', () => { quitting = true; conn.close(); backend.unwatch(); tray?.destroy(); });
app.on('window-all-closed', () => { if (SMOKE || E2E || quitting) app.quit(); });

void app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  const rendererDir = join(__dirname, '../renderer');
  protocol.handle('app', (req) => {
    const p = appFilePath(rendererDir, req.url);
    return p ? net.fetch(fileUrl(p)) : new Response('Not found', { status: 404 });
  });
  protocol.handle('las-media', (req) => proxyMedia(req, conn.api));

  registerIpc({
    ipcMain, conn, backend, settings, devServer: DEV_SERVER,
    appInfo: () => ({
      version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome,
      node: process.versions.node, packaged: app.isPackaged, safeStorage: safeStorage.isEncryptionAvailable(),
    }),
    relaunch: () => { app.relaunch(); quit(); },
    openExternal: (url) => shell.openExternal(url),
    openPath: (p) => shell.openPath(p),
    chooseFolder: async () => {
      const r = await dialog.showOpenDialog(win!, { title: 'Local AI Studio folder', properties: ['openDirectory'] });
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    chooseSavePath: async (name) => {
      const r = await dialog.showSaveDialog(win!, { defaultPath: join(app.getPath('pictures'), name) });
      return r.canceled ? null : r.filePath ?? null;
    },
    dragIcon: () => nativeImage.createFromPath(join(RESOURCES, 'icon.png')).resize({ width: 64, height: 64 }),
    tempDir: app.getPath('temp'),
    onReady: () => {
      if (SMOKE) {
        process.stdout.write('SMOKE_OK renderer loaded\n');
        setTimeout(() => app.exit(0), 200);
      }
    },
    onSettingsChanged: () => send(CH.state, { settings: settings.get() }),
  });

  createWindow();

  if (SMOKE) {
    setTimeout(() => { process.stderr.write('SMOKE_FAIL renderer did not report ready\n'); app.exit(2); }, 45_000);
    return;
  }

  tray = new StudioTray(nativeImage.createFromPath(join(RESOURCES, 'icon.png')).resize({ width: 32, height: 32 }), {
    show,
    pauseQueue: () => void conn.api.pauseQueue().catch(() => undefined),
    resumeQueue: () => void conn.api.resumeQueue().catch(() => undefined),
    startBackend: () => void backend.start().then(() => conn.connect()),
    stopBackend: () => void backend.stop(),
    quit,
  }, () => settings.get().language);

  backend.on('state', (s) => {
    send(CH.state, { backend: s });
    tray?.setBackend(s);
    if (s.status === 'running' && settings.get().mode === 'local' && conn.state.status !== 'connected') void conn.connect();
  });
  backend.on('crash', () => {
    if (!Notification.isSupported()) return;
    new Notification({ title: 'Local AI Studio', body: settings.get().language === 'ar'
      ? 'توقف الخادم عن الاستجابة.' : 'The studio server stopped responding.' }).show();
  });
  conn.on('state', (s: ConnState) => { send(CH.state, { conn: s }); tray?.setConn(s); });
  conn.on('event', (ev: WsEvent) => { send(CH.event, ev); tray?.onEvent(ev); notify(ev); });
  conn.on('telemetry', (t: WsTelemetry) => { send(CH.telemetry, t); tray?.onTelemetry(t); });

  backend.watch(3000);
  const first = await backend.poll();
  if (settings.get().mode === 'local' && first.status === 'stopped' && settings.get().startBackendOnLaunch && !E2E) {
    await backend.start();
  }
  await conn.connect();
});
