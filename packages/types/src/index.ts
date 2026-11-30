/**
 * Friendly names for the generated OpenAPI types. `schema.ts` is generated: run
 * `pnpm gen:types` after changing backend/studio/api/schemas.py. CI fails when it is stale.
 */
import type { components, paths } from './schema';

export type { components, paths };

type S = components['schemas'];

export type Task = S['JobOut']['task'];
export type JobStatus = S['JobOut']['status'];
export type Job = S['JobOut'];
export type JobCreated = S['JobCreated'];
export type JobRef = S['JobRef'];
export type JobList = S['JobList'];
export type JobBody = S['JobBody'];

export type Media = S['MediaOut'];
export type MediaList = S['MediaList'];
export type MediaPatch = S['MediaPatch'];
export type Collection = S['CollectionOut'];

export type Model = S['ModelOut'];
export type ModelList = S['ModelList'];
export type ModelFile = S['ModelFileOut'];
export type Capabilities = S['Capabilities'];
export type ParamSpec = S['ParamSpecOut'];
export type TaskCapability = S['TaskCapability'];
export type Download = S['DownloadOut'];
export type BenchmarkRow = S['BenchmarkRow'];

export type Preset = S['PresetOut'];
export type PresetBody = S['PresetBody'];

export type TokenPair = S['TokenPairOut'];
export type PairingCode = S['PairingCode'];
export type Device = S['DeviceOut'];
export type Me = S['Me'];

export type SystemInfo = S['SystemInfo'];
export type Gpu = S['Gpu'];
export type Memory = S['Memory'];
export type QueueSummary = S['QueueSummary'];
export type WorkerStatus = S['WorkerStatus'];
export type ServerSettings = S['ServerSettings'];
export type StorageEntry = S['StorageEntry'];

export type ApiErrorBody = S['ErrorResponse'];

export type WsAuth = S['WsAuth'];
export type WsReady = S['WsReady'];
export type WsEvent = S['WsEvent'];
export type WsTelemetry = S['WsTelemetry'];
export type WsPing = S['WsPing'];
export type WsError = S['WsError'];
export type WsServerMessage = WsReady | WsEvent | WsTelemetry | WsPing | WsError;
export type WsChannel = WsEvent['channel'];

/** Stages in display order. `status` equals the current stage while a job runs. */
export const JOB_STAGES = [
  'queued', 'preparing', 'loading_model', 'encoding', 'generating', 'decoding', 'post_processing', 'saving',
] as const satisfies readonly JobStatus[];
export const TERMINAL_STATUSES = ['completed', 'failed', 'cancelled', 'interrupted'] as const satisfies readonly JobStatus[];
export type TerminalStatus = (typeof TERMINAL_STATUSES)[number];
