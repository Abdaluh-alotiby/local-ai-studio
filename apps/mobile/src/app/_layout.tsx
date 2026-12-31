import { QueryClientProvider } from '@tanstack/react-query';
import * as Notifications from 'expo-notifications';
import { DarkTheme, DefaultTheme, ThemeProvider as NavThemeProvider, router, Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useTranslation } from 'react-i18next';

import { Toasts } from '@/components/Toasts';
import { initI18n } from '@/i18n';
import { setHapticsEnabled } from '@/lib/haptics';
import { configureNotifications } from '@/lib/notify';
import { queryClient } from '@/lib/queryClient';
import { realtime } from '@/lib/realtime';
import { usePrefs } from '@/state/prefs';
import { useSession } from '@/state/session';
import { ThemeProvider, useTheme } from '@/theme';

void SplashScreen.preventAutoHideAsync();
initI18n(usePrefs.getState().language);
configureNotifications();

export default function RootLayout() {
  const ready = useSession((s) => s.ready);
  const paired = useSession((s) => s.paired);
  const accountMode = useSession((s) => s.accountMode);
  const hapticsOn = usePrefs((s) => s.haptics);

  useEffect(() => { void useSession.getState().bootstrap(); }, []);
  useEffect(() => { if (ready) void SplashScreen.hideAsync(); }, [ready]);
  useEffect(() => setHapticsEnabled(hapticsOn), [hapticsOn]);
  useEffect(() => {
    if (!ready || !paired) return;
    realtime.start(accountMode);
    return () => realtime.stop();
  }, [ready, paired, accountMode]);
  useEffect(() => {
    // Tapping a "ready" notification opens that job.
    const sub = Notifications.addNotificationResponseReceivedListener((r) => {
      const jobId = r.notification.request.content.data?.jobId;
      if (typeof jobId === 'string') router.push({ pathname: '/job/[id]', params: { id: jobId } });
    });
    return () => sub.remove();
  }, []);

  if (!ready) return null;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <Navigation paired={paired} />
        </ThemeProvider>
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}

function Navigation({ paired }: { paired: boolean }) {
  const { c, scheme } = useTheme();
  const { t } = useTranslation();
  const dreamerEnabled = usePrefs((s) => s.dreamerEnabled === true);
  const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
  const navTheme = {
    ...base,
    colors: { ...base.colors, background: c.bg, card: c.bg, text: c.text, border: c.border, primary: c.accent, notification: c.accent },
  };
  return (
    <NavThemeProvider value={navTheme}>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <Stack screenOptions={{
        headerStyle: { backgroundColor: c.bg }, headerTintColor: c.text, headerShadowVisible: false,
        contentStyle: { backgroundColor: c.bg }, headerBackButtonDisplayMode: 'minimal',
      }}>
        <Stack.Protected guard={paired}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Protected guard={dreamerEnabled}>
            <Stack.Screen name="dreamer/[id]" options={{ headerShown: false }} />
          </Stack.Protected>
          <Stack.Screen name="job/[id]" options={{ title: '' }} />
          <Stack.Screen name="media/[id]" options={{ headerShown: false, presentation: 'fullScreenModal', animation: 'fade' }} />
          <Stack.Screen name="model/[id]" options={{ title: '' }} />
          <Stack.Screen name="collect" options={{ presentation: 'formSheet', title: t('gallery.addTo'), sheetAllowedDetents: [0.6, 1] }} />
          <Stack.Screen name="devices" options={{ title: t('settings.devices') }} />
          <Stack.Screen name="logs" options={{ title: t('settings.logs') }} />
          <Stack.Screen name="history" options={{ title: t('settings.history') }} />
          <Stack.Screen name="tryon" options={{ title: t('tryon.title') }} />
          <Stack.Screen name="pixel" options={{ title: t('pixel.title') }} />
          <Stack.Screen name="films" options={{ title: t('film.title') }} />
          <Stack.Screen name="film/new" options={{ title: t('film.new') }} />
          <Stack.Screen name="film/[id]" options={{ title: '' }} />
          <Stack.Screen name="persona/new" options={{ title: t('persona.new') }} />
          <Stack.Screen name="persona/[id]" options={{ title: '' }} />
        </Stack.Protected>
        <Stack.Protected guard={!paired}>
          <Stack.Screen name="pair" options={{ headerShown: false }} />
        </Stack.Protected>
      </Stack>
      <Toasts />
    </NavThemeProvider>
  );
}
