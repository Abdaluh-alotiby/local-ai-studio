/**
 * Camera movement presets. The installed video models take camera motion from the prompt only
 * (capabilities.features.camera_control === "prompt_only"), so a preset appends a phrase the
 * models were trained to follow. The app labels this honestly as prompt guidance.
 */
export const CAMERA_MOVES = [
  { id: 'static', phrase: 'static camera, locked-off shot' },
  { id: 'zoom_in', phrase: 'the camera slowly zooms in' },
  { id: 'zoom_out', phrase: 'the camera slowly zooms out' },
  { id: 'pan_left', phrase: 'the camera pans to the left' },
  { id: 'pan_right', phrase: 'the camera pans to the right' },
  { id: 'tilt_up', phrase: 'the camera tilts up' },
  { id: 'tilt_down', phrase: 'the camera tilts down' },
  { id: 'orbit', phrase: 'the camera orbits around the subject' },
  { id: 'dolly_in', phrase: 'dolly shot moving forward toward the subject' },
  { id: 'dolly_out', phrase: 'dolly shot moving backward away from the subject' },
  { id: 'handheld', phrase: 'cinematic handheld camera with subtle natural shake' },
  { id: 'slow_motion', phrase: 'slow motion' },
  { id: 'tracking', phrase: 'tracking shot following the subject' },
] as const;

export type CameraMoveId = (typeof CAMERA_MOVES)[number]['id'];

/** Append the camera phrase once; re-applying a different move replaces the previous phrase. */
export function applyCameraMove(prompt: string, move: CameraMoveId | null): string {
  let p = prompt.trim();
  for (const m of CAMERA_MOVES) {
    const suffix = `, ${m.phrase}`;
    if (p.endsWith(suffix)) p = p.slice(0, -suffix.length);
    else if (p === m.phrase) p = '';
  }
  if (!move) return p;
  const phrase = CAMERA_MOVES.find((m) => m.id === move)!.phrase;
  return p ? `${p}, ${phrase}` : phrase;
}
