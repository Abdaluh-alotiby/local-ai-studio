import { create } from 'zustand';
import type { Film, Media } from '@las/types';

/** A film in one of these is working on its own; the others wait for the user or are finished. */
export const FILM_ACTIVE: readonly Film['status'][] = ['planning', 'framing', 'filming', 'assembling'];

/** The New film form. Kept outside the screen so a trip to the gallery (a different tab) to pick a
 *  character's or the place's photo doesn't lose what was typed. */
export interface DraftCharacter { key: string; name: string; description: string; photo: Media | null }

export interface FilmDraftFields {
  idea: string;
  seconds: number;
  quality: 'fast' | 'best';
  characters: DraftCharacter[];
  placeDescription: string;
  placePhoto: Media | null;
}

interface FilmDraft extends FilmDraftFields {
  set: (p: Partial<FilmDraftFields>) => void;
  addCharacter: () => void;
  setCharacter: (key: string, p: Partial<DraftCharacter>) => void;
  removeCharacter: (key: string) => void;
  /** slot: a character's key, or 'place'. */
  setPhoto: (slot: string, m: Media | null) => void;
  reset: () => void;
}

export const MAX_CHARACTERS = 4;

const newCharacter = (): DraftCharacter => ({ key: Math.random().toString(36).slice(2, 10), name: '', description: '', photo: null });
const empty = (): FilmDraftFields => ({ idea: '', seconds: 30, quality: 'fast', characters: [newCharacter()], placeDescription: '', placePhoto: null });

export const useFilmDraft = create<FilmDraft>((set) => ({
  ...empty(),
  set: (p) => set(p),
  addCharacter: () => set((s) => ({ characters: s.characters.length < MAX_CHARACTERS ? [...s.characters, newCharacter()] : s.characters })),
  setCharacter: (key, p) => set((s) => ({ characters: s.characters.map((c) => (c.key === key ? { ...c, ...p } : c)) })),
  removeCharacter: (key) => set((s) => ({ characters: s.characters.filter((c) => c.key !== key) })),
  setPhoto: (slot, m) => set((s) => (slot === 'place' ? { placePhoto: m }
    : { characters: s.characters.map((c) => (c.key === slot ? { ...c, photo: m } : c)) })),
  reset: () => set(empty()),
}));
