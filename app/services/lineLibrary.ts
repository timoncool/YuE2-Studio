import { apiUrl } from './apiBase';
import { libraryChanged } from './studioQueries';

function isLibraryId(id: unknown): id is string {
  return typeof id === 'string' && id.trim().length > 0 && id.trim() !== '.' && id.trim() !== '..'
    && !/[/:\\]/.test(id);
}

export async function readLineAudio(
  songId: string,
  decoder: Pick<BaseAudioContext, 'decodeAudioData'>,
  signal: AbortSignal,
): Promise<{ sampleRate: number; channels: Float32Array[] }> {
  if (!isLibraryId(songId)) throw new Error('Invalid library song ID');
  signal.throwIfAborted();
  const response = await fetch(apiUrl('/v1/library/media/' + encodeURIComponent(songId)), {
    signal, redirect: 'error',
  });
  if (!response.ok) throw new Error(`Library audio request failed (HTTP ${response.status})`);
  const bytes = await response.arrayBuffer();
  signal.throwIfAborted();
  if (!bytes.byteLength) throw new Error('Empty library audio');

  const audio = await decoder.decodeAudioData(bytes);
  signal.throwIfAborted();
  if (audio.length === 0) throw new Error('Empty decoded audio');
  if (audio.numberOfChannels !== 1 && audio.numberOfChannels !== 2) {
    throw new Error('Expected mono or stereo audio');
  }
  const channels = [audio.getChannelData(0)];
  if (audio.numberOfChannels === 2) channels.push(audio.getChannelData(1));
  return { sampleRate: audio.sampleRate, channels };
}

export async function saveLineCopy(
  wav: ArrayBuffer,
  title: string,
  lyrics?: string,
  caption?: string,
): Promise<string> {
  if (!wav.byteLength) throw new Error('Empty WAV');
  if (!title.trim()) throw new Error('Missing song title');
  const form = new FormData();
  form.append('audio', new Blob([wav], { type: 'audio/wav' }), 'take.wav');
  form.append('title', title.trim());
  if (lyrics !== undefined) form.append('lyrics', lyrics);
  if (caption !== undefined) form.append('caption', caption);

  const response = await fetch(apiUrl('/v1/library/import'), {
    method: 'POST', body: form, redirect: 'error',
  });
  if (response.status !== 201) throw new Error(`Library import failed (HTTP ${response.status})`);
  const song = await response.json();
  if (!isLibraryId(song?.id)) throw new Error('Invalid imported song ID');
  libraryChanged();
  return song.id;
}
