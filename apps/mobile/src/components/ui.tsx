import { useEffect, useRef, type ReactNode } from 'react';
import {
  ActivityIndicator, I18nManager, Pressable, StyleSheet, Switch, Text as RNText, TextInput, View,
  type PressableProps, type StyleProp, type TextInputProps, type TextProps, type TextStyle, type ViewProps, type ViewStyle,
} from 'react-native';
import Animated, {
  Easing, useAnimatedStyle, useSharedValue, withRepeat, withSpring, withTiming,
} from 'react-native-reanimated';
import { hitTarget, motion, type TypographyVariant } from '@las/design-tokens';

import { Icon, type IconName } from '@/components/Icon';
import { haptics } from '@/lib/haptics';
import { useTheme } from '@/theme';

// ---- text ---------------------------------------------------------------------------------------
type Tone = 'primary' | 'secondary' | 'tertiary' | 'accent' | 'signal' | 'danger' | 'success' | 'warning' | 'onAccent';

export function Text({ variant = 'body', tone = 'primary', style, ...rest }:
  TextProps & { variant?: TypographyVariant; tone?: Tone }) {
  const { c, type } = useTheme();
  const color = {
    primary: c.text, secondary: c.textSecondary, tertiary: c.textTertiary, accent: c.accent, signal: c.signal,
    danger: c.danger, success: c.success, warning: c.warning, onAccent: c.onAccent,
  }[tone];
  const t = type[variant];
  const extra: TextStyle = variant === 'overline' ? { textTransform: 'uppercase' } : variant === 'mono' ? { fontVariant: ['tabular-nums'] } : {};
  return <RNText {...rest} style={[{ ...t, color, writingDirection: 'auto' }, extra, style]} />;
}

// ---- pressable with spring scale --------------------------------------------------------------
const APressable = Animated.createAnimatedComponent(Pressable);

export function Touchable({ style, onPressIn, onPressOut, scale = motion.pressScale, ...rest }:
  PressableProps & { style?: StyleProp<ViewStyle>; scale?: number }) {
  const s = useSharedValue(1);
  const anim = useAnimatedStyle(() => ({ transform: [{ scale: s.value }] }));
  return (
    <APressable
      {...rest}
      onPressIn={(e) => { s.set(withSpring(scale, motion.spring.snappy)); onPressIn?.(e); }}
      onPressOut={(e) => { s.set(withSpring(1, motion.spring.snappy)); onPressOut?.(e); }}
      style={[style, anim]}
    />
  );
}

// ---- buttons ----------------------------------------------------------------------------------
type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({ title, onPress, variant = 'primary', icon, loading, disabled, style, compact, accessibilityHint }: {
  title: string; onPress?: () => void; variant?: ButtonVariant; icon?: IconName; loading?: boolean; disabled?: boolean;
  style?: StyleProp<ViewStyle>; compact?: boolean; accessibilityHint?: string;
}) {
  const { c, radii } = useTheme();
  const bg = { primary: c.accent, secondary: c.surfaceRaised, ghost: 'transparent', danger: c.dangerSoft }[variant];
  const fg = { primary: c.onAccent, secondary: c.text, ghost: c.accent, danger: c.danger }[variant];
  const off = disabled || loading;
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!off, busy: !!loading }}
      disabled={off}
      onPress={() => { haptics.press(); onPress?.(); }}
      style={[{
        minHeight: compact ? 36 : hitTarget + 4, paddingHorizontal: compact ? 14 : 20, borderRadius: radii.md,
        backgroundColor: bg, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
        opacity: disabled ? 0.45 : 1,
      }, style]}
    >
      {loading ? <ActivityIndicator color={fg} /> : icon ? <Icon name={icon} size={18} color={fg} /> : null}
      <Text variant={compact ? 'label' : 'bodyStrong'} style={{ color: fg }} numberOfLines={1}>{title}</Text>
    </Touchable>
  );
}

export function IconButton({ icon, label, onPress, tone = 'primary', size = 22, disabled, style }: {
  icon: IconName; label: string; onPress?: () => void; tone?: 'primary' | 'accent' | 'danger' | 'secondary';
  size?: number; disabled?: boolean; style?: StyleProp<ViewStyle>;
}) {
  const { c } = useTheme();
  const color = { primary: c.text, accent: c.accent, danger: c.danger, secondary: c.textSecondary }[tone];
  return (
    <Touchable
      accessibilityRole="button" accessibilityLabel={label} disabled={disabled} hitSlop={6}
      onPress={() => { haptics.tap(); onPress?.(); }}
      style={[{ width: hitTarget, height: hitTarget, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.4 : 1 }, style]}
    >
      <Icon name={icon} size={size} color={color} />
    </Touchable>
  );
}

// ---- containers -------------------------------------------------------------------------------
export function Card({ children, style, onPress, accessibilityLabel }: {
  children: ReactNode; style?: StyleProp<ViewStyle>; onPress?: () => void; accessibilityLabel?: string;
}) {
  const { c, radii } = useTheme();
  const base: ViewStyle = { backgroundColor: c.surface, borderRadius: radii.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: c.border, padding: 16 };
  if (onPress) {
    return (
      <Touchable accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={() => { haptics.tap(); onPress(); }} style={[base, style]}>
        {children}
      </Touchable>
    );
  }
  return <View style={[base, style]}>{children}</View>;
}

export function Section({ title, action, children, style }: {
  title?: string; action?: ReactNode; children: ReactNode; style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[{ gap: 10 }, style]}>
      {(title || action) ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 24 }}>
          {title ? <Text variant="overline" tone="tertiary" accessibilityRole="header">{title}</Text> : <View />}
          {action}
        </View>
      ) : null}
      {children}
    </View>
  );
}

export function Row({ children, style, gap = 8, ...rest }: ViewProps & { gap?: number }) {
  return <View {...rest} style={[{ flexDirection: 'row', alignItems: 'center', gap }, style]}>{children}</View>;
}

export function ListItem({ title, subtitle, icon, right, onPress, destructive, accessibilityLabel }: {
  title: string; subtitle?: string | null; icon?: IconName; right?: ReactNode; onPress?: () => void; destructive?: boolean;
  accessibilityLabel?: string;
}) {
  const { c } = useTheme();
  const inner = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: hitTarget + 8, paddingVertical: 8 }}>
      {icon ? <Icon name={icon} size={20} color={destructive ? c.danger : c.textSecondary} /> : null}
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="body" tone={destructive ? 'danger' : 'primary'}>{title}</Text>
        {subtitle ? <Text variant="caption" tone="secondary" numberOfLines={2}>{subtitle}</Text> : null}
      </View>
      {right ?? (onPress ? <Icon name="chevron" size={14} color={c.textTertiary} /> : null)}
    </View>
  );
  if (!onPress) return inner;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? title}
      onPress={() => { haptics.tap(); onPress(); }} style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}>
      {inner}
    </Pressable>
  );
}

export function Divider() {
  const { c } = useTheme();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: c.border }} />;
}

export function SwitchRow({ title, subtitle, value, onChange }: { title: string; subtitle?: string; value: boolean; onChange: (v: boolean) => void }) {
  const { c } = useTheme();
  return (
    <ListItem
      title={title} subtitle={subtitle}
      right={<Switch value={value} onValueChange={(v) => { haptics.tap(); onChange(v); }} trackColor={{ true: c.accent, false: c.borderStrong }}
        accessibilityLabel={title} />}
    />
  );
}

// ---- chips ------------------------------------------------------------------------------------
export function Chip({ label, selected, onPress, disabled, icon, hint }: {
  label: string; selected?: boolean; onPress?: () => void; disabled?: boolean; icon?: IconName; hint?: string;
}) {
  const { c, radii } = useTheme();
  return (
    <Touchable
      accessibilityRole="button" accessibilityLabel={hint ? `${label}, ${hint}` : label}
      accessibilityState={{ selected: !!selected, disabled: !!disabled }} disabled={disabled}
      onPress={() => { haptics.tap(); onPress?.(); }}
      style={{
        minHeight: 38, paddingHorizontal: 14, borderRadius: radii.pill, flexDirection: 'row', alignItems: 'center', gap: 6,
        backgroundColor: selected ? c.accentSoft : c.surfaceRaised, borderWidth: 1,
        borderColor: selected ? c.accent : 'transparent', opacity: disabled ? 0.4 : 1,
      }}
    >
      {icon ? <Icon name={icon} size={15} color={selected ? c.accent : c.textSecondary} /> : null}
      <View>
        <Text variant="label" style={{ color: selected ? c.accent : c.text }}>{label}</Text>
        {hint ? <Text variant="caption" tone="tertiary" style={{ fontSize: 10, lineHeight: 12 }}>{hint}</Text> : null}
      </View>
    </Touchable>
  );
}

export function Segmented<T extends string>({ options, value, onChange }: {
  options: { value: T; label: string; icon?: IconName }[]; value: T; onChange: (v: T) => void;
}) {
  const { c, radii } = useTheme();
  return (
    <View accessibilityRole="tablist" style={{ flexDirection: 'row', backgroundColor: c.surfaceRaised, borderRadius: radii.md, padding: 3 }}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable key={o.value} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={o.label}
            onPress={() => { if (!on) { haptics.tap(); onChange(o.value); } }}
            style={{ flex: 1, minHeight: 38, borderRadius: radii.sm, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6,
              backgroundColor: on ? c.surface : 'transparent' }}>
            {o.icon ? <Icon name={o.icon} size={16} color={on ? c.text : c.textSecondary} /> : null}
            <Text variant="label" tone={on ? 'primary' : 'secondary'}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// ---- progress ---------------------------------------------------------------------------------
/** Determinate when `value` is a number; otherwise an honest indeterminate shimmer. */
export function ProgressBar({ value, tone = 'signal', height = 6 }: { value: number | null; tone?: 'signal' | 'accent'; height?: number }) {
  const { c } = useTheme();
  const color = tone === 'signal' ? c.signal : c.accent;
  const w = useSharedValue(0);
  const x = useSharedValue(0);
  useEffect(() => {
    if (value === null) {
      x.set(0);
      x.set(withRepeat(withTiming(1, { duration: 1200, easing: Easing.inOut(Easing.quad) }), -1, false));
    } else {
      w.set(withTiming(Math.max(0, Math.min(1, value)), { duration: motion.duration.normal }));
    }
  }, [value, w, x]);
  const fill = useAnimatedStyle(() => (value === null
    ? { width: '35%', left: `${-35 + x.value * 135}%` }
    : { width: `${w.value * 100}%`, left: 0 }));
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityValue={value === null ? undefined : { min: 0, max: 100, now: Math.round(value * 100) }}
      style={{ height, borderRadius: height, backgroundColor: c.border, overflow: 'hidden' }}
    >
      <Animated.View style={[{ position: 'absolute', top: 0, bottom: 0, borderRadius: height, backgroundColor: color }, fill]} />
    </View>
  );
}

// ---- inputs -----------------------------------------------------------------------------------
export function Field({ label, error, hint, style, ...rest }: TextInputProps & { label?: string; error?: string | null; hint?: string }) {
  const { c, radii, type } = useTheme();
  return (
    <View style={{ gap: 6 }}>
      {label ? <Text variant="label" tone="secondary">{label}</Text> : null}
      <TextInput
        placeholderTextColor={c.textTertiary}
        accessibilityLabel={label}
        {...rest}
        style={[{
          ...type.body, color: c.text, backgroundColor: c.surfaceRaised, borderRadius: radii.md, paddingHorizontal: 14,
          paddingVertical: 12, minHeight: hitTarget + 4, borderWidth: 1, borderColor: error ? c.danger : 'transparent',
          textAlign: 'auto' as never, writingDirection: 'auto',
        }, style]}
      />
      {error ? <Text variant="caption" tone="danger">{error}</Text> : hint ? <Text variant="caption" tone="tertiary">{hint}</Text> : null}
    </View>
  );
}

/** − value + control for numeric params, snapping in `step` increments within [min, max]. */
export function Stepper({ label, value, min, max, step, onChange, format, error }: {
  label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void;
  format?: (v: number) => string; error?: string | null;
}) {
  const { c, radii } = useTheme();
  const fix = (v: number) => Number(v.toFixed(4));
  const dec = () => onChange(fix(Math.max(min, value - step)));
  const inc = () => onChange(fix(Math.min(max, value + step)));
  const shown = format ? format(value) : String(value);
  return (
    <View style={{ gap: 4 }}>
      <View
        accessible accessibilityRole="adjustable" accessibilityLabel={label} accessibilityValue={{ text: shown }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => (e.nativeEvent.actionName === 'increment' ? inc() : dec())}
        style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: c.surfaceRaised,
          borderRadius: radii.md, paddingStart: 14, borderWidth: 1, borderColor: error ? c.danger : 'transparent' }}
      >
        <Text variant="body" tone="secondary">{label}</Text>
        <Row gap={0}>
          <IconButton icon="minus" label={`${label} −`} onPress={dec} disabled={value <= min} size={18} />
          <Text variant="mono" style={{ minWidth: 48, textAlign: 'center' }}>{shown}</Text>
          <IconButton icon="plus" label={`${label} +`} onPress={inc} disabled={value >= max} size={18} />
        </Row>
      </View>
      {error ? <Text variant="caption" tone="danger">{error}</Text> : null}
    </View>
  );
}

/** Drag to choose one of `count` stops (index 0…count-1). Built on React Native's touch responder, so it needs
 *  no native module (works in the current app build). Children ignore touches, so locationX is always
 *  measured on the track itself. */
export function Slider({ label, count, index, onChange, format, startLabel, endLabel }: {
  label: string; count: number; index: number; onChange: (i: number) => void; format: (i: number) => string;
  startLabel?: string; endLabel?: string;
}) {
  const { c } = useTheme();
  const THUMB = 26;
  const width = useRef(0);
  const last = useRef(-1); // the stop last reported during this drag (refs are only touched in handlers)
  const pick = (x: number) => {
    const track = width.current - THUMB;
    if (track <= 0 || count < 2) return;
    let f = Math.min(1, Math.max(0, (x - THUMB / 2) / track));
    if (I18nManager.isRTL) f = 1 - f;
    const i = Math.round(f * (count - 1));
    if (i !== last.current) { last.current = i; if (i !== index) { haptics.tap(); onChange(i); } }
  };
  const f = count > 1 ? Math.min(1, index / (count - 1)) : 0;
  const step = (d: number) => onChange(Math.max(0, Math.min(count - 1, index + d)));
  return (
    <View style={{ gap: 6 }}>
      <Row style={{ justifyContent: 'space-between' }}>
        <Text variant="body" tone="secondary">{label}</Text>
        <Text variant="mono">{format(index)}</Text>
      </Row>
      <View
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false} // keep the drag when the page would start scrolling
        onResponderGrant={(e) => { last.current = index; pick(e.nativeEvent.locationX); }}
        onResponderMove={(e) => pick(e.nativeEvent.locationX)}
        onLayout={(e) => { width.current = e.nativeEvent.layout.width; }}
        accessible accessibilityRole="adjustable" accessibilityLabel={label} accessibilityValue={{ text: format(index) }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => step(e.nativeEvent.actionName === 'increment' ? 1 : -1)}
        style={{ height: 40, justifyContent: 'center', paddingHorizontal: THUMB / 2 }}
      >
        <View pointerEvents="none" style={{ height: 4, borderRadius: 2, backgroundColor: c.border }}>
          <View style={{ width: `${f * 100}%`, height: 4, borderRadius: 2, backgroundColor: c.accent }} />
        </View>
        <View pointerEvents="none" style={{
          position: 'absolute', start: `${f * 100}%`, width: THUMB, height: THUMB, borderRadius: THUMB / 2,
          // the padded track starts THUMB/2 in, so the thumb's centre sits exactly on the fill's end
          transform: [{ translateX: (I18nManager.isRTL ? 1 : -1) * f * THUMB }],
          backgroundColor: '#fff', borderWidth: 2, borderColor: c.accent,
          shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 3, shadowOffset: { width: 0, height: 1 }, elevation: 2,
        }} />
      </View>
      {startLabel || endLabel ? (
        <Row style={{ justifyContent: 'space-between' }}>
          <Text variant="caption" tone="tertiary">{startLabel}</Text>
          <Text variant="caption" tone="tertiary">{endLabel}</Text>
        </Row>
      ) : null}
    </View>
  );
}

// ---- feedback ---------------------------------------------------------------------------------
export function Banner({ tone = 'info', icon, title, body, action }: {
  tone?: 'info' | 'warning' | 'danger'; icon?: IconName; title: string; body?: string; action?: ReactNode;
}) {
  const { c, radii } = useTheme();
  const fg = { info: c.signal, warning: c.warning, danger: c.danger }[tone];
  const bg = { info: c.signalSoft, warning: 'rgba(245,196,81,0.12)', danger: c.dangerSoft }[tone];
  return (
    <View accessibilityRole="alert" style={{ backgroundColor: bg, borderRadius: radii.md, padding: 14, gap: 8 }}>
      <Row gap={10} style={{ alignItems: 'flex-start' }}>
        <Icon name={icon ?? (tone === 'info' ? 'info' : 'warning')} size={18} color={fg} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text variant="bodyStrong">{title}</Text>
          {body ? <Text variant="caption" tone="secondary">{body}</Text> : null}
        </View>
      </Row>
      {action}
    </View>
  );
}

export function EmptyState({ icon, title, body, action }: { icon: IconName; title: string; body?: string; action?: ReactNode }) {
  const { c } = useTheme();
  return (
    <View style={{ alignItems: 'center', paddingVertical: 48, paddingHorizontal: 24, gap: 10 }}>
      <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: c.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name={icon} size={28} color={c.accent} />
      </View>
      <Text variant="heading" style={{ textAlign: 'center' }}>{title}</Text>
      {body ? <Text variant="body" tone="secondary" style={{ textAlign: 'center', maxWidth: 320 }}>{body}</Text> : null}
      {action ? <View style={{ marginTop: 8 }}>{action}</View> : null}
    </View>
  );
}

export function Skeleton({ style }: { style?: StyleProp<ViewStyle> }) {
  const { c } = useTheme();
  const o = useSharedValue(0.5);
  useEffect(() => { o.set(withRepeat(withTiming(1, { duration: 800 }), -1, true)); }, [o]);
  const anim = useAnimatedStyle(() => ({ opacity: o.value }));
  return <Animated.View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[{ backgroundColor: c.skeleton, borderRadius: 12 }, style, anim]} />;
}
