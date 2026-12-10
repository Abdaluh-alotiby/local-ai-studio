import type { Persona, PersonaShot } from '@las/types';

/** A persona in one of these is working on its own (the screen refreshes); the others wait for the user. */
export const PERSONA_WORKING: readonly Persona['status'][] = ['candidates', 'building'];
export const SHOT_WORKING: readonly PersonaShot['status'][] = ['writing', 'drawing', 'filming', 'checking'];

export const personaBusy = (p: Persona) =>
  PERSONA_WORKING.includes(p.status) || p.shots.some((s) => SHOT_WORKING.includes(s.status));

/** The picture that stands for a persona: its face sheet, else the chosen face, else a candidate or photo. */
export const personaCover = (p: Persona): string | null =>
  p.face_media_id ?? p.anchor_media_id ?? p.candidates[0] ?? p.photos[0] ?? null;

/** Pictures that are this persona, to animate: every finished picture, then the sheets. */
export const personaPictures = (p: Persona): string[] => {
  const done = p.shots.filter((s) => s.kind === 'picture' && s.status === 'done' && s.media_id).map((s) => s.media_id!);
  return [...done, p.face_media_id, p.body_media_id].filter((m): m is string => !!m);
};

export const percent = (v: number | null | undefined) => (v == null ? null : Math.round(Math.max(0, v) * 100));
