import { useVideoPlayer, VideoView } from 'expo-video';

/** Native: expo-video sends the bearer header itself and streams with HTTP Range. */
export function VideoPlayer({ uri, headers }: { uri: string; headers: Record<string, string> }) {
  const player = useVideoPlayer({ uri, headers }, (p) => { p.loop = true; p.play(); });
  return <VideoView player={player} style={{ flex: 1 }} nativeControls allowsPictureInPicture contentFit="contain" />;
}
