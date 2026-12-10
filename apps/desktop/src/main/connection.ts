import { EventEmitter } from 'node:events';
import { join } from 'node:path';

import { ApiClient, ApiError, EventSocket, type SocketState } from '@las/api-client';
import type { WsEvent, WsTelemetry } from '@las/types';

import type { ConnState } from '../shared/contract';
import type { BackendController } from './backend';
import type { SecureSession } from './session';
import type { SettingsStore } from './settings';

const CHANNELS = ['jobs', 'downloads', 'system'] as const;

/**
 * The one place that talks to the studio. Owns the API client, the tokens and the three event
 * sockets; the renderer only sees results and events.
 *
 * Local mode pairs automatically with the owner-only bootstrap secret the gateway writes to
 * data/secrets on start: a normal, revocable device, never an unauthenticated shortcut.
 * Remote mode (another PC on the network) pairs with a code, exactly like the phone app.
 */
export class Connection extends EventEmitter {
  readonly api: ApiClient;
  private sockets: EventSocket[] = [];
  private st: ConnState;
  private connecting: Promise<ConnState> | null = null;

  constructor(
    private readonly session: SecureSession,
    private readonly settings: SettingsStore,
    private readonly backend: BackendController,
    private readonly deviceName: string,
    private readonly readText: (p: string) => string | null,
  ) {
    super();
    this.api = new ApiClient({
      baseUrl: null,
      tokens: session,
      timeoutMs: 30_000,
      onAuthLost: () => this.onAuthLost(),
    });
    this.st = {
      mode: settings.get().mode, status: 'disconnected', baseUrl: null, deviceId: null,
      sockets: { jobs: 'idle', downloads: 'idle', system: 'idle' }, error: null,
    };
  }

  get state(): ConnState { return { ...this.st, sockets: { ...this.st.sockets } }; }

  private update(p: Partial<ConnState>): void {
    this.st = { ...this.st, ...p };
    this.emit('state', this.state);
  }

  private targetUrl(): string | null {
    const s = this.settings.get();
    return s.mode === 'local' ? this.backend.localUrl : s.remoteUrl;
  }

  private async useServer(url: string | null): Promise<void> {
    if (this.api.baseUrl === url) return;
    this.stopSockets();
    this.session.setBaseUrl(url);
    this.api.setBaseUrl(url);
    // Load the tokens saved for this server (or none) without re-saving them.
    const saved = this.session.load();
    await this.api.setTokens(saved);
  }

  /** Connect (or reconnect) to the configured server. Safe to call repeatedly. */
  connect(): Promise<ConnState> {
    if (!this.connecting) this.connecting = this.doConnect().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  private async doConnect(): Promise<ConnState> {
    const s = this.settings.get();
    const url = this.targetUrl();
    this.update({ mode: s.mode, baseUrl: url, error: null });
    if (!url) { this.update({ status: 'unpaired' }); return this.state; }
    await this.useServer(url);
    this.update({ status: 'connecting' });
    try {
      const health = await this.api.health();
      this.update({ accountMode: health.auth_mode === 'email' });
    } catch (e) {
      this.stopSockets();
      this.update({ status: 'disconnected', error: errInfo(e) });
      return this.state;
    }
    try {
      if (!this.api.isPaired) {
        if (this.api.usesAccounts) { this.update({ status: 'unpaired', deviceId: null }); return this.state; }
        if (s.mode !== 'local') { this.update({ status: 'unpaired', deviceId: null }); return this.state; }
        await this.pairLocal();
      }
      await this.api.me();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401 && s.mode === 'local' && !this.api.usesAccounts) {
        // Revoked from another device, or the database was reset: pair again with the bootstrap secret.
        await this.api.setTokens(null);
        try { await this.pairLocal(); await this.api.me(); } catch (e2) {
          this.update({ status: 'error', error: errInfo(e2) });
          return this.state;
        }
      } else if (e instanceof ApiError && e.status === 401) {
        this.update({ status: 'unpaired', deviceId: null, error: errInfo(e) });
        return this.state;
      } else {
        this.update({ status: 'error', error: errInfo(e) });
        return this.state;
      }
    }
    if (!this.api.usesAccounts) this.startSockets();
    this.update({ status: 'connected', deviceId: this.api.deviceId, error: null });
    return this.state;
  }

  private async pairLocal(): Promise<void> {
    const dataDir = this.backend.dataDir();
    const secret = dataDir ? this.readText(join(dataDir, 'secrets', 'local-bootstrap.token'))?.trim() : null;
    if (!secret) {
      throw new ApiError(0, 'bootstrap_missing',
        'The local pairing secret was not found. Start the server from this app or with scripts\\start.ps1.');
    }
    await this.api.pairLocal(this.deviceName, secret);
  }

  async pairRemote(url: string, code: string): Promise<ConnState> {
    const base = url.replace(/\/+$/, '');
    this.settings.setInternal({ mode: 'remote', remoteUrl: base });
    await this.useServer(base);
    this.update({ mode: 'remote', baseUrl: base, status: 'connecting', error: null });
    try {
      await this.api.health();
      await this.api.pair(code.trim().toUpperCase().replace(/^(\w{4})(\w{4})$/, '$1-$2'), this.deviceName, 'desktop');
    } catch (e) {
      this.update({ status: 'unpaired', error: errInfo(e) });
      return this.state;
    }
    return this.connect();
  }

  private async accountServer(url: string): Promise<void> {
    const base = url.replace(/\/+$/, '');
    await this.useServer(base);
    const health = await this.api.health();
    if (health.auth_mode !== 'email') throw new ApiError(409, 'account_mode_required', 'This server uses device pairing');
    this.update({ baseUrl: base, accountMode: true });
  }

  async accountRegister(url: string, email: string, password: string): Promise<void> {
    await this.accountServer(url);
    await this.api.accountRegister(email, password);
  }

  async accountResend(url: string, email: string, password: string): Promise<void> {
    await this.accountServer(url);
    await this.api.accountResend(email, password);
  }

  async accountVerify(url: string, email: string, code: string): Promise<void> {
    await this.accountServer(url);
    const result = await this.api.accountVerify(email, code);
    if (!result.verified) throw new ApiError(400, 'invalid_code', 'Invalid verification code');
  }

  async accountLogin(url: string, email: string, password: string): Promise<ConnState> {
    await this.accountServer(url);
    if (url.replace(/\/+$/, '') !== this.backend.localUrl) {
      this.settings.setInternal({ mode: 'remote', remoteUrl: url.replace(/\/+$/, '') });
    } else {
      this.settings.setInternal({ mode: 'local' });
    }
    await this.api.accountLogin(email, password);
    return this.connect();
  }

  async useLocal(): Promise<ConnState> {
    this.settings.setInternal({ mode: 'local' });
    return this.connect();
  }

  /** Sign this app out: revoke its device on the server (best effort) and drop the tokens. */
  async forget(): Promise<ConnState> {
    const id = this.api.deviceId;
    if (id && !this.api.usesAccounts) await this.api.revoke(id).catch(() => undefined);
    await this.api.forget();
    this.stopSockets();
    this.update({ status: 'unpaired', deviceId: null });
    return this.state;
  }

  private onAuthLost(): void {
    this.stopSockets();
    this.update({ status: 'unpaired', deviceId: null });
    if (this.settings.get().mode === 'local' && !this.api.usesAccounts) setTimeout(() => void this.connect(), 500);
  }

  private startSockets(): void {
    if (this.sockets.length) return;
    for (const channel of CHANNELS) {
      const sock = new EventSocket({
        channel,
        url: () => this.api.wsUrl(channel),
        token: () => this.api.accessToken(),
        onEvent: (ev: WsEvent) => this.emit('event', ev),
        onTelemetry: (t: WsTelemetry) => this.emit('telemetry', t),
        onState: (s: SocketState) => this.update({ sockets: { ...this.st.sockets, [channel]: s } }),
        onAuthError: async () => {
          try { await this.api.me(); return true; } catch { return false; }
        },
        WebSocketImpl: globalThis.WebSocket,
      });
      sock.start();
      this.sockets.push(sock);
    }
  }

  private stopSockets(): void {
    for (const s of this.sockets) s.stop();
    this.sockets = [];
  }

  close(): void { this.stopSockets(); }
}

function errInfo(e: unknown): { code: string; message: string } {
  if (e instanceof ApiError) return { code: e.code, message: e.message };
  return { code: 'error', message: e instanceof Error ? e.message : String(e) };
}
