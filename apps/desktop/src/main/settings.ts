import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { DEFAULT_SETTINGS, SETTINGS_PATCH, type DesktopSettings } from '../shared/contract';

/** Desktop settings in userData/settings.json. Unknown or invalid values fall back to defaults. */
export class SettingsStore {
  private value: DesktopSettings;

  constructor(private readonly file: string) {
    this.value = this.read();
  }

  get(): DesktopSettings {
    return { ...this.value };
  }

  /** Renderer-originated patch: already validated against SETTINGS_PATCH by the IPC layer. */
  patch(p: Partial<DesktopSettings>): DesktopSettings {
    this.value = { ...this.value, ...p };
    this.write();
    return this.get();
  }

  /** Main-process-only fields (backendRoot, mode, remoteUrl). */
  setInternal(p: Partial<Pick<DesktopSettings, 'backendRoot' | 'mode' | 'remoteUrl'>>): DesktopSettings {
    return this.patch(p);
  }

  private read(): DesktopSettings {
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, unknown>;
      const out: DesktopSettings = { ...DEFAULT_SETTINGS };
      for (const [k, v] of Object.entries(raw)) {
        if (k in SETTINGS_PATCH ? SETTINGS_PATCH[k]!(v) : false) (out as unknown as Record<string, unknown>)[k] = v;
      }
      if (typeof raw.backendRoot === 'string' && raw.backendRoot.length < 1000) out.backendRoot = raw.backendRoot;
      if (raw.mode === 'remote' || raw.mode === 'local') out.mode = raw.mode;
      if (typeof raw.remoteUrl === 'string' && /^https?:\/\//.test(raw.remoteUrl)) out.remoteUrl = raw.remoteUrl;
      return out;
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  private write(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.value, null, 2), 'utf8');
    renameSync(tmp, this.file);
  }
}
