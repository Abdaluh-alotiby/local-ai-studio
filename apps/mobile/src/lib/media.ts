import { File, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { Asset, requestPermissionsAsync } from 'expo-media-library';
import * as Sharing from 'expo-sharing';
import type { Media } from '@las/types';

import { api } from '@/lib/api';

const EXT: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm',
};

/** Download the original file into the cache (authenticated) and return the local file. */
export async function downloadToCache(m: Media): Promise<File> {
  const ext = EXT[m.mime] ?? (m.kind === 'video' ? 'mp4' : 'png');
  const dest = new File(Paths.cache, `las-${m.id}.${ext}`);
  if (dest.exists && dest.size === m.bytes) return dest;
  return File.downloadFileAsync(api.mediaUrl(m.urls.file), dest, { headers: await api.mediaHeaders(), idempotent: true });
}

export type SaveResult = 'saved' | 'denied';

export async function saveToPhotos(m: Media): Promise<SaveResult> {
  const perm = await requestPermissionsAsync(true, [m.kind === 'video' ? 'video' : 'photo']);
  if (!perm.granted) return 'denied';
  const file = await downloadToCache(m);
  await Asset.create(file.uri);
  return 'saved';
}

export async function shareMedia(m: Media): Promise<void> {
  const file = await downloadToCache(m);
  await Sharing.shareAsync(file.uri, { mimeType: m.mime, dialogTitle: m.prompt ?? undefined });
}

export interface PickedImage { uri: string; name: string; type: string; width: number; height: number }

/** Pick or take a photo. Returns null when the user cancels or denies access. */
export async function pickImage(source: 'library' | 'camera'): Promise<PickedImage | null> {
  const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.92, exif: false };
  if (source === 'camera') {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return null;
  }
  const r = source === 'camera' ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
  const a = r.canceled ? null : r.assets[0];
  if (!a) return null;
  const type = a.mimeType ?? 'image/jpeg';
  const name = a.fileName ?? `photo.${EXT[type] ?? 'jpg'}`;
  return { uri: a.uri, name, type, width: a.width, height: a.height };
}

export function uploadPicked(p: PickedImage): Promise<Media> {
  return api.upload({ uri: p.uri, name: p.name, type: p.type });
}
