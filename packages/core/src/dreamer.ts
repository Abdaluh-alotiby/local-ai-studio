import type { DreamerChatBody, DreamerTurn, Job, JobBody, JobCreated, JobRef, Media, ModelList } from '@las/types';

import { waitForJob } from './jobs';

export const DREAMER_MESSAGE_LIMIT = 1600;
export type DreamerIntent = 'chat' | 'image' | 'video';
export type DreamerError = 'promptRequired' | 'noModel' | 'emptyReply';

export class DreamerInputError extends Error {
  constructor(readonly key: DreamerError) { super(key); }
}

export interface DreamerMessage {
  text: string;
  role: 'user' | 'assistant';
  image?: Media;
  job?: Job;
  tool?: true;
}

interface DreamerApi {
  loadDreamer(): Promise<JobRef>;
  chatDreamer(body: DreamerChatBody): Promise<JobRef>;
  dreamerJob(id: string): Promise<Job>;
  models(): Promise<ModelList>;
  createJob(body: JobBody, key: string): Promise<JobCreated>;
}

interface DreamerState {
  loaded: string | null;
  pending: 'load' | DreamerIntent | null;
  messages: DreamerMessage[];
  error: unknown;
}

const INITIAL: DreamerState = { loaded: null, pending: null, messages: [], error: null };

/** Share the chat and explicit tool dispatch between the desktop and mobile screens. */
export class DreamerSession {
  private state = INITIAL;
  private readonly listeners = new Set<() => void>();
  private generationAttempt: { request: string; key: string } | null = null;

  constructor(private readonly api: DreamerApi, private readonly newKey: () => string) {}

  snapshot = (): DreamerState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  reset = (): void => {
    this.generationAttempt = null;
    this.update(INITIAL);
  };

  private update(patch: Partial<DreamerState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private wait(id: string, state: DreamerState): Promise<Job> {
    return waitForJob((jobId) => {
      if (this.state !== state) return Promise.reject(new Error('Dreamer session closed'));
      return this.api.dreamerJob(jobId);
    }, id);
  }

  async load(): Promise<void> {
    if (this.state.loaded || this.state.pending) return;
    this.update({ pending: 'load', error: null });
    const attempt = this.state;
    try {
      const { job } = await this.api.loadDreamer();
      const done = await this.wait(job.id, attempt);
      if (attempt === this.state) this.update({ loaded: done.id, pending: null });
    } catch (error) {
      if (attempt === this.state) this.update({ pending: null, error });
    }
  }

  async send(draft: string, image: Media | undefined, action: DreamerIntent = 'chat'): Promise<boolean> {
    const { loaded, pending, messages } = this.state;
    if (!loaded || pending) return false;
    const explicit = /^\/(image|video)(?:\s+|$)/i.exec(draft.trim());
    const command = explicit?.[1]?.toLowerCase();
    const intent = action === 'chat' && (command === 'image' || command === 'video') ? command : action;
    const text = (explicit ? draft.trim().slice(explicit[0].length) : draft).trim();
    if (!text && (intent !== 'chat' || !image)) {
      this.update({ error: new DreamerInputError('promptRequired') });
      return false;
    }
    this.update({ pending: intent, error: null });
    const attempt = this.state;
    const user: DreamerMessage = { role: 'user', text, image, tool: intent === 'chat' ? undefined : true };
    try {
      let answer: DreamerMessage;
      if (intent === 'chat') {
        const turns: DreamerTurn[] = messages.filter((m) => !m.tool).slice(-8)
          .map((m) => ({ role: m.role, text: m.text.slice(0, DREAMER_MESSAGE_LIMIT), image_id: m.image?.id }));
        turns.push({ role: 'user', text, image_id: image?.id });
        const { job } = await this.api.chatDreamer({ load_id: loaded, turns });
        const done = await this.wait(job.id, attempt);
        if (!done.output_text?.trim()) throw new DreamerInputError('emptyReply');
        answer = { role: 'assistant', text: done.output_text };
      } else {
        const task: JobBody['task'] = intent === 'image' ? (image ? 'image_to_image' : 'text_to_image')
          : (image ? 'image_to_video' : 'text_to_video');
        const { items } = await this.api.models();
        if (attempt !== this.state) return false;
        const installed = items.filter((m) => m.installed && m.tasks.includes(task));
        const model = installed.find((m) => m.is_default) ?? installed[0];
        if (!model) throw new DreamerInputError('noModel');
        const body = { task, model_id: model.id, params: { prompt: text }, input_media_ids: image ? [image.id] : [] };
        const request = JSON.stringify(body);
        if (this.generationAttempt?.request !== request) {
          this.generationAttempt = { request, key: this.newKey() };
        }
        const { job } = await this.api.createJob(body, this.generationAttempt.key);
        if (attempt !== this.state) return false;
        this.generationAttempt = null;
        answer = { role: 'assistant', text: '', job, tool: true };
      }
      if (attempt !== this.state) return false;
      this.update({ pending: null, messages: [...messages, user, answer] });
      return true;
    } catch (error) {
      if (attempt === this.state) this.update({ pending: null, error });
      return false;
    }
  }
}
