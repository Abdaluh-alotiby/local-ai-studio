import { useRef, useState } from 'react';
import { normalize, type Doc } from '@las/core';
import type { PixelProject } from '@las/types';

import { api } from '@/lib/api';

type Draft = PixelProject & { document: Doc };

export function usePixelProject(initial: PixelProject, sessionId: string | null, onSaved: () => void) {
  const [draft, setDraft] = useState<Draft>(() => ({ ...initial, document: normalize(initial.document) }));
  const [status, setStatus] = useState<'saved' | 'saving' | 'error'>('saved');
  const [failure, setFailure] = useState<unknown>(null);
  const current = useRef(draft);
  const revision = useRef(initial.revision);
  const confirmed = useRef(draft);
  const flight = useRef<Promise<void> | null>(null);

  function flush(): Promise<void> {
    if (flight.current) return flight.current;
    if (current.current === confirmed.current) return Promise.resolve();
    setStatus('saving');
    setFailure(null);
    const save = async () => {
      while (current.current !== confirmed.current) {
        if (api.deviceId !== sessionId) throw new Error('The Studio session changed.');
        const snapshot = current.current;
        const result = await api.savePixelProject(snapshot.id, {
          revision: revision.current, name: snapshot.name, document: snapshot.document,
        });
        revision.current = result.revision;
        confirmed.current = snapshot;
      }
      setStatus('saved');
      onSaved();
    };
    flight.current = save().catch((error: unknown) => {
      setFailure(error);
      setStatus('error');
      throw error;
    }).finally(() => { flight.current = null; });
    return flight.current;
  }

  function edit(apply: (doc: Doc) => Doc, name = current.current.name) {
    const previous = current.current;
    const document = apply(previous.document);
    if (document === previous.document && name === previous.name) return;
    current.current = { ...previous, name, document };
    setDraft(current.current);
    void flush().catch(() => {
      // The save state keeps the unsaved draft visible and offers a retry.
    });
  }

  return { draft, status, failure, edit, flush };
}
