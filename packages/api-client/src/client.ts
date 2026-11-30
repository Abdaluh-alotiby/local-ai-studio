import type {
  BenchmarkRow, Capabilities, Collection, Device, Download, Job, JobBody, JobCreated, JobList, JobRef,
  Me, Media, MediaList, MediaPatch, Memory, Model, ModelList, PairingCode, Preset, PresetBody, ServerSettings,
  StorageEntry, SystemInfo, TokenPair, Gpu,
} from '@las/types';
import { ApiError } from './errors';

export interface TokenStore {
  load(): Promise<TokenPair | null> | TokenPair | null;
  save(pair: TokenPair | null): Promise<void> | void;
}

export class MemoryTokenStore implements TokenStore {
  constructor(private pair: TokenPair | null = null) {}
  load() { return this.pair; }
  save(p: TokenPair | null) { this.pair = p; }
}

export interface ClientOptions {
  baseUrl?: string | null;
  tokens: TokenStore;
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** Called when the refresh token is rejected: the device was revoked or the pairing expired. */
  onAuthLost?: (err: ApiError) => void;
}

/** A file to upload. On React Native this is `{ uri, name, type }`; elsewhere a Blob. */
export type UploadFile = { uri: string; name: string; type: string } | Blob;

type Query = Record<string, string | number | boolean | null | undefined>;

interface RequestOptions {
  body?: unknown;
  query?: Query;
  headers?: Record<string, string>;
  auth?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const REFRESH_EARLY_MS = 60_000;

export class ApiClient {
  private base: string | null;
  private creds: TokenPair | null = null;
  private loaded = false;
  private refreshing: Promise<TokenPair> | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly opts: ClientOptions) {
    this.base = opts.baseUrl ? opts.baseUrl.replace(/\/+$/, '') : null;
    this.fetchImpl = opts.fetch ?? ((...a) => fetch(...a));
    this.timeoutMs = opts.timeoutMs ?? 20_000;
  }

  // ---- connection & tokens ------------------------------------------------------------------
  get baseUrl(): string | null { return this.base; }
  setBaseUrl(url: string | null): void { this.base = url ? url.replace(/\/+$/, '') : null; }

  async init(): Promise<void> {
    if (!this.loaded) {
      this.creds = (await this.opts.tokens.load()) ?? null;
      this.loaded = true;
    }
  }

  get isPaired(): boolean { return this.creds !== null; }
  get deviceId(): string | null { return this.creds?.device_id ?? null; }

  async setTokens(pair: TokenPair | null): Promise<void> {
    this.creds = pair;
    this.loaded = true;
    await this.opts.tokens.save(pair);
  }

  /** A valid access token, refreshed first if it expires within a minute. */
  async accessToken(): Promise<string | null> {
    await this.init();
    if (!this.creds) return null;
    if (Date.parse(this.creds.access_expires_at) - Date.now() < REFRESH_EARLY_MS) {
      try {
        await this.refresh();
      } catch (e) {
        if (e instanceof ApiError && e.isNetwork) return this.creds?.access_token ?? null;
        throw e;
      }
    }
    return this.creds?.access_token ?? null;
  }

  /** Headers for native image/video components that load media URLs directly. */
  async mediaHeaders(): Promise<Record<string, string>> {
    const t = await this.accessToken();
    return t ? { Authorization: `Bearer ${t}` } : {};
  }

  url(path: string, query?: Query): string {
    if (!this.base) throw new ApiError(0, 'not_paired', 'No server selected');
    const q = query ? Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '') : [];
    const qs = q.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&');
    return `${this.base}${path}${qs ? `?${qs}` : ''}`;
  }

  wsUrl(channel: 'jobs' | 'downloads' | 'system'): string {
    return this.url(`/api/v1/ws/${channel}`).replace(/^http/, 'ws');
  }

  private refresh(): Promise<TokenPair> {
    if (!this.refreshing) {
      const rt = this.creds?.refresh_token;
      this.refreshing = (async () => {
        if (!rt) throw new ApiError(401, 'not_paired', 'This device is not paired');
        try {
          const pair = await this.raw<TokenPair>('POST', '/api/v1/auth/refresh', { body: { refresh_token: rt }, auth: false });
          await this.setTokens(pair);
          return pair;
        } catch (e) {
          if (e instanceof ApiError && e.status === 401) {
            await this.setTokens(null);
            this.opts.onAuthLost?.(e);
          }
          throw e;
        }
      })().finally(() => { this.refreshing = null; });
    }
    return this.refreshing;
  }

  // ---- transport ----------------------------------------------------------------------------
  private async raw<T>(method: string, path: string, o: RequestOptions = {}): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json', ...o.headers };
    let body: BodyInit | undefined;
    if (o.body instanceof FormData) body = o.body;
    else if (o.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(o.body);
    }
    if (o.auth !== false) {
      const t = await this.accessToken();
      if (!t) throw new ApiError(401, 'not_paired', 'This device is not paired');
      headers.Authorization = `Bearer ${t}`;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? this.timeoutMs);
    const onAbort = () => ctrl.abort();
    o.signal?.addEventListener('abort', onAbort);
    let res: Response;
    try {
      res = await this.fetchImpl(this.url(path, o.query), { method, headers, body, signal: ctrl.signal });
    } catch (e) {
      if (ctrl.signal.aborted && !o.signal?.aborted) throw new ApiError(0, 'timeout', 'The server did not respond in time');
      if (o.signal?.aborted) throw e;
      throw new ApiError(0, 'network_error', e instanceof Error ? e.message : 'Network request failed');
    } finally {
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
    }
    if (!res.ok) throw await ApiError.fromResponse(res);
    if (res.status === 204) return undefined as T;
    try {
      return (await res.json()) as T;
    } catch {
      throw new ApiError(res.status, 'bad_response', 'The server sent an unreadable response');
    }
  }

  /** Request with one transparent token refresh on 401. */
  async request<T>(method: string, path: string, o: RequestOptions = {}): Promise<T> {
    try {
      return await this.raw<T>(method, path, o);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401 && o.auth !== false && this.creds &&
          e.code !== 'device_revoked' && e.code !== 'not_paired') {
        await this.refresh();
        return this.raw<T>(method, path, o);
      }
      throw e;
    }
  }

  // ---- server discovery ---------------------------------------------------------------------
  /** First URL that answers /health, trying all candidates in parallel. */
  async probe(urls: string[], timeoutMs = 4000): Promise<string | null> {
    const attempts = urls.map(async (u) => {
      const base = u.replace(/\/+$/, '');
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const r = await this.fetchImpl(`${base}/api/v1/health`, { signal: ctrl.signal });
        const j = (await r.json()) as { status?: string };
        if (r.ok && j.status === 'ok') return base;
        throw new Error('unhealthy');
      } finally {
        clearTimeout(t);
      }
    });
    try {
      return await Promise.any(attempts);
    } catch {
      return null;
    }
  }

  health() { return this.request<{ status: 'ok'; version: string }>('GET', '/api/v1/health', { auth: false }); }

  // ---- auth ---------------------------------------------------------------------------------
  async pair(code: string, deviceName: string, platform: 'ios' | 'android' | 'desktop' | 'other'): Promise<TokenPair> {
    const pair = await this.request<TokenPair>('POST', '/api/v1/auth/pair', {
      body: { code, device_name: deviceName, platform }, auth: false,
    });
    await this.setTokens(pair);
    return pair;
  }

  /**
   * Desktop app on the server PC only. The server refuses non-loopback callers, and callers that
   * don't present the owner-only secret from `data/secrets/local-bootstrap.token`.
   */
  async pairLocal(deviceName: string, bootstrapSecret: string): Promise<TokenPair> {
    const pair = await this.request<TokenPair>('POST', '/api/v1/auth/local', {
      body: { device_name: deviceName }, auth: false, headers: { 'X-Local-Bootstrap': bootstrapSecret },
    });
    await this.setTokens(pair);
    return pair;
  }

  me() { return this.request<Me>('GET', '/api/v1/auth/me'); }
  devices() { return this.request<{ items: Device[] }>('GET', '/api/v1/auth/devices'); }
  revoke(deviceId: string) { return this.request<{ revoked: string }>('POST', '/api/v1/auth/revoke', { body: { device_id: deviceId } }); }

  /** New single-use pairing code + QR URI (from a paired device, e.g. the desktop app). */
  pairingCode() { return this.request<PairingCode>('POST', '/api/v1/auth/pairing-code'); }

  async forget(): Promise<void> { await this.setTokens(null); }

  version() { return this.request<{ api: string; api_versions: string[]; python: string }>('GET', '/api/v1/system/version'); }

  // ---- system -------------------------------------------------------------------------------
  systemInfo() { return this.request<SystemInfo>('GET', '/api/v1/system/info'); }
  gpu() { return this.request<Gpu>('GET', '/api/v1/system/gpu'); }
  memory() { return this.request<Memory>('GET', '/api/v1/system/memory'); }
  storage() { return this.request<Record<string, StorageEntry>>('GET', '/api/v1/system/storage'); }
  settings() { return this.request<ServerSettings>('GET', '/api/v1/system/settings'); }
  patchSettings(p: { idle_unload_minutes?: number }) {
    return this.request<ServerSettings>('PATCH', '/api/v1/system/settings', { body: p });
  }
  pauseQueue() { return this.request<{ paused: boolean }>('POST', '/api/v1/system/queue/pause'); }
  resumeQueue() { return this.request<{ paused: boolean }>('POST', '/api/v1/system/queue/resume'); }
  unloadAll() { return this.request<{ requested: boolean }>('POST', '/api/v1/system/unload'); }
  logs(source: 'worker' | 'gateway' | 'comfyui', lines = 200) {
    return this.request<{ source: string; lines: string[] }>('GET', '/api/v1/system/logs', { query: { source, lines } });
  }

  // ---- models -------------------------------------------------------------------------------
  models() { return this.request<ModelList>('GET', '/api/v1/models'); }
  model(id: string) { return this.request<Model>('GET', `/api/v1/models/${encodeURIComponent(id)}`); }
  capabilities(id: string) { return this.request<Capabilities>('GET', `/api/v1/models/${encodeURIComponent(id)}/capabilities`); }
  benchmarks(id: string) { return this.request<{ items: BenchmarkRow[] }>('GET', `/api/v1/models/${encodeURIComponent(id)}/benchmarks`); }
  /** Without `confirm` the server answers 409 with the size and license to show the user. */
  downloadModel(id: string, confirm: boolean) {
    return this.request<{ download_id: string }>('POST', `/api/v1/models/${encodeURIComponent(id)}/download`, { body: { confirm } });
  }
  loadModel(id: string) { return this.request<JobRef>('POST', `/api/v1/models/${encodeURIComponent(id)}/load`); }
  unloadModel(id: string) { return this.request<{ requested: boolean; note?: string | null }>('POST', `/api/v1/models/${encodeURIComponent(id)}/unload`); }
  setDefaultModel(id: string) { return this.request<Model>('POST', `/api/v1/models/${encodeURIComponent(id)}/default`); }
  removeModel(id: string) { return this.request<{ removed_files: string[] }>('DELETE', `/api/v1/models/${encodeURIComponent(id)}`); }
  downloads() { return this.request<{ items: Download[] }>('GET', '/api/v1/downloads'); }
  pauseDownload(id: string) { return this.request<{ ok: boolean }>('POST', `/api/v1/downloads/${id}/pause`); }
  resumeDownload(id: string) { return this.request<{ ok: boolean }>('POST', `/api/v1/downloads/${id}/resume`); }
  cancelDownload(id: string) { return this.request<{ ok: boolean }>('POST', `/api/v1/downloads/${id}/cancel`); }

  // ---- jobs ---------------------------------------------------------------------------------
  /** Pass a stable idempotency key so a retried submission (flaky network) never runs twice. */
  createJob(body: JobBody, idempotencyKey: string) {
    return this.request<JobCreated>('POST', '/api/v1/jobs', { body, headers: { 'Idempotency-Key': idempotencyKey } });
  }
  jobs(q: { status?: string; limit?: number; before?: string } = {}) { return this.request<JobList>('GET', '/api/v1/jobs', { query: q }); }
  job(id: string) { return this.request<Job>('GET', `/api/v1/jobs/${id}`); }
  cancelJob(id: string) { return this.request<Job>('POST', `/api/v1/jobs/${id}/cancel`); }
  retryJob(id: string) { return this.request<JobRef>('POST', `/api/v1/jobs/${id}/retry`); }
  previewUrl(jobId: string, bust?: number) { return this.url(`/api/v1/jobs/${jobId}/preview`, bust ? { t: bust } : undefined); }

  // ---- media --------------------------------------------------------------------------------
  upload(file: UploadFile) {
    const fd = new FormData();
    fd.append('file', file as unknown as Blob);
    return this.request<Media>('POST', '/api/v1/media/upload', { body: fd, timeoutMs: 120_000 });
  }
  media(q: { kind?: 'image' | 'video'; role?: 'input' | 'output' | 'all'; favorite?: boolean; q?: string;
             collection_id?: string; sort?: 'newest' | 'oldest'; limit?: number; cursor?: string } = {}) {
    return this.request<MediaList>('GET', '/api/v1/media', { query: q });
  }
  mediaItem(id: string) { return this.request<Media>('GET', `/api/v1/media/${id}`); }
  patchMedia(id: string, p: MediaPatch) { return this.request<Media>('PATCH', `/api/v1/media/${id}`, { body: p }); }
  deleteMedia(id: string) { return this.request<{ deleted: string; recoverable: boolean }>('DELETE', `/api/v1/media/${id}`); }
  batchDelete(ids: string[]) { return this.request<{ deleted: string[] }>('POST', '/api/v1/media/batch-delete', { body: { ids } }); }
  /** Absolute URL for a media path from `Media.urls`. Needs `mediaHeaders()` to load. */
  mediaUrl(path: string) { return this.url(path); }

  collections() { return this.request<{ items: Collection[] }>('GET', '/api/v1/collections'); }
  createCollection(name: string) { return this.request<Collection>('POST', '/api/v1/collections', { body: { name } }); }
  addToCollection(id: string, mediaIds: string[]) {
    return this.request<{ ok: boolean }>('POST', `/api/v1/collections/${id}/items`, { body: { media_ids: mediaIds } });
  }
  removeFromCollection(id: string, mediaId: string) {
    return this.request<{ ok: boolean }>('DELETE', `/api/v1/collections/${id}/items/${mediaId}`);
  }
  deleteCollection(id: string) { return this.request<{ ok: boolean }>('DELETE', `/api/v1/collections/${id}`); }

  // ---- presets ------------------------------------------------------------------------------
  presets() { return this.request<{ items: Preset[] }>('GET', '/api/v1/presets'); }
  createPreset(body: PresetBody) { return this.request<Preset>('POST', '/api/v1/presets', { body }); }
  patchPreset(id: string, p: { name?: string; params?: Record<string, unknown> }) {
    return this.request<Preset>('PATCH', `/api/v1/presets/${id}`, { body: p });
  }
  deletePreset(id: string) { return this.request<{ deleted: string }>('DELETE', `/api/v1/presets/${id}`); }
}

/** Random idempotency key (no crypto dependency; uniqueness, not secrecy, is what matters). */
export function newIdempotencyKey(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`;
}
