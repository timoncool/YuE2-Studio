import { failureStrings } from '../i18n/failures';
import type { Language } from '../i18n/translations';
import { apiUrl } from './apiBase';

const EXTENSIONS = new Map<string, string>([
  ['audio/wav', 'wav'],
  ['audio/x-wav', 'wav'],
  ['audio/wave', 'wav'],
  ['audio/vnd.wave', 'wav'],
  ['audio/mpeg', 'mp3'],
  ['audio/flac', 'flac'],
  ['audio/x-flac', 'flac'],
  ['audio/ogg', 'ogg'],
  ['application/ogg', 'ogg'],
  ['audio/opus', 'opus'],
  ['audio/mp4', 'm4a'],
  ['audio/m4a', 'm4a'],
  ['audio/x-m4a', 'm4a'],
  ['video/mp4', 'mp4'],
  ['audio/aac', 'aac'],
  ['audio/webm', 'webm'],
  ['video/webm', 'webm'],
  ['audio/aiff', 'aiff'],
  ['audio/x-aiff', 'aiff'],
]);

/** A library track's sound as a file, for what takes files: the cloud recogniser, a new training dataset. */
export async function libraryTrackFile(songId: string, title: string): Promise<File> {
  const response = await fetch(apiUrl(`/v1/library/media/${encodeURIComponent(songId)}`));
  if (!response.ok) throw new Error(`${title}: ${response.status}`);
  const blob = await response.blob();
  const mediaType = blob.type.split(';', 1)[0].trim();
  const extension = EXTENSIONS.get(mediaType);
  if (!extension) {
    const lang = document.documentElement.lang;
    const language = Object.hasOwn(failureStrings, lang) ? lang as Language : 'en';
    throw new Error(`${failureStrings[language].fileRead}: ${title}`, { cause: blob.type });
  }
  return new File([blob], `${title}.${extension}`, { type: blob.type });
}
