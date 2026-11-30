import { contextBridge, ipcRenderer } from 'electron';

import {
  CH, PUSH_CHANNELS, type AppMsg, type BackendAction, type ConnMsg, type MediaMsg, type PushChannel, type SettingsMsg,
  type UploadMsg,
} from '../shared/contract';

/**
 * The renderer's only door to the system: a fixed set of channels, each validated again in the
 * main process. No ipcRenderer, no Node, no arbitrary channel names reach the page.
 */
const bridge = {
  api: (method: string, args: unknown[]) => ipcRenderer.invoke(CH.api, { method, args }),
  upload: (msg: UploadMsg) => ipcRenderer.invoke(CH.upload, msg),
  backend: (action: BackendAction) => ipcRenderer.invoke(CH.backend, { action }),
  conn: (msg: ConnMsg) => ipcRenderer.invoke(CH.conn, msg),
  settings: (msg: SettingsMsg) => ipcRenderer.invoke(CH.settings, msg),
  media: (msg: MediaMsg) => ipcRenderer.invoke(CH.media, msg),
  app: (msg: AppMsg) => ipcRenderer.invoke(CH.app, msg),
  startDrag: (id: string) => ipcRenderer.send(CH.drag, { id }),
  on: (channel: PushChannel, cb: (payload: unknown) => void): (() => void) => {
    if (!(PUSH_CHANNELS as readonly string[]).includes(channel)) throw new Error('unknown channel');
    const listener = (_e: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on(channel, listener);
    return () => { ipcRenderer.removeListener(channel, listener); };
  },
};

export type LasBridge = typeof bridge;

contextBridge.exposeInMainWorld('las', bridge);
