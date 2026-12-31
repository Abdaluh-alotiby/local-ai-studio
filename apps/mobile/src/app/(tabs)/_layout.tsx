import { Tabs } from 'expo-router/js-tabs';
import { useTranslation } from 'react-i18next';
import { StyleSheet, type ColorValue } from 'react-native';

import { Icon, type IconName } from '@/components/Icon';
import { useJobs } from '@/state/jobs';
import { usePrefs } from '@/state/prefs';
import { isTerminal } from '@las/core';
import { useTheme } from '@/theme';

export default function TabsLayout() {
  const { c } = useTheme();
  const { t } = useTranslation();
  const running = useJobs((s) => Object.values(s.jobs).filter((j) => !isTerminal(j.status)).length);
  const dreamerEnabled = usePrefs((s) => s.dreamerEnabled === true);
  const icon = (name: IconName) => function TabBarIcon({ color }: { color: ColorValue }) { return <Icon name={name} size={22} color={color} />; };
  return (
    <Tabs screenOptions={{
      headerShown: false,
      tabBarActiveTintColor: c.accent,
      tabBarInactiveTintColor: c.textTertiary,
      tabBarStyle: { backgroundColor: c.bg, borderTopColor: c.border, borderTopWidth: StyleSheet.hairlineWidth },
      tabBarLabelStyle: { fontSize: 11, fontWeight: '500' },
      sceneStyle: { backgroundColor: c.bg },
    }}>
      <Tabs.Screen name="index" options={{ title: t('tabs.home'), tabBarIcon: icon('home'),
        tabBarBadge: running || undefined, tabBarBadgeStyle: { backgroundColor: c.accent, color: c.onAccent } }} />
      <Tabs.Screen name="create" options={{ title: t('tabs.create'), tabBarIcon: icon('create') }} />
      <Tabs.Screen name="gallery" options={{ title: t('tabs.gallery'), tabBarIcon: icon('gallery') }} />
      <Tabs.Screen name="models" options={{ title: t('tabs.models'), tabBarIcon: icon('models') }} />
      <Tabs.Screen name="persona" options={{ title: t('tabs.persona'), tabBarIcon: icon('person') }} />
      <Tabs.Protected guard={dreamerEnabled}>
        <Tabs.Screen name="dreamer" options={{ title: t('dreamer.tab'), tabBarIcon: icon('dreamer') }} />
      </Tabs.Protected>
      <Tabs.Screen name="settings" options={{ title: t('tabs.settings'), tabBarIcon: icon('settings') }} />
    </Tabs>
  );
}
