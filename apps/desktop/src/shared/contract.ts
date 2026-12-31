/**
 * The complete contract between the renderer and the main process. The renderer never holds a
 * token, never opens a socket and never sees a file path: it asks the main process, which
 * validates every message here before acting.
 */

export const CH = {
  api: 'las:api',
  upload: 'las:upload',
  backend: 'las:backend',
  conn: 'las:conn',
  settings: 'las:settings',
  media: 'las:media',
  app: 'las:app',
  drag: 'las:drag',
  // main → renderer
  event: 'las:event',
  telemetry: 'las:telemetry',
  state: 'las:state',
  navigate: 'las:navigate',
} as const;

export const PUSH_CHANNELS = [CH.event, CH.telemetry, CH.state, CH.navigate] as const;
export type PushChannel = (typeof PUSH_CHANNELS)[number];

// ---- validators ---------------------------------------------------------------------------------
type V = (x: unknown) => boolean;

const SEG = /^[A-Za-z0-9._-]{1,64}$/;
/** An id that is safe as one URL path segment (no "/", "..", "%", spaces). */
export const seg: V = (x) => typeof x === 'string' && SEG.test(x) && x !== '.' && x !== '..';
export const str = (max: number): V => (x) => typeof x === 'string' && x.length > 0 && x.length <= max;
export const bool: V = (x) => typeof x === 'boolean';
export const int = (min: number, max: number): V => (x) => Number.isInteger(x) && (x as number) >= min && (x as number) <= max;
export const oneOf = (...vals: readonly string[]): V => (x) => typeof x === 'string' && vals.includes(x);
export const arrayOf = (v: V, max: number): V => (x) => Array.isArray(x) && x.length <= max && x.every(v);
const opt = (v: V): V => (x) => x === undefined || v(x);

function isPlain(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype;
}
/** A query object: up to 20 keys, primitive values only. */
export const query: V = (x) => isPlain(x) && Object.keys(x).length <= 20 && Object.entries(x).every(([k, v]) =>
  /^[a-z_]{1,32}$/.test(k) && (v === undefined || v === null || ['string', 'number', 'boolean'].includes(typeof v)) &&
  (typeof v !== 'string' || v.length <= 500));
/** A JSON body: plain data, bounded size. The server validates the meaning. */
export const body: V = (x) => {
  if (!isPlain(x)) return false;
  try { return JSON.stringify(x).length <= 64_000; } catch { return false; }
};

/**
 * Every ApiClient method the renderer may call, with its argument validators. Methods that touch
 * credentials (pairLocal, setTokens, forget, accessToken, mediaHeaders, url…) are deliberately
 * absent: only the main process uses them.
 */
export const API_METHODS = {
  pixelProjects: [],
  pixelRuntime: [],
  createPixelProject: [str(100)],
  openPixelProject: [seg],
  savePixelProject: [seg, (x: unknown) => {
    if (!isPlain(x)) return false;
    try { return JSON.stringify(x).length <= 12_002_000; } catch { return false; }
  }],
  pixelJobs: [seg],
  generatePixel: [seg, body],
  retryPixelJob: [seg, seg],
  pixelCandidate: [seg, seg, seg],
  exportPixel: [seg, opt(seg)],
  health: [],
  deleteAccount: [],
  me: [],
  devices: [],
  revoke: [seg],
  pairingCode: [],
  version: [],
  systemInfo: [],
  gpu: [],
  memory: [],
  storage: [],
  settings: [],
  patchSettings: [body],
  pauseQueue: [],
  resumeQueue: [],
  unloadAll: [],
  logs: [oneOf('worker', 'gateway', 'comfyui'), opt(int(1, 2000))],
  models: [],
  model: [seg],
  capabilities: [seg],
  benchmarks: [seg],
  downloadModel: [seg, bool],
  loadModel: [seg],
  unloadModel: [seg],
  setDefaultModel: [seg],
  removeModel: [seg],
  downloads: [],
  pauseDownload: [seg],
  resumeDownload: [seg],
  cancelDownload: [seg],
  createJob: [body, str(100)],
  jobs: [opt(query)],
  job: [seg],
  cancelJob: [seg],
  retryJob: [seg],
  deleteJob: [seg],
  restoreJob: [seg],
  expandPrompt: [body],
  loadDreamer: [],
  chatDreamer: [body, opt(str(100))],
  dreamerJob: [seg],
  dreamerConversations: [],
  createDreamerConversation: [],
  dreamerConversation: [seg],
  recordDreamerGeneration: [seg, seg],
  media: [opt(query)],
  mediaItem: [seg],
  patchMedia: [seg, body],
  deleteMedia: [seg],
  batchDelete: [arrayOf(seg, 500)],
  restoreMedia: [arrayOf(seg, 500)],
  purgeMedia: [arrayOf(seg, 500)],
  collections: [],
  createCollection: [str(100)],
  addToCollection: [seg, arrayOf(seg, 500)],
  removeFromCollection: [seg, seg],
  deleteCollection: [seg],
  presets: [],
  createPreset: [body],
  patchPreset: [seg, body],
  deletePreset: [seg],
  createFilm: [body],
  films: [],
  film: [seg],
  editFilm: [seg, body],
  rewriteStoryboard: [seg],
  makeFilmFrames: [seg],
  makeFilmVideos: [seg],
  redoScene: [seg, seg, oneOf('frame', 'video')],
  retryFilm: [seg],
  cancelFilm: [seg],
  deleteFilm: [seg],
  createPersona: [body],
  personas: [],
  persona: [seg],
  editPersona: [seg, body],
  choosePersonaFace: [seg, seg],
  morePersonaFaces: [seg],
  rebuildPersona: [seg],
  personaPictures: [seg, body],
  personaClip: [seg, body],
  redoPersonaShot: [seg, seg],
  removePersonaShot: [seg, seg],
  deletePersona: [seg],
} as const satisfies Record<string, readonly V[]>;

export type ApiMethod = keyof typeof API_METHODS;

export function validApiCall(msg: unknown): msg is { method: ApiMethod; args: unknown[] } {
  if (!isPlain(msg) || typeof msg.method !== 'string' || !Array.isArray(msg.args)) return false;
  if (!Object.prototype.hasOwnProperty.call(API_METHODS, msg.method)) return false;
  const specs = API_METHODS[msg.method as ApiMethod] as readonly V[];
  if (msg.args.length > specs.length) return false;
  return specs.every((v, i) => v((msg.args as unknown[])[i]));
}

// ---- uploads ------------------------------------------------------------------------------------
export const UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const MAX_UPLOAD_BYTES = 40 * 1024 * 1024;
export const VIDEO_UPLOAD_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'] as const;
export const MAX_VIDEO_UPLOAD_BYTES = 200 * 1024 * 1024;

export interface UploadMsg { name: string; type: (typeof UPLOAD_TYPES)[number] | (typeof VIDEO_UPLOAD_TYPES)[number]; data: Uint8Array }
export function validUpload(msg: unknown): msg is UploadMsg {
  return isPlain(msg) && str(200)(msg.name) && typeof msg.type === 'string' && msg.data instanceof Uint8Array &&
    msg.data.byteLength > 0 && ((UPLOAD_TYPES as readonly string[]).includes(msg.type)
      ? msg.data.byteLength <= MAX_UPLOAD_BYTES
      : (VIDEO_UPLOAD_TYPES as readonly string[]).includes(msg.type) && msg.data.byteLength <= MAX_VIDEO_UPLOAD_BYTES);
}

// ---- backend control ----------------------------------------------------------------------------
export const BACKEND_ACTIONS = ['status', 'start', 'stop', 'restart', 'openLogs', 'chooseRoot'] as const;
export type BackendAction = (typeof BACKEND_ACTIONS)[number];
export const validBackend = (msg: unknown): msg is { action: BackendAction } =>
  isPlain(msg) && oneOf(...BACKEND_ACTIONS)(msg.action) && Object.keys(msg).length === 1;

export type BackendStatus = 'not_found' | 'stopped' | 'starting' | 'running' | 'stopping' | 'crashed' | 'remote';
export interface BackendState { status: BackendStatus; root: string | null; detail?: string | null }

// ---- connection ---------------------------------------------------------------------------------
const URL_RE = /^https?:\/\/[A-Za-z0-9.-]{1,253}(:\d{1,5})?\/?$/;
export const serverUrl: V = (x) => typeof x === 'string' && URL_RE.test(x);
export const pairCode: V = (x) => typeof x === 'string' && /^[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}$/.test(x.trim());

export type ConnMsg =
  | { action: 'status' }
  | { action: 'useLocal' }
  | { action: 'forget' }
  | { action: 'pair'; url: string; code: string }
  | { action: 'accountRegister' | 'accountResend' | 'accountLogin'; url: string; email: string; password: string }
  | { action: 'accountVerify'; url: string; email: string; code: string };
export function validConn(msg: unknown): msg is ConnMsg {
  if (!isPlain(msg)) return false;
  switch (msg.action) {
    case 'status': case 'useLocal': case 'forget': return Object.keys(msg).length === 1;
    case 'pair': return Object.keys(msg).length === 3 && serverUrl(msg.url) && pairCode(msg.code);
    case 'accountRegister': case 'accountResend': case 'accountLogin':
      return Object.keys(msg).length === 4 && serverUrl(msg.url) && str(255)(msg.email) &&
        typeof msg.password === 'string' && msg.password.length >= 8 && msg.password.length <= 256;
    case 'accountVerify': return Object.keys(msg).length === 4 && serverUrl(msg.url) &&
      str(255)(msg.email) && /^\d{6}$/.test(String(msg.code));
    default: return false;
  }
}

export type ConnStatus = 'disconnected' | 'connecting' | 'connected' | 'unpaired' | 'error';
export interface ConnState {
  mode: 'local' | 'remote';
  status: ConnStatus;
  baseUrl: string | null;
  deviceId: string | null;
  accountMode?: boolean;
  sockets: Record<'jobs' | 'downloads' | 'system', string>;
  error?: { code: string; message: string } | null;
}

// ---- settings -----------------------------------------------------------------------------------
export interface DesktopSettings {
  /** Repository folder with scripts/ and backend/ (chosen through a folder dialog only). */
  backendRoot: string | null;
  port: number;
  mode: 'local' | 'remote';
  remoteUrl: string | null;
  hardwareAcceleration: boolean;
  notifications: boolean;
  theme: 'system' | 'dark' | 'light';
  language: 'en' | 'ar';
  dreamerEnabled: boolean;
  startBackendOnLaunch: boolean;
  closeToTray: boolean;
}

export const DEFAULT_SETTINGS: DesktopSettings = {
  backendRoot: null, port: 8420, mode: 'local', remoteUrl: null, hardwareAcceleration: true,
  notifications: true, theme: 'system', language: 'en', dreamerEnabled: false, startBackendOnLaunch: true, closeToTray: true,
};

/** What the renderer may change. backendRoot, mode and remoteUrl change only through their own flows. */
export const SETTINGS_PATCH: Record<string, V> = {
  port: int(1024, 65535),
  hardwareAcceleration: bool,
  notifications: bool,
  theme: oneOf('system', 'dark', 'light'),
  language: oneOf('en', 'ar'),
  dreamerEnabled: bool,
  startBackendOnLaunch: bool,
  closeToTray: bool,
};
export type SettingsMsg = { action: 'get' } | { action: 'set'; patch: Partial<DesktopSettings> };
export function validSettings(msg: unknown): msg is SettingsMsg {
  if (!isPlain(msg)) return false;
  if (msg.action === 'get') return Object.keys(msg).length === 1;
  if (msg.action !== 'set' || !isPlain(msg.patch) || Object.keys(msg).length !== 2) return false;
  const entries = Object.entries(msg.patch);
  return entries.length > 0 && entries.every(([k, v]) => Object.prototype.hasOwnProperty.call(SETTINGS_PATCH, k) && SETTINGS_PATCH[k]!(v));
}

// ---- media & app --------------------------------------------------------------------------------
export type MediaMsg = { action: 'saveAs'; id: string } | { action: 'prepareDrag'; id: string } | { action: 'openFolder' };
export function validMedia(msg: unknown): msg is MediaMsg {
  if (!isPlain(msg)) return false;
  if (msg.action === 'openFolder') return Object.keys(msg).length === 1;
  return (msg.action === 'saveAs' || msg.action === 'prepareDrag') && Object.keys(msg).length === 2 && seg(msg.id);
}
export const validDrag = (msg: unknown): msg is { id: string } => isPlain(msg) && Object.keys(msg).length === 1 && seg(msg.id);

/** Links the app may open in the system browser. */
export const EXTERNAL_HOSTS = ['huggingface.co', 'github.com', 'tailscale.com', 'www.apache.org', 'opensource.org'];
export function allowedExternal(url: unknown): boolean {
  if (typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && EXTERNAL_HOSTS.includes(u.hostname);
  } catch { return false; }
}
export type AppMsg = { action: 'info' } | { action: 'relaunch' } | { action: 'openExternal'; url: string } | { action: 'ready' };
export function validApp(msg: unknown): msg is AppMsg {
  if (!isPlain(msg)) return false;
  if (msg.action === 'info' || msg.action === 'relaunch' || msg.action === 'ready') return Object.keys(msg).length === 1;
  return msg.action === 'openExternal' && Object.keys(msg).length === 2 && allowedExternal(msg.url);
}
export interface AppInfo { version: string; electron: string; chrome: string; node: string; packaged: boolean; safeStorage: boolean }

// ---- results ------------------------------------------------------------------------------------
export interface IpcError { status: number; code: string; message: string; details?: unknown }
export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcError };
export const invalid = (what: string): IpcResult<never> =>
  ({ ok: false, error: { status: 400, code: 'invalid_ipc', message: `Rejected ${what}: malformed or not allowed` } });

/** URLs the renderer uses for media; the main process adds the token and proxies them. */
export const mediaUrl = (id: string, kind: 'thumbnail' | 'stream' | 'download') => `las-media://media/${id}/${kind}`;
export const previewUrl = (jobId: string, bust: number) => `las-media://job/${jobId}/preview?t=${bust}`;
