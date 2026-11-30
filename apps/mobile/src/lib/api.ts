import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { ApiClient, type TokenStore } from '@las/api-client';
import type { TokenPair } from '@las/types';

/** The paired PC. `active` is the URL that answered last; `urls` are all candidates (Tailscale, LAN). */
export interface ServerInfo { name: string; urls: string[]; active: string }

const TOKENS_KEY = 'las.tokens.v1';
const SERVER_KEY = 'las.server.v1';
const opts: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

/**
 * Keychain/Keystore on iOS and Android. The web build exists only as a development harness
 * (`expo start --web` against a local server); it keeps tokens in sessionStorage, which dies with the tab.
 */
const store = Platform.OS === 'web'
  ? {
    getItemAsync: async (k: string, _o?: unknown) => globalThis.sessionStorage?.getItem(k) ?? null,
    setItemAsync: async (k: string, v: string, _o?: unknown) => { globalThis.sessionStorage?.setItem(k, v); },
    deleteItemAsync: async (k: string, _o?: unknown) => { globalThis.sessionStorage?.removeItem(k); },
  }
  : SecureStore;

/** Tokens live in the iOS Keychain / Android Keystore, never in plain files. */
const secureTokens: TokenStore = {
  async load() {
    const raw = await store.getItemAsync(TOKENS_KEY, opts);
    if (!raw) return null;
    try { return JSON.parse(raw) as TokenPair; } catch { return null; }
  },
  async save(pair) {
    if (pair) await store.setItemAsync(TOKENS_KEY, JSON.stringify(pair), opts);
    else await store.deleteItemAsync(TOKENS_KEY, opts);
  },
};

export async function loadServer(): Promise<ServerInfo | null> {
  const raw = await store.getItemAsync(SERVER_KEY, opts);
  if (!raw) return null;
  try { return JSON.parse(raw) as ServerInfo; } catch { return null; }
}

export async function saveServer(s: ServerInfo | null): Promise<void> {
  if (s) await store.setItemAsync(SERVER_KEY, JSON.stringify(s), opts);
  else await store.deleteItemAsync(SERVER_KEY, opts);
}

let authLostHandler: () => void = () => undefined;
export const onAuthLost = (fn: () => void) => { authLostHandler = fn; };

export const api = new ApiClient({ tokens: secureTokens, onAuthLost: () => authLostHandler() });
