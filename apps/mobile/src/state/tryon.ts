import { create } from 'zustand';
import type { Media } from '@las/types';

/** The two pictures on the Change clothes screen. Kept outside the screen so a trip to the gallery
 *  (a different tab) to pick one doesn't lose the other. */
export type TryOnSlot = 'person' | 'clothes';

interface TryOnState {
  person: Media | null;
  clothes: Media | null;
  set: (slot: TryOnSlot, m: Media | null) => void;
}

export const useTryOn = create<TryOnState>((set) => ({
  person: null,
  clothes: null,
  set: (slot, m) => set(slot === 'person' ? { person: m } : { clothes: m }),
}));
