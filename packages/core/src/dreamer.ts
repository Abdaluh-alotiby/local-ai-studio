import type { DreamerChatBody, DreamerSavedMessage, DreamerTurn, Job, JobBody, JobCreated, JobRef, Media, ModelList } from '@las/types';

import { waitForJob } from './jobs';

export const DREAMER_MESSAGE_LIMIT = 1600;
export type DreamerIntent = 'chat' | 'image' | 'video';
export type DreamerError = 'promptRequired' | 'noModel' | 'emptyReply';

export class DreamerInputError extends Error {
  constructor(readonly key: DreamerError) { super(key); }
}

export interface DreamerMessage {
  id?: string;
  text: string;
  role: 'user' | 'assistant';
  image?: Media;
  imageId?: string;
  job?: Job;
  jobId?: string;
  tool?: true;
}

interface DreamerApi {
  loadDreamer(): Promise<JobRef>;
  chatDreamer(body: DreamerChatBody, idempotencyKey?: string): Promise<JobRef>;
  dreamerJob(id: string): Promise<Job>;
  models(): Promise<ModelList>;
  createJob(body: JobBody, key: string): Promise<JobCreated>;
  recordDreamerGeneration(conversationId: string, jobId: string): Promise<void>;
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
  private chatAttempt: { request: string; key: string } | null = null;

  constructor(private readonly api: DreamerApi, private readonly newKey: () => string,
    private readonly conversationId?: string) {}

  snapshot = (): DreamerState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  reset = (): void => {
    this.generationAttempt = null;
    this.chatAttempt = null;
    this.update(INITIAL);
  };

  restore(messages: DreamerSavedMessage[], pendingJobId?: string | null): void {
    if (this.state.pending) return;
    this.update({ messages: messages.map((message) => ({
      id: message.id, role: message.role, text: message.text,
      imageId: message.image_id ?? undefined, jobId: message.job_id ?? undefined,
    })), error: null });
    if (pendingJobId) void this.resumeReply(pendingJobId);
  }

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

  private async resumeReply(id: string): Promise<void> {
    this.update({ pending: 'chat' });
    const attempt = this.state;
    try {
      const answer = await this.reply(id, attempt);
      if (attempt === this.state) this.update({ pending: null, messages: [...attempt.messages, answer] });
    } catch (error) {
      if (attempt === this.state) this.update({ pending: null, error });
    }
  }

  private async reply(id: string, attempt: DreamerState): Promise<DreamerMessage> {
    const done = await this.wait(id, attempt);
    if (!done.output_text?.trim()) throw new DreamerInputError('emptyReply');
    return { id: `${id}:assistant`, role: 'assistant', text: done.output_text };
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
    const user: DreamerMessage = { role: 'user', text, image, imageId: image?.id, tool: intent === 'chat' ? undefined : true };
    this.update({ pending: intent, error: null, messages: [...messages, user] });
    const attempt = this.state;
    try {
      let answer: DreamerMessage;
      if (intent === 'chat') {
        const current: DreamerTurn = { role: 'user', text, image_id: image?.id };
        const turns = this.conversationId ? [current] : [
          ...messages.filter((m) => !m.tool).slice(-8)
            .map((m) => ({ role: m.role, text: m.text.slice(0, DREAMER_MESSAGE_LIMIT), image_id: m.imageId })),
          current,
        ];
        const body = { load_id: loaded, turns, conversation_id: this.conversationId };
        const request = JSON.stringify(body);
        if (this.chatAttempt?.request !== request) this.chatAttempt = { request, key: this.newKey() };
        const { job } = await this.api.chatDreamer(body, this.chatAttempt.key);
        if (attempt !== this.state) return false;
        this.chatAttempt = null;
        answer = await this.reply(job.id, attempt);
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
        if (this.conversationId) await this.api.recordDreamerGeneration(this.conversationId, job.id);
        if (attempt !== this.state) return false;
        this.generationAttempt = null;
        answer = { id: `${job.id}:generation`, role: 'assistant', text: '', job, jobId: job.id, tool: true };
      }
      if (attempt !== this.state) return false;
      this.update({ pending: null, messages: [...messages, user, answer] });
      return true;
    } catch (error) {
      if (attempt === this.state) this.update({ pending: null, error, messages });
      return false;
    }
  }
}
