import type { ParamSpec } from '@las/types';
import { framesOffset, framesStep, snapToSpec } from './params';

export interface AspectRatio { id: string; w: number; h: number }

export const ASPECT_RATIOS: readonly AspectRatio[] = [
  { id: '1:1', w: 1, h: 1 },
  { id: '4:3', w: 4, h: 3 },
  { id: '3:4', w: 3, h: 4 },
  { id: '16:9', w: 16, h: 9 },
  { id: '9:16', w: 9, h: 16 },
  { id: '3:2', w: 3, h: 2 },
  { id: '2:3', w: 2, h: 3 },
];

export interface Size { width: number; height: number }

/** Width/height for an aspect ratio at a pixel budget, snapped to the model's limits. */
export function sizeForAspect(ratio: AspectRatio, areaPx: number, w: ParamSpec, h: ParamSpec): Size {
  const width = Math.sqrt((areaPx * ratio.w) / ratio.h);
  return { width: snapToSpec(w, width), height: snapToSpec(h, (width * ratio.h) / ratio.w) };
}

/** Closest named ratio for a size, or null when it is a custom ratio. */
export function aspectOf(size: Size, tolerance = 0.03): AspectRatio | null {
  const r = size.width / size.height;
  return ASPECT_RATIOS.find((a) => Math.abs(a.w / a.h - r) / r <= tolerance) ?? null;
}

export interface ResolutionPreset { id: string; shortSide: number }

export const RESOLUTION_PRESETS: readonly ResolutionPreset[] = [
  { id: '256p', shortSide: 256 },
  { id: '360p', shortSide: 360 },
  { id: '480p', shortSide: 480 },
  { id: '720p', shortSide: 720 },
  { id: '1080p', shortSide: 1080 },
];

export interface ResolvedPreset<T> { preset: T; size: Size | null; supported: boolean; reason?: string }

/**
 * Native generation size for a resolution preset at an aspect ratio. Presets the model cannot
 * produce natively are returned unsupported (the UI disables them and points to upscaling).
 */
export function sizeForResolution(p: ResolutionPreset, ratio: AspectRatio, w: ParamSpec, h: ParamSpec):
ResolvedPreset<ResolutionPreset> {
  const landscape = ratio.w >= ratio.h;
  const short = p.shortSide;
  const long = (short * Math.max(ratio.w, ratio.h)) / Math.min(ratio.w, ratio.h);
  const rawW = landscape ? long : short;
  const rawH = landscape ? short : long;
  const tooBig = (w.max != null && rawW > w.max * 1.02) || (h.max != null && rawH > h.max * 1.02);
  const tooSmall = (w.min != null && rawW < w.min * 0.98) || (h.min != null && rawH < h.min * 0.98);
  if (tooBig) return { preset: p, size: null, supported: false, reason: 'above_native' };
  if (tooSmall) return { preset: p, size: null, supported: false, reason: 'below_min' };
  return { preset: p, size: { width: snapToSpec(w, rawW), height: snapToSpec(h, rawH) }, supported: true };
}

export interface DurationPreset { id: string; seconds: number }

export const DURATION_PRESETS: readonly DurationPreset[] = [
  { id: '2s', seconds: 2 },
  { id: '3s', seconds: 3 },
  { id: '5s', seconds: 5 },
  { id: '10s', seconds: 10 },
];

/** Frames for a duration at the model's fps, obeying the model's frame rule (4n+1, 8n+1) and limits. */
export function framesForDuration(seconds: number, fps: number, frames: ParamSpec): ResolvedPreset<number> {
  const wanted = seconds * fps + 1;
  const snapped = snapToSpec(frames, wanted);
  const actualSeconds = (snapped - 1) / fps;
  const supported = Math.abs(actualSeconds - seconds) <= Math.max(0.35, seconds * 0.12);
  return { preset: snapped, size: null, supported, reason: supported ? undefined : 'beyond_model_length' };
}

export const secondsForFrames = (frames: number, fps: number): number => (frames - 1) / fps;

/** Every length (in frames) the model accepts, shortest first: the stops of the duration slider.
 *  LTX (8n+1, 24 fps) moves in 1/3 s steps, Wan 14B (4n+1, 16 fps) in 1/4 s, MiniMax H3 (17n+5) in ~0.7 s. */
export function frameChoices(frames: ParamSpec): number[] {
  const lo = Math.ceil(frames.min ?? 1);
  const hi = Math.floor(frames.max ?? lo);
  const k = framesStep(frames) ?? 1;
  const r = framesOffset(frames);
  const out: number[] = [];
  for (let v = Math.ceil((lo - r) / k) * k + r; v <= hi; v += k) out.push(v);
  return out;
}

/** Index of the slider stop closest to `frames` (a value from another model snaps to the nearest length). */
export function nearestChoice(choices: readonly number[], frames: number): number {
  let best = 0;
  choices.forEach((v, i) => { if (Math.abs(v - frames) < Math.abs(choices[best]! - frames)) best = i; });
  return best;
}
