import { Image, type ImageProps } from 'expo-image';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { api } from '@/lib/api';
import { useTheme } from '@/theme';

/** Media is served only to paired devices, so every load carries the bearer token. */
export function useMediaHeaders(): Record<string, string> | null {
  const [headers, setHeaders] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    let alive = true;
    void api.mediaHeaders().then((h) => { if (alive) setHeaders(h); }).catch(() => undefined);
    const t = setInterval(() => void api.mediaHeaders().then((h) => { if (alive) setHeaders(h); }).catch(() => undefined), 5 * 60_000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  return headers;
}

export function AuthImage({ path, style, cacheKey, ...rest }: Omit<ImageProps, 'source'> & { path: string; cacheKey?: string }) {
  const headers = useMediaHeaders();
  const { c } = useTheme();
  if (!headers) return <View style={[{ backgroundColor: c.skeleton }, style]} />;
  return (
    <Image
      {...rest}
      style={[{ backgroundColor: c.skeleton }, style]}
      source={{ uri: api.mediaUrl(path), headers, cacheKey: cacheKey ?? path }}
      transition={180}
    />
  );
}
