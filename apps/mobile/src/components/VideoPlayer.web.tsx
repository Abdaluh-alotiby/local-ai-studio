import { useVideoPlayer, VideoView } from 'expo-video';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, View } from 'react-native';

import { Text } from '@/components/ui';

/**
 * Web (development harness only): a browser <video> element can't send an Authorization header,
 * so the server answers 401 and the browser blocks the response. Fetch the file with the token
 * instead and play it from a local blob URL. The token never goes into a URL.
 */
export function VideoPlayer({ uri, headers }: { uri: string; headers: Record<string, string> }) {
  const { t } = useTranslation();
  const auth = headers.Authorization ?? '';
  const [state, setState] = useState<{ key: string; src?: string; failed?: boolean }>({ key: '' });
  const key = `${uri}|${auth}`;

  useEffect(() => {
    const ctrl = new AbortController();
    let url: string | null = null;
    fetch(uri, { headers: { Authorization: auth }, signal: ctrl.signal })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.blob();
      })
      .then((blob) => {
        url = URL.createObjectURL(blob);
        setState({ key, src: url });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setState({ key, failed: true });
      });
    return () => {
      ctrl.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [uri, auth, key]);

  if (state.key === key && state.failed) {
    return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><Text tone="danger">{t('media.notFound')}</Text></View>;
  }
  if (state.key !== key || !state.src) return <ActivityIndicator color="#fff" style={{ flex: 1 }} />;
  return <BlobVideo src={state.src} />;
}

function BlobVideo({ src }: { src: string }) {
  // Browsers only autoplay muted media without a click. Generated videos have no audio track.
  const player = useVideoPlayer(src, (p) => { p.loop = true; p.muted = true; });
  // On the web the <video> element only exists once VideoView has mounted, so play() in the setup
  // callback above is lost. Effects run after children mount.
  useEffect(() => { player.play(); }, [player]);
  return <VideoView player={player} style={{ flex: 1 }} nativeControls contentFit="contain" />;
}
