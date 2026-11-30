import * as Device from 'expo-device';
import { Platform } from 'react-native';
import { create } from 'zustand';
import { normalizeServerUrl } from '@las/core';
import type { WsTelemetry } from '@las/types';

import { api, loadServer, onAuthLost, saveServer, type ServerInfo } from '@/lib/api';

export type Connection = 'unknown' | 'connecting' | 'online' | 'reconnecting' | 'offline';

interface SessionState {
  ready: boolean;
  server: ServerInfo | null;
  paired: boolean;
  authLost: boolean;
  connection: Connection;
  telemetry: WsTelemetry | null;
  bootstrap: () => Promise<void>;
  pair: (args: { code: string; urls: string[]; name?: string }) => Promise<ServerInfo>;
  /** Try every known URL and switch to the first that answers (LAN ↔ Tailscale roaming). */
  reprobe: () => Promise<boolean>;
  forget: () => Promise<void>;
  setConnection: (c: Connection) => void;
  setTelemetry: (t: WsTelemetry) => void;
}

export function deviceName(): string {
  return Device.deviceName ?? Device.modelName ?? `${Platform.OS} device`;
}

const platform = (): 'ios' | 'android' | 'other' =>
  Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : 'other';

export const useSession = create<SessionState>((set, get) => ({
  ready: false,
  server: null,
  paired: false,
  authLost: false,
  connection: 'unknown',
  telemetry: null,

  bootstrap: async () => {
    onAuthLost(() => set({ paired: false, authLost: true, connection: 'offline' }));
    const server = await loadServer().catch(() => null);
    if (server) api.setBaseUrl(server.active);
    await api.init().catch(() => undefined);
    set({ server, paired: !!server && api.isPaired, ready: true });
  },

  pair: async ({ code, urls, name }) => {
    const candidates = urls.map((u) => normalizeServerUrl(u)).filter((u): u is string => !!u);
    const active = await api.probe(candidates);
    if (!active) throw Object.assign(new Error('unreachable'), { code: 'unreachable' });
    api.setBaseUrl(active);
    await api.pair(code, deviceName(), platform());
    let pcName = name ?? active;
    try { pcName = name ?? (await api.systemInfo()).server.hostname; } catch { /* keep the URL as name */ }
    const server: ServerInfo = { name: pcName, urls: [active, ...candidates.filter((u) => u !== active)], active };
    await saveServer(server);
    set({ server, paired: true, authLost: false, connection: 'connecting' });
    return server;
  },

  reprobe: async () => {
    const s = get().server;
    if (!s) return false;
    const active = await api.probe(s.urls);
    if (!active) return false;
    if (active !== s.active) {
      const next = { ...s, active };
      api.setBaseUrl(active);
      await saveServer(next);
      set({ server: next });
    }
    return true;
  },

  forget: async () => {
    const id = api.deviceId;
    if (id) await api.revoke(id).catch(() => undefined);
    await api.forget();
    await saveServer(null);
    api.setBaseUrl(null);
    set({ server: null, paired: false, authLost: false, connection: 'unknown', telemetry: null });
  },

  setConnection: (connection) => { if (get().connection !== connection) set({ connection }); },
  setTelemetry: (telemetry) => set({ telemetry }),
}));
