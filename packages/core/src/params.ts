import type { Capabilities, ParamSpec, Task } from '@las/types';

export type Params = Record<string, unknown>;
export type ParamErrors = Record<string, string>;

/** Parameters that are not numeric specs but are accepted by every model/task. */
export const TEXT_PARAMS = ['prompt', 'negative_prompt'] as const;
export const PROMPT_MAX = 4000;
export const SEED_MAX = 2 ** 53 - 1;

export function specsFor(caps: Capabilities, task: Task): Record<string, ParamSpec> {
  return caps.tasks[task]?.params ?? {};
}

export function taskNeedsImage(task: Task): boolean {
  return task === 'image_to_image' || task === 'image_to_video';
}

export function taskNeedsPrompt(task: Task): boolean {
  return task === 'text_to_image' || task === 'text_to_video';
}

/** Default + preset values for a task, the same way the server resolves them. */
export function resolveDefaults(caps: Capabilities, task: Task, preset?: string | null): Params {
  const specs = specsFor(caps, task);
  const out: Params = {};
  for (const [k, s] of Object.entries(specs)) if (s.default !== null && s.default !== undefined) out[k] = s.default;
  if (preset && caps.presets[preset]) {
    for (const [k, v] of Object.entries(caps.presets[preset]!)) if (k in specs) out[k] = v;
  }
  return out;
}

/**
 * Client-side validation that mirrors backend/studio/inference/templates.py resolve_params.
 * The server is still the authority; this gives instant feedback in the form.
 */
export function validateParams(caps: Capabilities, task: Task, params: Params): ParamErrors {
  const errors: ParamErrors = {};
  const specs = specsFor(caps, task);
  for (const [name, spec] of Object.entries(specs)) {
    const v = params[name];
    if (v === undefined || v === null || v === '') continue;
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n)) { errors[name] = 'not_a_number'; continue; }
    if (spec.type === 'seed') {
      if (!Number.isInteger(n) || (n < 0 && n !== -1) || n > SEED_MAX) errors[name] = 'invalid_seed';
      continue;
    }
    if (spec.type === 'int' && !Number.isInteger(n)) { errors[name] = 'not_an_integer'; continue; }
    if (spec.min !== null && spec.min !== undefined && n < spec.min) { errors[name] = 'too_small'; continue; }
    if (spec.max !== null && spec.max !== undefined && n > spec.max) { errors[name] = 'too_large'; continue; }
    if (spec.multiple_of && n % spec.multiple_of !== 0) { errors[name] = 'not_multiple'; continue; }
    if (spec.frames_rule === '4n+1' && (n - 1) % 4 !== 0) { errors[name] = 'frames_rule'; }
  }
  const seed = params.seed;
  if (seed !== undefined && seed !== null && seed !== '' && seed !== -1) {
    const n = typeof seed === 'number' ? seed : Number(seed);
    if (!Number.isInteger(n) || n < 0 || n > SEED_MAX) errors.seed = 'invalid_seed';
  }
  const prompt = typeof params.prompt === 'string' ? params.prompt : '';
  if (taskNeedsPrompt(task) && !prompt.trim()) errors.prompt = 'required';
  if (prompt.length > PROMPT_MAX) errors.prompt = 'too_long';
  if (params.negative_prompt && !caps.supports_negative_prompt) errors.negative_prompt = 'unsupported';
  return errors;
}

/**
 * Only send keys the model accepts; drop empty values so server defaults apply. `seed` is accepted
 * by every model outside the param specs (-1 or absent = random, chosen by the server).
 */
export function cleanParams(caps: Capabilities, task: Task, params: Params): Params {
  const specs = specsFor(caps, task);
  const out: Params = {};
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    if (k in specs) out[k] = typeof v === 'string' ? Number(v) : v;
    else if (k === 'prompt') out[k] = v;
    else if (k === 'seed' && caps.features.seed && v !== -1) out[k] = typeof v === 'string' ? Number(v) : v;
    else if (k === 'negative_prompt' && caps.supports_negative_prompt) out[k] = v;
  }
  return out;
}

/** Snap a number to the spec: bounds, integer, multiple, 4n+1. */
export function snapToSpec(spec: ParamSpec, value: number): number {
  let v = value;
  if (spec.min !== null && spec.min !== undefined) v = Math.max(spec.min, v);
  if (spec.max !== null && spec.max !== undefined) v = Math.min(spec.max, v);
  if (spec.type === 'int' || spec.type === 'seed') v = Math.round(v);
  // ties go down: 720 → 704 (Wan 5B native 1280x704), keeping within the pixel budget
  if (spec.multiple_of) v = Math.ceil(v / spec.multiple_of - 0.5) * spec.multiple_of;
  if (spec.frames_rule === '4n+1') v = Math.round((v - 1) / 4) * 4 + 1;
  if (spec.min !== null && spec.min !== undefined && v < spec.min) v += spec.multiple_of ?? (spec.frames_rule ? 4 : 1);
  if (spec.max !== null && spec.max !== undefined && v > spec.max) v -= spec.multiple_of ?? (spec.frames_rule ? 4 : 1);
  return v;
}
