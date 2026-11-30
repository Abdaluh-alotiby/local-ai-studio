import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { isTerminal } from '@las/core';
import type { Job } from '@las/types';

import { JobCard } from '../components';
import { api, qk, useStudio } from '../lib';
import { Button, Empty, Section, Segmented } from '../ui';

type Filter = 'all' | 'active' | 'completed' | 'failed';
const STATUS: Record<Filter, string | undefined> = {
  all: undefined, completed: 'completed', failed: 'failed,interrupted',
  active: 'queued,preparing,loading_model,encoding,generating,decoding,post_processing,saving',
};

/** Every device's jobs, live: what the phone queues shows up here immediately, and vice versa. */
export default function Queue() {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<Filter>('all');
  const live = useStudio((s) => s.jobs);
  const upsertJobs = useStudio((s) => s.upsertJobs);
  const go = useStudio((s) => s.go);
  const paused = useStudio((s) => s.telemetry?.queue.paused ?? false);

  const list = useInfiniteQuery({
    queryKey: [...qk.jobs, 'history', filter],
    queryFn: ({ pageParam }) => api.jobs({ status: STATUS[filter], limit: 40, before: pageParam ?? undefined }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? null,
  });
  useEffect(() => { for (const p of list.data?.pages ?? []) upsertJobs(p.items); }, [list.data, upsertJobs]);

  const history = useMemo(() => {
    const ids = new Set((list.data?.pages ?? []).flatMap((p) => p.items.map((j) => j.id)));
    return [...ids].map((id) => live[id]).filter((j): j is Job => !!j && !j.task.startsWith('_'));
  }, [list.data, live]);
  const active = useMemo(() => Object.values(live).filter((j) => !isTerminal(j.status) && !j.task.startsWith('_'))
    .sort((a, b) => a.created_at.localeCompare(b.created_at)), [live]);

  return (
    <div className="screen queue">
      <header className="toolbar">
        <Segmented value={filter} onChange={setFilter} options={(['all', 'active', 'completed', 'failed'] as const).map((f) => ({ value: f, label: t(`job.filters.${f}`) }))} />
        <div className="grow" />
        <Button small icon={paused ? 'play' : 'pause'} onClick={() => void (paused ? api.resumeQueue() : api.pauseQueue())}>
          {paused ? t('server.resume') : t('server.pause')}
        </Button>
      </header>
      <div className="grid-scroll">
        {active.length && filter === 'all' ? (
          <Section title={t('job.active')}>
            <div className="job-list">{active.map((j) => <JobCard key={j.id} job={j} onOpen={(id) => go('gallery', { mediaId: id })} />)}</div>
          </Section>
        ) : null}
        <Section title={t('job.history')}>
          {list.isLoading ? <span className="spinner" /> : !history.length ? <Empty icon="queue" title={t('job.empty')} /> : (
            <div className="job-list">
              {history.filter((j) => filter !== 'all' || isTerminal(j.status)).map((j) => (
                <JobCard key={j.id} job={j} onOpen={(id) => go('gallery', { mediaId: id })} />
              ))}
            </div>
          )}
          {list.hasNextPage ? <Button loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{t('gallery.loadMore')}</Button> : null}
        </Section>
      </div>
    </div>
  );
}
