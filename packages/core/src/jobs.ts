import type { Job, JobStatus, WsEvent } from '@las/types';
import { TERMINAL_STATUSES } from '@las/types';

export const isTerminal = (s: JobStatus): boolean => (TERMINAL_STATUSES as readonly string[]).includes(s);

/** Wait for a short job (the prompt writer's text) to end. Resolves with the finished job; rejects with the
 *  job's own error message when it fails or is cancelled, or after `timeoutMs`. */
export async function waitForJob(get: (id: string) => Promise<Job>, id: string,
  { intervalMs = 1000, timeoutMs = 10 * 60_000 }: { intervalMs?: number; timeoutMs?: number } = {}): Promise<Job> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const job = await get(id);
    if (job.status === 'completed') return job;
    if (isTerminal(job.status)) throw new Error(job.error?.message ?? job.status);
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}
export const isQueued = (s: JobStatus): boolean => s === 'queued';
export const isRunning = (s: JobStatus): boolean => !isTerminal(s) && !isQueued(s);
/** A waiting job that will not start until the queue is resumed: show that, not a busy bar. */
export const isHeldByPause = (j: Pick<Job, 'status'>, queuePaused: boolean | null | undefined): boolean =>
  !!queuePaused && isQueued(j.status);
export const canCancel =(j: Pick<Job, 'status'>): boolean => !isTerminal(j.status);
export const canRetry = (j: Pick<Job, 'status'>): boolean =>
  j.status === 'failed' || j.status === 'cancelled' || j.status === 'interrupted';

/**
 * What the UI may show as progress. Never fabricated: a number only when the server reported real
 * sampler steps; otherwise an indeterminate bar labelled with the actual stage.
 */
export type ProgressView =
  | { kind: 'determinate'; fraction: number; step: number | null; totalSteps: number | null;
      samplerIndex: number | null; samplerCount: number | null; stage: JobStatus }
  | { kind: 'indeterminate'; stage: JobStatus }
  | { kind: 'done'; stage: JobStatus };

export function progressView(job: Pick<Job, 'status' | 'stage' | 'progress' | 'step' | 'total_steps' |
  'sampler_index' | 'sampler_count'>): ProgressView {
  const stage = (job.stage ?? job.status) as JobStatus;
  if (isTerminal(job.status)) return { kind: 'done', stage: job.status };
  if (typeof job.progress === 'number' && job.stage === 'generating') {
    return {
      kind: 'determinate', fraction: Math.min(1, Math.max(0, job.progress)), step: job.step,
      totalSteps: job.total_steps, samplerIndex: job.sampler_index, samplerCount: job.sampler_count, stage,
    };
  }
  return { kind: 'indeterminate', stage };
}

/** Per-job step timing, recorded on the client from real progress events. */
export interface StepHistory {
  samplerIndex: number | null;
  /** [step, monotonic ms] for the current sampler. */
  points: Array<[number, number]>;
}

export const emptyHistory = (): StepHistory => ({ samplerIndex: null, points: [] });

export function recordStep(h: StepHistory, step: number, samplerIndex: number | null, atMs: number): StepHistory {
  if (samplerIndex !== h.samplerIndex) return { samplerIndex, points: [[step, atMs]] };
  const last = h.points[h.points.length - 1];
  if (last && last[0] === step) return h;
  return { samplerIndex, points: [...h.points.slice(-31), [step, atMs]] };
}

/**
 * Remaining *sampling* time in seconds, or null when it is not measurable yet (fewer than two
 * observed steps). Decoding and saving time are not included, and the UI says so.
 */
export function estimateSamplingRemaining(
  h: StepHistory, totalSteps: number | null, samplerIndex: number | null, samplerCount: number | null,
): number | null {
  if (!totalSteps || h.points.length < 2) return null;
  const first = h.points[0]!;
  const last = h.points[h.points.length - 1]!;
  const steps = last[0] - first[0];
  if (steps <= 0) return null;
  const perStep = (last[1] - first[1]) / 1000 / steps;
  const leftInSampler = Math.max(0, totalSteps - last[0]);
  const samplersLeft = samplerCount && samplerIndex !== null ? Math.max(0, samplerCount - samplerIndex - 1) : 0;
  return perStep * (leftInSampler + samplersLeft * totalSteps);
}

/** Merge a WebSocket event into a job map. Returns the same object when nothing changed. */
export function applyJobEvent(jobs: Record<string, Job>, ev: WsEvent): Record<string, Job> {
  if (ev.channel !== 'jobs' || !ev.job_id) return jobs;
  if (ev.event === 'job.deleted') { // removed from the history; what it made went to the trash
    if (!(ev.job_id in jobs)) return jobs;
    const { [ev.job_id]: _gone, ...rest } = jobs;
    return rest;
  }
  const data = ev.data as Record<string, unknown>;
  const snapshot = data.job as Job | undefined;
  if (snapshot) {
    return { ...jobs, [snapshot.id]: snapshot };
  }
  const current = jobs[ev.job_id];
  if (!current) return jobs;
  if (ev.event === 'job.progress') {
    const next: Job = { ...current };
    for (const k of ['stage', 'progress', 'step', 'total_steps', 'sampler_index', 'sampler_count'] as const) {
      if (k in data) (next as Record<string, unknown>)[k] = data[k];
    }
    if (typeof data.stage === 'string') next.status = data.stage as JobStatus;
    return { ...jobs, [current.id]: next };
  }
  return jobs;
}

/** Tracks the highest event seq seen so replays after a reconnect are applied once. */
export class SeqTracker {
  private last = 0;
  constructor(start = 0) { this.last = start; }
  get value(): number { return this.last; }
  /** True if the event is new; false for duplicates (replayed or delivered twice). */
  accept(seq: number): boolean {
    if (seq <= this.last) return false;
    this.last = seq;
    return true;
  }
}
