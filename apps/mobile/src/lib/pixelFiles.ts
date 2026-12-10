import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';
import { decodeBase64 } from '@las/core';

export async function sharePixelArchive(archive: string, name: string, title: string) {
  const filename = `${name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || 'sprites'}.zip`;
  if (Platform.OS === 'web') {
    const source = URL.createObjectURL(new Blob([decodeBase64(archive)], { type: 'application/zip' }));
    const link = document.createElement('a');
    link.href = source;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(source), 1000);
    return;
  }
  if (!await Sharing.isAvailableAsync()) throw new Error(title);
  const file = new File(Paths.cache, filename);
  file.create({ overwrite: true });
  file.write(archive, { encoding: 'base64' });
  await Sharing.shareAsync(file.uri, { mimeType: 'application/zip', UTI: 'public.zip-archive' });
}
