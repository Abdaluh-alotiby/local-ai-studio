import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { Fragment, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Card, Divider, EmptyState, Field, ListItem, Row, Skeleton, Text } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import { queryClient, qk } from '@/lib/queryClient';
import { toast } from '@/state/toast';

/** Sheet: add the media ids in `?ids=a,b,c` to an existing or new collection. */
export default function Collect() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { ids: raw } = useLocalSearchParams<{ ids?: string }>();
  const ids = (raw ?? '').split(',').filter(Boolean);
  const q = useQuery({ queryKey: qk.collections, queryFn: () => api.collections() });
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const addTo = async (id: string, label: string) => {
    setBusy(id);
    try {
      await api.addToCollection(id, ids);
      haptics.success();
      toast(t('gallery.added', { name: label }), 'success');
      await queryClient.invalidateQueries({ queryKey: qk.collections });
      await queryClient.invalidateQueries({ queryKey: ['media'] });
      router.back();
    } catch (e) { toast(errorMessage(e), 'error'); } finally { setBusy(null); }
  };

  const createAndAdd = async () => {
    const n = name.trim();
    if (!n) return;
    setBusy('new');
    try {
      const col = await api.createCollection(n);
      await addTo(col.id, col.name);
    } catch (e) { toast(errorMessage(e), 'error'); setBusy(null); }
  };

  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: insets.bottom + 24 }} keyboardShouldPersistTaps="handled">
      <Text variant="caption" tone="secondary">{t('common.selected', { count: ids.length })}</Text>
      {q.isLoading ? <Skeleton style={{ height: 120 }} />
        : q.isError ? <EmptyState icon="warning" title={errorMessage(q.error)} />
        : q.data?.items.length ? (
          <Card style={{ paddingVertical: 4 }}>
            {q.data.items.map((col, i) => (
              <Fragment key={col.id}>
                {i > 0 ? <Divider /> : null}
                <ListItem icon="folder" title={col.name} subtitle={String(col.count)} onPress={busy ? undefined : () => void addTo(col.id, col.name)}
                  right={busy === col.id ? <Text variant="caption" tone="tertiary">{t('common.loading')}</Text> : undefined} />
              </Fragment>
            ))}
          </Card>
        ) : <Text variant="body" tone="tertiary">{t('gallery.noCollections')}</Text>}
      <Row style={{ alignItems: 'flex-end' }}>
        <View style={{ flex: 1 }}>
          <Field label={t('gallery.newCollection')} placeholder={t('gallery.collectionName')} value={name} onChangeText={setName}
            maxLength={80} returnKeyType="done" onSubmitEditing={() => void createAndAdd()} />
        </View>
        <Button compact icon="plus" title={t('common.create')} disabled={!name.trim() || !ids.length} loading={busy === 'new'} onPress={() => void createAndAdd()} />
      </Row>
    </ScrollView>
  );
}
