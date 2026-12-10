import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ApiError, type ApiClient } from '@las/api-client';
import type { Media } from '@las/types';
import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent, NativeImage } from 'electron';

import {
  CH, invalid, validApiCall, validApp, validBackend, validConn, validDrag, validMedia, validSettings, validUpload,
  type AppInfo, type IpcResult,
} from '../shared/contract';
import type { BackendController } from './backend';
import { isBackendRoot } from './backend';
import type { Connection } from './connection';
import { isAppUrl } from './security';
import type { SettingsStore } from './settings';

export interface IpcDeps {
  ipcMain: IpcMain;
  conn: Connection;
  backend: BackendController;
  settings: SettingsStore;
  devServer: string | undefined;
  appInfo: () => AppInfo;
  relaunch: () => void;
  openExternal: (url: string) => Promise<void>;
  openPath: (path: string) => Promise<string>;
  chooseFolder: () => Promise<string | null>;
  chooseSavePath: (defaultName: string) => Promise<string | null>;
  dragIcon: () => NativeImage;
  tempDir: string;
  onReady: () => void;
  onSettingsChanged: () => void;
}

export function toIpcError(e: unknown): IpcResult<never> {
  if (e instanceof ApiError) return { ok: false, error: { status: e.status, code: e.code, message: e.message, details: e.details } };
  return { ok: false, error: { status: 500, code: 'internal_error', message: e instanceof Error ? e.message : String(e) } };
}

async function wrap<T>(fn: () => Promise<T> | T): Promise<IpcResult<T>> {
  try { return { ok: true, data: await fn() }; } catch (e) { return toIpcError(e); }
}

/** Invoke a validated API method. Exported for tests. */
export async function callApi(api: ApiClient, msg: unknown): Promise<IpcResult<unknown>> {
  if (!validApiCall(msg)) return invalid('API call');
  const fn = (api as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[msg.method];
  if (typeof fn !== 'function') return invalid('API call');
  return wrap(() => fn.apply(api, msg.args));
}

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'video/mp4': 'mp4' };
const extFor = (m: Pick<Media, 'mime'>) => EXT[m.mime] ?? 'bin';

async function downloadTo(api: ApiClient, id: string, dest: string): Promise<void> {
  const res = await fetch(api.url(`/api/v1/media/${id}/download`), { headers: await api.mediaHeaders() });
  if (!res.ok) throw await ApiError.fromResponse(res);
  writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
}

export function registerIpc(d: IpcDeps): void {
  const trusted = (e: IpcMainInvokeEvent | IpcMainEvent) => !!e.senderFrame && isAppUrl(e.senderFrame.url, d.devServer);
  const handle = (ch: string, fn: (msg: unknown, e: IpcMainInvokeEvent) => Promise<IpcResult<unknown>>) =>
    d.ipcMain.handle(ch, (e, msg) => (trusted(e) ? fn(msg, e) : Promise.resolve(invalid('sender'))));
  const dragCache = (id: string, ext: string) => join(d.tempDir, 'las-drag', `${id}.${ext}`);

  handle(CH.api, (msg) => callApi(d.conn.api, msg));

  handle(CH.upload, (msg) => {
    if (!validUpload(msg)) return Promise.resolve(invalid('upload'));
    const file = new File([new Uint8Array(msg.data)], msg.name, { type: msg.type });
    return wrap(() => msg.type.startsWith('video/') ? d.conn.api.uploadVideo(file) : d.conn.api.upload(file));
  });

  handle(CH.backend, async (msg) => {
    if (!validBackend(msg)) return invalid('backend action');
    const b = d.backend;
    switch (msg.action) {
      case 'status': return wrap(() => b.poll());
      case 'start': return wrap(async () => { const s = await b.start(); void d.conn.connect(); return s; });
      case 'stop': return wrap(() => b.stop());
      case 'restart': return wrap(async () => { const s = await b.restart(); void d.conn.connect(); return s; });
      case 'openLogs': return wrap(async () => {
        const dir = b.dataDir();
        if (!dir) throw new ApiError(404, 'not_found', 'The studio folder is not set');
        const err = await d.openPath(join(dir, 'logs'));
        if (err) throw new ApiError(404, 'not_found', err);
        return true;
      });
      case 'chooseRoot': return wrap(async () => {
        const dir = await d.chooseFolder();
        if (!dir) return b.state;
        if (!isBackendRoot(dir, existsSync)) {
          throw new ApiError(422, 'not_a_studio_folder',
            'That folder is not a Local AI Studio install (it needs scripts\\start.ps1, backend\\ and models\\registry.yaml).');
        }
        d.settings.setInternal({ backendRoot: dir });
        const s = await b.poll();
        void d.conn.connect();
        return s;
      });
    }
  });

  handle(CH.conn, async (msg) => {
    if (!validConn(msg)) return invalid('connection action');
    switch (msg.action) {
      case 'status': return { ok: true, data: d.conn.state };
      case 'useLocal': return wrap(() => d.conn.useLocal());
      case 'forget': return wrap(() => d.conn.forget());
      case 'pair': return wrap(() => d.conn.pairRemote(msg.url, msg.code));
      case 'accountRegister': return wrap(() => d.conn.accountRegister(msg.url, msg.email, msg.password));
      case 'accountResend': return wrap(() => d.conn.accountResend(msg.url, msg.email, msg.password));
      case 'accountVerify': return wrap(() => d.conn.accountVerify(msg.url, msg.email, msg.code));
      case 'accountLogin': return wrap(() => d.conn.accountLogin(msg.url, msg.email, msg.password));
    }
  });

  handle(CH.settings, async (msg) => {
    if (!validSettings(msg)) return invalid('settings');
    if (msg.action === 'get') return { ok: true, data: d.settings.get() };
    const next = d.settings.patch(msg.patch);
    d.onSettingsChanged();
    return { ok: true, data: next };
  });

  handle(CH.media, async (msg) => {
    if (!validMedia(msg)) return invalid('media action');
    const api = d.conn.api;
    switch (msg.action) {
      case 'openFolder': return wrap(async () => {
        const dir = d.backend.dataDir();
        if (!dir || d.conn.state.mode !== 'local') throw new ApiError(409, 'not_local', 'Only available for the studio on this PC');
        const err = await d.openPath(join(dir, 'media', 'outputs'));
        if (err) throw new ApiError(404, 'not_found', err);
        return true;
      });
      case 'saveAs': return wrap(async () => {
        const m = await api.mediaItem(msg.id);
        const dest = await d.chooseSavePath(`local-ai-studio-${m.id.slice(0, 8)}.${extFor(m)}`);
        if (!dest) return false;
        await downloadTo(api, m.id, dest);
        return true;
      });
      case 'prepareDrag': return wrap(async () => {
        const m = await api.mediaItem(msg.id);
        const file = dragCache(m.id, extFor(m));
        if (!existsSync(file) || statSync(file).size !== m.bytes) {
          mkdirSync(join(d.tempDir, 'las-drag'), { recursive: true });
          await downloadTo(api, m.id, file);
        }
        return true;
      });
    }
  });

  // startDrag must run synchronously in the dragstart turn, so the file is prepared beforehand.
  d.ipcMain.on(CH.drag, (e, msg) => {
    if (!trusted(e) || !validDrag(msg)) return;
    const file = Object.values(EXT).map((x) => dragCache(msg.id, x)).find((f) => existsSync(f));
    if (file) e.sender.startDrag({ file, icon: d.dragIcon() });
  });

  handle(CH.app, async (msg) => {
    if (!validApp(msg)) return invalid('app action');
    switch (msg.action) {
      case 'info': return { ok: true, data: d.appInfo() };
      case 'relaunch': d.relaunch(); return { ok: true, data: true };
      case 'openExternal': return wrap(async () => { await d.openExternal(msg.url); return true; });
      case 'ready': d.onReady(); return { ok: true, data: true };
    }
  });
}
