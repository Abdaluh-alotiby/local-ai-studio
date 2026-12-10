import { create } from 'zustand';
import { applyJobEvent, emptyHistory, isTerminal, recordStep, type StepHistory } from '@las/core';
import type { Job, WsEvent } from '@las/types';

export interface JobWarning { code: string; message: string; at: number }

interface JobsState {
  jobs: Record<string, Job>;
  history: Record<string, StepHistory>;
  /** ms timestamp of the latest preview per job (used to bust the image cache). */
  previews: Record<string, number>;
  warnings: Record<string, JobWarning[]>;
  upsert: (jobs: Job[]) => void;
  apply: (ev: WsEvent) => void;
}

export const useJobs = create<JobsState>((set, get) => ({
  jobs: {},
  history: {},
  previews: {},
  warnings: {},

  upsert: (list) => {
    if (!list.length) return;
    const jobs = { ...get().jobs };
    for (const j of list) {
      const prev = jobs[j.id];
      if (prev && isTerminal(prev.status) && !isTerminal(j.status)) continue;
      jobs[j.id] = j;
    }
    set({ jobs });
  },

  apply: (ev) => {
    if (ev.channel !== 'jobs' || !ev.job_id) return;
    const id = ev.job_id;
    const s = get();
    const patch: Partial<JobsState> = {};
    const jobs = applyJobEvent(s.jobs, ev);
    if (jobs !== s.jobs) patch.jobs = jobs;
    const data = ev.data as Record<string, unknown>;
    if (ev.event === 'job.progress' && typeof data.step === 'number') {
      const h = s.history[id] ?? emptyHistory();
      const next = recordStep(h, data.step, (data.sampler_index as number | null) ?? null, Date.now());
      if (next !== h) patch.history = { ...s.history, [id]: next };
    } else if (ev.event === 'job.preview') {
      patch.previews = { ...s.previews, [id]: Date.now() };
    } else if (ev.event === 'job.warning' || ev.event === 'job.requeued') {
      const w: JobWarning = {
        code: ev.event === 'job.requeued' ? 'requeued' : String(data.code ?? 'warning'),
        message: String(data.message ?? data.reason ?? ''),
        at: Date.now(),
      };
      patch.warnings = { ...s.warnings, [id]: [...(s.warnings[id] ?? []), w].slice(-5) };
    }
    if (Object.keys(patch).length) set(patch);
  },
}));
