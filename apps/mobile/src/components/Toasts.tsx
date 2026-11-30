import { Pressable, View } from 'react-native';
import Animated, { FadeInDown, FadeOutDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/components/Icon';
import { Text } from '@/components/ui';
import { useToast } from '@/state/toast';
import { useTheme } from '@/theme';

export function Toasts() {
  const toasts = useToast((s) => s.toasts);
  const dismiss = useToast((s) => s.dismiss);
  const insets = useSafeAreaInsets();
  const { c, radii } = useTheme();
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: 16, right: 16, bottom: insets.bottom + 64, gap: 8 }}>
      {toasts.map((t) => (
        <Animated.View key={t.id} entering={FadeInDown.springify().damping(20)} exiting={FadeOutDown.duration(160)}
          accessibilityLiveRegion="polite" accessibilityRole="alert"
          style={{ backgroundColor: c.surfaceRaised, borderRadius: radii.md, borderWidth: 1, borderColor: c.border,
            paddingHorizontal: 14, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 10,
            shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 6 }}>
          <Icon name={t.kind === 'error' ? 'warning' : t.kind === 'success' ? 'checkCircle' : 'info'} size={18}
            color={t.kind === 'error' ? c.danger : t.kind === 'success' ? c.success : c.signal} />
          <Text variant="body" style={{ flex: 1 }}>{t.message}</Text>
          {t.action ? (
            <Pressable accessibilityRole="button" hitSlop={10} onPress={() => { t.action?.onPress(); dismiss(t.id); }}>
              <Text variant="label" tone="accent">{t.action.label}</Text>
            </Pressable>
          ) : null}
        </Animated.View>
      ))}
    </View>
  );
}
