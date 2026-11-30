import type { ReactNode } from 'react';
import { RefreshControl, ScrollView, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ConnectionBanner } from '@/components/ConnectionBanner';
import { Text } from '@/components/ui';
import { useTheme } from '@/theme';

/** Tab-screen chrome: large title, connection banner, scroll with pull-to-refresh. */
export function Screen({ title, right, children, onRefresh, refreshing = false, scroll = true, contentStyle, banner = true }: {
  title: string; right?: ReactNode; children: ReactNode; onRefresh?: () => void; refreshing?: boolean; scroll?: boolean;
  contentStyle?: StyleProp<ViewStyle>; banner?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const { c } = useTheme();
  const header = (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 }}>
        <Text variant="display" accessibilityRole="header">{title}</Text>
        {right}
      </View>
      {banner ? <ConnectionBanner /> : null}
    </View>
  );
  if (!scroll) {
    return (
      <View style={{ flex: 1, backgroundColor: c.bg, paddingTop: insets.top + 8 }}>
        <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>{header}</View>
        <View style={[{ flex: 1 }, contentStyle]}>{children}</View>
      </View>
    );
  }
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.bg }}
      contentContainerStyle={[{ paddingTop: insets.top + 8, paddingHorizontal: 16, paddingBottom: 32, gap: 24 }, contentStyle]}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={c.textSecondary} /> : undefined}
    >
      {header}
      {children}
    </ScrollView>
  );
}
