import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import App from './App';
import { setupI18n } from './i18n';
import { appInfo, getSettings, queryClient, useStudio } from './lib';
import './styles.css';

async function boot() {
  // Settings first: language and direction are known before the first paint.
  const [settings, info] = await Promise.all([getSettings().catch(() => null), appInfo().catch(() => null)]);
  setupI18n(settings?.language ?? 'en');
  useStudio.getState().set({ settings, info });
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </StrictMode>,
  );
}

void boot();
