import type { WsChannel, WsEvent, WsServerMessage, WsTelemetry } from '@las/types';
import { SeqTracker } from '@las/core';

export type SocketState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface SocketOptions {
  channel: WsChannel;
  /** ws:// URL for the channel; re-read on every connect so a server change is picked up. */
  url: () => string;
  /** Fresh access token (refreshed by the API client when close to expiry). */
  token: () => Promise<string | null>;
  onEvent: (ev: WsEvent) => void;
  onTelemetry?: (t: WsTelemetry) => void;
  onState?: (s: SocketState, detail?: string) => void;
  /** Server rejected the token (close 4401). Return true to retry after refreshing. */
  onAuthError?: () => Promise<boolean>;
  /** Resume after this seq (events after it are replayed by the server). */
  since?: number;
  WebSocketImpl?: typeof WebSocket;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  /** No message (event, telemetry or ping) for this long → reconnect. The server pings every 15 s. */
  idleTimeoutMs?: number;
}

/**
 * Authenticated, self-healing event stream. Sends the token in the first message (never in the
 * URL), resumes from the last seq after any disconnect, drops duplicates, answers pings and
 * reconnects with exponential backoff and jitter.
 */
export class EventSocket {
  private ws: WebSocket | null = null;
  private state: SocketState = 'idle';
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  readonly seq: SeqTracker;

  constructor(private readonly o: SocketOptions) {
    this.seq = new SeqTracker(o.since ?? 0);
  }

  get status(): SocketState { return this.state; }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.connect();
  }

  stop(): void {
    this.running = false;
    this.clearTimers();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
      try { ws.close(1000); } catch { /* already closed */ }
    }
    this.setState('closed');
  }

  /** Reconnect now (e.g. app returned to the foreground or the network changed). */
  kick(): void {
    if (!this.running) return this.start();
    if (this.state === 'open') return;
    this.attempt = 0;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.connect();
  }

  private setState(s: SocketState, detail?: string) {
    this.state = s;
    this.o.onState?.(s, detail);
  }

  private clearTimers() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.retryTimer = this.idleTimer = null;
  }

  private armIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.ws?.close(4000, 'idle timeout');
    }, this.o.idleTimeoutMs ?? 40_000);
  }

  private async connect() {
    if (!this.running) return;
    const old = this.ws;
    if (old) {
      old.onopen = old.onmessage = old.onerror = old.onclose = null;
      try { old.close(); } catch { /* ignore */ }
    }
    this.setState(this.attempt === 0 ? 'connecting' : 'reconnecting');
    let url: string;
    let token: string | null;
    try {
      url = this.o.url();
      token = await this.o.token();
    } catch (e) {
      return this.scheduleRetry(e instanceof Error ? e.message : 'not ready');
    }
    if (!token) return this.scheduleRetry('not paired');
    const Impl = this.o.WebSocketImpl ?? WebSocket;
    let ws: WebSocket;
    try {
      ws = new Impl(url);
    } catch (e) {
      return this.scheduleRetry(e instanceof Error ? e.message : 'cannot connect');
    }
    this.ws = ws;
    this.armIdle();
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'auth', token, since: this.seq.value }));
    };
    ws.onmessage = (m: MessageEvent) => {
      this.armIdle();
      let msg: WsServerMessage;
      try { msg = JSON.parse(String(m.data)) as WsServerMessage; } catch { return; }
      switch (msg.type) {
        case 'ready':
          this.attempt = 0;
          this.setState('open');
          break;
        case 'event':
          if (this.seq.accept(msg.seq)) this.o.onEvent(msg);
          break;
        case 'telemetry':
          this.o.onTelemetry?.(msg);
          break;
        case 'ping':
          try { ws.send(JSON.stringify({ type: 'pong' })); } catch { /* closing */ }
          break;
        case 'error':
          break; // followed by a close frame with the reason code
      }
    };
    ws.onerror = () => { /* onclose follows */ };
    ws.onclose = async (ev: CloseEvent) => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.idleTimer) clearTimeout(this.idleTimer);
      if (!this.running) return;
      if (ev.code === 4401) {
        const retry = this.o.onAuthError ? await this.o.onAuthError() : false;
        if (!retry) {
          this.running = false;
          this.setState('closed', 'auth');
          return;
        }
      }
      this.scheduleRetry(ev.reason || `closed (${ev.code})`);
    };
  }

  private scheduleRetry(detail: string) {
    if (!this.running) return;
    const base = this.o.initialBackoffMs ?? 500;
    const max = this.o.maxBackoffMs ?? 15_000;
    const delay = Math.min(max, base * 2 ** this.attempt) * (0.5 + Math.random() * 0.5);
    this.attempt = Math.min(this.attempt + 1, 16);
    this.setState('reconnecting', detail);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }
}
