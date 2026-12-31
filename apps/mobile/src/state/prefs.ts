import { File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { create } from 'zustand';

import type { Language } from '@/i18n';

/** Device-local preferences (not secrets: those live in SecureStore). */
export interface Prefs {
  theme: 'system' | 'dark' | 'light';
  language: 'system' | Language;
  notifyOnComplete: boolean;
  haptics: boolean;
  dreamerEnabled: boolean;
  lastModel: { image?: string; video?: string };
}

const DEFAULTS: Prefs = {
  theme: 'system', language: 'system', notifyOnComplete: true, haptics: true, dreamerEnabled: false, lastModel: {},
};

const prefsFile = () => new File(Paths.document, 'prefs.json');
const WEB_PREFS_KEY = 'las.prefs.v1';

function read(): Prefs {
  try {
    if (Platform.OS === 'web') {
      const raw = globalThis.localStorage?.getItem(WEB_PREFS_KEY);
      return raw ? { ...DEFAULTS, ...JSON.parse(raw) } : DEFAULTS;
    }
    const f = prefsFile();
    if (!f.exists) return DEFAULTS;
    return { ...DEFAULTS, ...(JSON.parse(f.textSync()) as Partial<Prefs>) };
  } catch {
    return DEFAULTS;
  }
}

async function write(p: Prefs): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      globalThis.localStorage?.setItem(WEB_PREFS_KEY, JSON.stringify(p));
      return;
    }
    const f = prefsFile();
    if (!f.exists) f.create();
    await f.write(JSON.stringify(p));
  } catch {
    // Preferences are a convenience; failing to persist them must never break the app.
  }
}

interface PrefsState extends Prefs {
  set: (patch: Partial<Prefs>) => void;
}

export const usePrefs = create<PrefsState>((set, get) => ({
  ...read(),
  set: (patch) => {
    set(patch);
    const { set: _s, ...rest } = { ...get(), ...patch };
    void write(rest);
  },
}));
