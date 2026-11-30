import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { formatDuration } from '@las/core';
import type { Media } from '@las/types';

import { AuthImage } from '@/components/AuthImage';
import { Icon } from '@/components/Icon';
import { Text, Touchable } from '@/components/ui';
import { useTheme } from '@/theme';

export function MediaTile({ media, width, onPress, onLongPress, selected, selecting }: {
  media: Media; width: number; onPress: () => void; onLongPress?: () => void; selected?: boolean; selecting?: boolean;
}) {
  const { c, radii } = useTheme();
  const { t } = useTranslation();
  const ratio = media.width && media.height ? media.height / media.width : 1;
  const height = Math.round(Math.min(2, Math.max(0.5, ratio)) * width);
  const label = [
    media.kind === 'video' ? t('create.video') : t('create.image'),
    media.prompt ?? '', media.favorite ? t('gallery.favorites') : '',
  ].filter(Boolean).join(', ');
  return (
    <Touchable
      accessibilityRole="imagebutton" accessibilityLabel={label} accessibilityState={{ selected: !!selected }}
      onPress={onPress} onLongPress={onLongPress} delayLongPress={300}
      style={{ width, height, borderRadius: radii.sm, overflow: 'hidden' }}
    >
      <AuthImage path={media.urls.thumbnail} cacheKey={`${media.id}-thumb`} style={{ width, height }} contentFit="cover"
        recyclingKey={media.id} />
      {media.kind === 'video' ? (
        <View style={{ position: 'absolute', bottom: 6, left: 6, flexDirection: 'row', alignItems: 'center', gap: 4,
          backgroundColor: c.overlay, borderRadius: radii.xs, paddingHorizontal: 6, paddingVertical: 2 }}>
          <Icon name="play" size={10} color="#fff" />
          <Text variant="caption" style={{ color: '#fff' }}>{formatDuration(media.duration_s)}</Text>
        </View>
      ) : null}
      {media.favorite && !selecting ? (
        <View style={{ position: 'absolute', top: 6, right: 6 }}><Icon name="heartFill" size={14} color="#fff" /></View>
      ) : null}
      {selecting ? (
        <View style={{ position: 'absolute', inset: 0, backgroundColor: selected ? 'rgba(0,0,0,0.35)' : 'transparent',
          borderWidth: selected ? 3 : 0, borderColor: c.accent, borderRadius: radii.sm }}>
          <View style={{ position: 'absolute', top: 6, right: 6 }}>
            <Icon name={selected ? 'checkCircle' : 'circle'} size={22} color={selected ? c.accent : '#fff'} />
          </View>
        </View>
      ) : null}
    </Touchable>
  );
}
