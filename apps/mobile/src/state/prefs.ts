import { File, Paths } from 'expo-file-system';
import { create } from 'zustand';

import type { Language } from '@/i18n';

/** Device-local preferences (not secrets: those live in SecureStore). */
export interface Prefs {
  theme: 'system' | 'dark' | 'light';
  language: 'system' | Language;
  notifyOnComplete: boolean;
  haptics: boolean;
  lastModel: { image?: string; video?: string };
}

const DEFAULTS: Prefs = { theme: 'system', language: 'system', notifyOnComplete: true, haptics: true, lastModel: {} };

const prefsFile = () => new File(Paths.document, 'prefs.json');

function read(): Prefs {
  try {
    const f = prefsFile();
    if (!f.exists) return DEFAULTS;
    return { ...DEFAULTS, ...(JSON.parse(f.textSync()) as Partial<Prefs>) };
  } catch {
    return DEFAULTS;
  }
}

async function write(p: Prefs): Promise<void> {
  try {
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
