import { Image } from 'expo-image';
import { useMemo } from 'react';
import type { ImageStyle, StyleProp } from 'react-native';
import type { Rect } from '@las/core';
import type { PixelLayer } from '@las/types';

import { rasterPreview } from './previewPng';

export function Preview({ width, height, layers, resolution, crop, style }: {
  width: number; height: number; layers: PixelLayer[]; resolution: number; crop?: Rect;
  style?: StyleProp<ImageStyle>;
}) {
  const source = useMemo(() => rasterPreview(width, height, layers, resolution, crop),
    [width, height, layers, resolution, crop]);
  return source ? <Image source={source} cachePolicy="none" contentFit="fill" style={style} /> : null;
}
