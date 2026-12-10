import { Image, type ImageSource } from 'expo-image';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View, type GestureResponderEvent } from 'react-native';
import {
  EXPAND_EDGES, MAX_EXPAND_SIDE, dragExpandEdge, isHorizontalEdge, layoutExpansion, setExpandEdge,
  type ExpandEdge, type ExpandSides,
} from '@las/core';

import { useTheme } from '@/theme';

const HIT_SIZE = 48;

export function ExpandCanvas({ image, width, height, sides, onChange, disabled }: {
  image: ImageSource | null; width: number; height: number; sides: ExpandSides;
  onChange: (value: ExpandSides) => void; disabled: boolean;
}) {
  const { t } = useTranslation();
  const { c, radii } = useTheme();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [active, setActive] = useState<ExpandEdge | null>(null);
  const drag = useRef<{ edge: ExpandEdge; at: number; size: number; sides: ExpandSides } | null>(null);
  const { canvas, source } = layoutExpansion(width, height, sides, size.width, size.height, HIT_SIZE / 2 + 2);
  const labels = {
    left: t('media.expandLeft'), right: t('media.expandRight'), top: t('media.expandUp'), bottom: t('media.expandDown'),
  };

  function coordinate(edge: ExpandEdge, event: GestureResponderEvent) {
    return isHorizontalEdge(edge) ? event.nativeEvent.pageX : event.nativeEvent.pageY;
  }

  function start(edge: ExpandEdge, event: GestureResponderEvent) {
    drag.current = { edge, at: coordinate(edge, event), sides,
      size: isHorizontalEdge(edge) ? source.width : source.height };
    setActive(edge);
  }

  function move(event: GestureResponderEvent) {
    const current = drag.current;
    if (!current || disabled) return;
    onChange(dragExpandEdge(current.sides, current.edge, coordinate(current.edge, event) - current.at, current.size));
  }

  function end() {
    drag.current = null;
    setActive(null);
  }

  return <View onLayout={(e) => { const { width, height } = e.nativeEvent.layout; setSize({ width, height }); }}
    style={{ flex: 1, minHeight: 116, backgroundColor: c.bg, borderRadius: radii.md, direction: 'ltr' }}>
    {source.width > 0 && source.height > 0 ? <>
      <View pointerEvents="none" style={{ position: 'absolute', ...canvas, backgroundColor: c.accentSoft }}>
        {image ? <Image source={image} contentFit="fill" style={{ position: 'absolute', ...source }}
          accessibilityLabel={t('media.expandSource')} /> : null}
        <View style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0,
          borderColor: c.accent, borderWidth: 1, borderStyle: 'dashed' }} />
      </View>
      {EXPAND_EDGES.map((edge) => {
        const horizontal = isHorizontalEdge(edge);
        // The grab area stays usable even when the padded canvas gets close to a viewport edge.
        const x = canvas.left + (horizontal ? (edge === 'right' ? canvas.width : 0) : canvas.width / 2);
        const y = canvas.top + (horizontal ? canvas.height / 2 : (edge === 'bottom' ? canvas.height : 0));
        return <View key={edge} testID={`expand-handle-${edge}`} accessible accessibilityRole="adjustable"
          accessibilityLabel={labels[edge]} accessibilityState={{ disabled }}
          aria-valuemin={0} aria-valuemax={MAX_EXPAND_SIDE} aria-valuenow={sides[edge]} aria-valuetext={`${sides[edge]}%`}
          accessibilityActions={disabled ? [] : [{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={(e) => {
            if (disabled) return;
            onChange(setExpandEdge(sides, edge, sides[edge] + (e.nativeEvent.actionName === 'increment' ? 5 : -5)));
          }}
          onStartShouldSetResponder={() => !disabled && !drag.current}
          onResponderGrant={(e) => start(edge, e)} onResponderMove={move}
          onResponderRelease={end} onResponderTerminate={end} onResponderTerminationRequest={() => false}
          style={{ position: 'absolute', left: x - HIT_SIZE / 2, top: y - HIT_SIZE / 2,
            width: HIT_SIZE, height: HIT_SIZE, alignItems: 'center', justifyContent: 'center' }}>
          <View pointerEvents="none" style={{ width: horizontal ? 7 : 33, height: horizontal ? 33 : 7,
            borderRadius: 6, borderColor: c.bg, borderWidth: 1, backgroundColor: active === edge ? c.text : c.accent }} />
        </View>;
      })}
    </> : null}
  </View>;
}
