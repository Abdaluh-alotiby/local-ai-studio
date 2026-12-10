import { File as NativeFile, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { Asset, requestPermissionsAsync } from 'expo-media-library';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';
import type { UploadFile } from '@las/api-client';
import type { Media } from '@las/types';

import type { TFunction } from 'i18next';

import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { queryClient, qk } from '@/lib/queryClient';
import { toast } from '@/state/toast';

/** Undo a delete: bring pictures and videos back out of the trash. */
export async function restoreMedia(ids: string[], t: TFunction): Promise<void> {
  try {
    await api.restoreMedia(ids);
    void queryClient.invalidateQueries({ queryKey: ['media'] });
    void queryClient.invalidateQueries({ queryKey: qk.collections });
    toast(t('common.restored'), 'success');
  } catch (e) { toast(errorMessage(e), 'error'); }
}

const EXT: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm',
};

/** Download the original file into the cache (authenticated) and return the local file. */
export async function downloadToCache(m: Media): Promise<NativeFile> {
  const ext = EXT[m.mime] ?? (m.kind === 'video' ? 'mp4' : 'png');
  const dest = new NativeFile(Paths.cache, `las-${m.id}.${ext}`);
  if (dest.exists && dest.size === m.bytes) return dest;
  return NativeFile.downloadFileAsync(api.mediaUrl(m.urls.file), dest, { headers: await api.mediaHeaders(), idempotent: true });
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

export interface PickedImage { uri: string; name: string; type: string; width: number; height: number; file?: File }

/** Pick or take a photo. Returns null when the user cancels or denies access. */
export async function pickImage(source: 'library' | 'camera', quality = 0.92): Promise<PickedImage | null> {
  // Compatible: iOS converts HEIC (the camera default) to JPEG, which the studio accepts.
  const opts: ImagePicker.ImagePickerOptions = {
    mediaTypes: ['images'], quality, exif: false,
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
  };
  if (source === 'camera') {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return null;
  }
  const r = source === 'camera' ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
  const a = r.canceled ? null : r.assets[0];
  if (!a) return null;
  const type = a.mimeType ?? 'image/jpeg';
  const name = a.fileName ?? `photo.${EXT[type] ?? 'jpg'}`;
  return { uri: a.uri, name, type, width: a.width, height: a.height, file: a.file };
}

export async function pickVideo(): Promise<PickedImage | null> {
  const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['videos'], allowsEditing: false,
    videoExportPreset: ImagePicker.VideoExportPreset.Passthrough });
  const a = r.canceled ? null : r.assets[0];
  if (!a) return null;
  return { uri: a.uri, name: a.fileName ?? 'source.mp4', type: a.mimeType ?? 'video/mp4',
    width: a.width, height: a.height, file: a.file };
}

/**
 * Expo SDK 58 installs expo/fetch as the global fetch. Its FormData encoder rejects React Native's
 * `{ uri, name, type }` parts ("Unsupported FormDataPart implementation") and accepts any part with
 * `bytes()`, taking the filename and content type from `name` and `type`.
 */
export async function uploadPart(p: PickedImage): Promise<UploadFile> {
  if (Platform.OS === 'web') {
    if (p.file) return p.file;
    const response = await fetch(p.uri);
    if (!response.ok) throw new Error('Could not read the selected file');
    return new File([await response.blob()], p.name, { type: p.type });
  }
  const file = new NativeFile(p.uri);
  return { name: p.name, type: p.type, bytes: async () => new Uint8Array(await file.arrayBuffer()) };
}

export async function uploadPicked(p: PickedImage): Promise<Media> {
  return api.upload(await uploadPart(p));
}

export async function uploadPickedVideo(p: PickedImage): Promise<Media> {
  return api.uploadVideo(await uploadPart(p));
}
