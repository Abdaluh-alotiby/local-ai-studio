import { EventEmitter } from 'node:events';
import { join } from 'node:path';

import type { BackendState, BackendStatus } from '../shared/contract';

/**
 * Starts, stops and watches the studio on this PC by running the repository's own PowerShell
 * scripts with fixed arguments. Nothing from the renderer reaches a command line: the root folder
 * is chosen in a native dialog and must look like a Local AI Studio checkout.
 */

export type Action = 'start' | 'stop' | 'restart';

export const SCRIPTS: Record<Action, readonly string[]> = {
  start: ['start.ps1', '-Background'],
  stop: ['stop.ps1'],
  restart: ['restart.ps1'],
};

export interface ChildLike {
  on(ev: 'exit', cb: (code: number | null) => void): unknown;
  on(ev: 'error', cb: (err: Error) => void): unknown;
  stderr?: { on(ev: 'data', cb: (chunk: Buffer | string) => void): unknown } | null;
}

export interface BackendDeps {
  spawn: (file: string, args: readonly string[], opts: { cwd: string; windowsHide: boolean; env: NodeJS.ProcessEnv }) => ChildLike;
  health: (url: string) => Promise<boolean>;
  exists: (path: string) => boolean;
  readText: (path: string) => string | null;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (h: unknown) => void;
  now: () => number;
}

export function isBackendRoot(dir: string | null, exists: (p: string) => boolean): boolean {
  return !!dir && exists(join(dir, 'scripts', 'start.ps1')) && exists(join(dir, 'backend', 'pyproject.toml')) &&
    exists(join(dir, 'models', 'registry.yaml'));
}

/** The exact command for an action. Exported for tests. */
export function scriptCommand(root: string, action: Action): { file: string; args: string[] } {
  const [script, ...extra] = SCRIPTS[action];
  return {
    file: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', script!), ...extra],
  };
}

/** `LAS_DATA_DIR` from the environment or `<root>/.env`, else `<root>/data` (same rule as the backend). */
export function resolveDataDir(root: string, env: NodeJS.ProcessEnv, readText: (p: string) => string | null): string {
  if (env.LAS_DATA_DIR) return env.LAS_DATA_DIR;
  const dotenv = readText(join(root, '.env'));
  const m = dotenv?.split(/\r?\n/).map((l) => /^\s*LAS_DATA_DIR\s*=\s*(.+?)\s*$/.exec(l)).find(Boolean);
  if (m) return m[1]!.replace(/^["']|["']$/g, '');
  return join(root, 'data');
}

const START_TIMEOUT_MS = 120_000;
const SCRIPT_TIMEOUT_MS = 180_000;

export class BackendController extends EventEmitter {
  private st: BackendState = { status: 'stopped', root: null };
  private timer: unknown = null;
  private busySince: number | null = null;
  private polling = false;

  constructor(
    private readonly deps: BackendDeps,
    private readonly getRoot: () => string | null,
    private readonly getPort: () => number,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {
    super();
    this.st = { status: isBackendRoot(getRoot(), deps.exists) ? 'stopped' : 'not_found', root: getRoot() };
  }

  get state(): BackendState { return { ...this.st }; }
  get root(): string | null { return isBackendRoot(this.getRoot(), this.deps.exists) ? this.getRoot() : null; }
  get localUrl(): string { return `http://127.0.0.1:${this.getPort()}`; }

  dataDir(): string | null {
    const r = this.root;
    return r ? resolveDataDir(r, this.env, this.deps.readText) : null;
  }

  watch(intervalMs = 3000): void {
    if (this.timer) return;
    void this.poll();
    this.timer = this.deps.setInterval(() => void this.poll(), intervalMs);
  }

  unwatch(): void {
    if (this.timer) this.deps.clearInterval(this.timer);
    this.timer = null;
  }

  private set(status: BackendStatus, detail: string | null = null): void {
    const root = this.getRoot();
    if (this.st.status === status && this.st.detail === detail && this.st.root === root) return;
    const prev = this.st.status;
    this.st = { status, root, detail };
    this.emit('state', this.state);
    if (status === 'crashed' && prev === 'running') this.emit('crash', this.state);
  }

  /** One health check and the state transition it implies. */
  async poll(): Promise<BackendState> {
    if (this.polling) return this.state;
    this.polling = true;
    try {
      if (!this.root) { this.set('not_found'); return this.state; }
      const up = await this.deps.health(this.localUrl).catch(() => false);
      const s = this.st.status;
      if (up) {
        if (s !== 'stopping') this.set('running');
      } else if (s === 'running') {
        this.set('crashed', 'The server stopped responding. The supervisor normally restarts it within seconds.');
      } else if (s === 'starting') {
        if (this.busySince !== null && this.deps.now() - this.busySince > START_TIMEOUT_MS) {
          this.busySince = null;
          this.set('crashed', 'The server did not start. See data\\logs\\supervisor.log.err.');
        }
      } else if (s === 'not_found') {
        this.set('stopped');
      } else if (s === 'stopping') {
        this.set('stopped');
      }
      return this.state;
    } finally {
      this.polling = false;
    }
  }

  async start(): Promise<BackendState> { return this.run('start'); }
  async stop(): Promise<BackendState> { return this.run('stop'); }
  async restart(): Promise<BackendState> { return this.run('restart'); }

  private async run(action: Action): Promise<BackendState> {
    const root = this.root;
    if (!root) { this.set('not_found'); return this.state; }
    if (this.st.status === 'starting' || this.st.status === 'stopping') return this.state;
    this.busySince = this.deps.now();
    this.set(action === 'stop' ? 'stopping' : 'starting');
    const { file, args } = scriptCommand(root, action);
    const result = await new Promise<{ code: number | null; err: string }>((resolve) => {
      let err = '';
      let done = false;
      const finish = (code: number | null) => { if (!done) { done = true; resolve({ code, err }); } };
      try {
        const child = this.deps.spawn(file, args, {
          cwd: root, windowsHide: true, env: { ...this.env, LAS_API_PORT: String(this.getPort()) },
        });
        child.stderr?.on('data', (c) => { err = (err + c.toString()).slice(-2000); });
        child.on('exit', finish);
        child.on('error', (e) => { err = e.message; finish(-1); });
      } catch (e) {
        err = e instanceof Error ? e.message : String(e);
        finish(-1);
      }
      setTimeout(() => { err ||= 'timed out'; finish(-2); }, SCRIPT_TIMEOUT_MS);
    });
    if (result.code !== 0) {
      this.busySince = null;
      this.set(action === 'stop' ? 'running' : 'crashed', result.err.trim().split(/\r?\n/).slice(-3).join(' ') || `exit ${result.code}`);
      await this.poll();
      return this.state;
    }
    if (action === 'stop') this.set('stopped');
    await this.poll();
    return this.state;
  }
}
