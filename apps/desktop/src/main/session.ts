import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import type { TokenStore } from '@las/api-client';
import type { TokenPair } from '@las/types';

/** Electron's safeStorage (Windows DPAPI): only this Windows user on this PC can decrypt. */
export interface Crypter {
  isEncryptionAvailable(): boolean;
  encryptString(s: string): Buffer;
  decryptString(b: Buffer): string;
}

interface Saved { baseUrl: string; pair: TokenPair }

/**
 * Device tokens for one server, encrypted with safeStorage in userData/session.bin. Never in
 * localStorage, never in the renderer. When encryption is unavailable the tokens live in memory
 * only, so the user pairs again after a restart instead of having them stored in plain text.
 */
export class SecureSession implements TokenStore {
  private memory: Saved | null = null;

  constructor(private readonly file: string, private readonly crypt: Crypter, private baseUrl: string | null) {}

  get persistent(): boolean { return this.crypt.isEncryptionAvailable(); }

  setBaseUrl(url: string | null): void { this.baseUrl = url; }

  /** The server the saved tokens belong to, if any. */
  savedBaseUrl(): string | null { return this.readSaved()?.baseUrl ?? null; }

  load(): TokenPair | null {
    const s = this.readSaved();
    return s && s.baseUrl === this.baseUrl ? s.pair : null;
  }

  save(pair: TokenPair | null): void {
    if (!pair || !this.baseUrl) {
      // Clearing only forgets this server's tokens. Switching to a server we have no tokens for
      // must not delete the session saved for the other one.
      const cur = this.readSaved();
      if (cur && cur.baseUrl === this.baseUrl) {
        this.memory = null;
        rmSync(this.file, { force: true });
      }
      return;
    }
    const saved: Saved = { baseUrl: this.baseUrl, pair };
    this.memory = saved;
    if (!this.persistent) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, this.crypt.encryptString(JSON.stringify(saved)));
    renameSync(tmp, this.file);
  }

  private readSaved(): Saved | null {
    if (this.memory) return this.memory;
    if (!this.persistent) return null;
    try {
      const s = JSON.parse(this.crypt.decryptString(readFileSync(this.file))) as Saved;
      if (typeof s.baseUrl !== 'string' || !s.pair?.access_token) return null;
      this.memory = s;
      return s;
    } catch {
      return null;
    }
  }
}
