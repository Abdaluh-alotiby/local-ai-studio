import { create } from 'zustand';
import type { Download } from '@las/types';

/** Live download state per model, fed by the downloads WebSocket channel. */
interface DownloadsState {
  byModel: Record<string, Download>;
  put: (d: Download) => void;
  putAll: (list: Download[]) => void;
}

export const useDownloads = create<DownloadsState>((set, get) => ({
  byModel: {},
  put: (d) => {
    const cur = get().byModel[d.model_id];
    if (cur && cur.updated_at > d.updated_at && cur.id === d.id) return;
    set({ byModel: { ...get().byModel, [d.model_id]: d } });
  },
  putAll: (list) => {
    const byModel = { ...get().byModel };
    for (const d of list) {
      const cur = byModel[d.model_id];
      if (!cur || cur.created_at <= d.created_at) byModel[d.model_id] = d;
    }
    set({ byModel });
  },
}));

export const isDownloadActive = (d: Download | undefined | null): boolean =>
  !!d && (d.status === 'queued' || d.status === 'downloading' || d.status === 'verifying' || d.status === 'paused');
