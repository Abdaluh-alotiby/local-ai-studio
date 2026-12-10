import { QueryClient } from '@tanstack/react-query';
import { ApiError } from '@las/api-client';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      gcTime: 10 * 60_000,
      // Retry only transient failures; a 4xx will not fix itself.
      retry: (count, e) => count < 2 && (!(e instanceof ApiError) || e.isNetwork || e.status >= 500),
      refetchOnWindowFocus: false,
    },
    mutations: { retry: false },
  },
});

export const qk = {
  system: ['system'] as const,
  settings: ['settings'] as const,
  models: ['models'] as const,
  model: (id: string) => ['models', id] as const,
  capabilities: (id: string) => ['capabilities', id] as const,
  benchmarks: (id: string) => ['benchmarks', id] as const,
  downloads: ['downloads'] as const,
  jobs: ['jobs'] as const,
  job: (id: string) => ['jobs', id] as const,
  media: (filters: object) => ['media', filters] as const,
  mediaItem: (id: string) => ['media-item', id] as const,
  collections: ['collections'] as const,
  devices: ['devices'] as const,
  storage: ['storage'] as const,
  logs: (source: string) => ['logs', source] as const,
  films: ['films'] as const,
  film: (id: string) => ['films', id] as const,
  personas: ['personas'] as const,
  persona: (id: string) => ['personas', id] as const,
};
