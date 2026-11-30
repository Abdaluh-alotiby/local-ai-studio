import type { WebContents, WebPreferences } from 'electron';

import { allowedExternal } from '../shared/contract';
import { APP_ORIGIN } from './protocol';

/** Electron security checklist, in one place so a test can assert it. */
export function secureWebPreferences(preload: string, devTools: boolean): WebPreferences {
  return {
    preload,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    webviewTag: false,
    navigateOnDragDrop: false,
    spellcheck: false,
    devTools,
  };
}

/** Origins the window may show: the packaged bundle, or the Vite dev server in development. */
export function isAppUrl(url: string, devServer: string | undefined): boolean {
  try {
    const u = new URL(url);
    if (`${u.protocol}//${u.host}` === APP_ORIGIN) return true;
    if (devServer) {
      const d = new URL(devServer);
      return u.origin === d.origin && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
    }
  } catch { /* not a URL */ }
  return false;
}

export interface Opener { openExternal(url: string): Promise<void> }

/** No navigation away from the app, no new windows, no webviews, no permissions. */
export function lockDown(wc: WebContents, devServer: string | undefined, shell: Opener): void {
  wc.on('will-navigate', (e, url) => { if (!isAppUrl(url, devServer)) e.preventDefault(); });
  wc.on('will-redirect', (e, url) => { if (!isAppUrl(url, devServer)) e.preventDefault(); });
  wc.on('will-attach-webview', (e) => e.preventDefault());
  wc.setWindowOpenHandler(({ url }) => {
    if (allowedExternal(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  wc.session.setPermissionCheckHandler(() => false);
}
