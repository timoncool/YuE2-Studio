/** Apply one rate to the current library transport and to subsequent media loads. */
export function setLibraryPlaybackRate(
  audio: Pick<HTMLAudioElement, 'defaultPlaybackRate' | 'playbackRate' | 'preservesPitch'>,
  rate: number,
): void {
  audio.defaultPlaybackRate = rate;
  audio.playbackRate = rate;
  // Faster audio raises pitch, and slower audio lowers it.
  audio.preservesPitch = false;
}

type LibraryTrack = { id: string; audioUrl: string; activeVersion?: string };

export function libraryTrackSource(track: LibraryTrack, baseURI: string): URL {
  const source = new URL(track.audioUrl, baseURI);
  if (source.pathname === `/v1/library/media/${encodeURIComponent(track.id)}`) {
    source.searchParams.set('audioVersion', track.activeVersion ?? 'original');
  }
  return source;
}

/** A pause or a metadata refresh keeps the loaded track's chosen rate. */
export function loadLibraryTrack(
  audio: HTMLAudioElement,
  previousId: string | null,
  track: LibraryTrack,
  previousVersion = 'original',
): boolean {
  if (previousId === track.id && previousVersion === (track.activeVersion ?? 'original')) return false;
  setLibraryPlaybackRate(audio, 1);
  audio.src = libraryTrackSource(track, audio.ownerDocument.baseURI).href;
  audio.load();
  return true;
}
