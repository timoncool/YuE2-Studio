import React, { createContext, useContext } from 'react';
import { Song } from '../types';
import type { ReuseSeedMode } from '../services/generationInputs';

/** Whether the user may change a song: every song the studio made is theirs, and any with their id. */
export function ownsSong(user: { id?: string } | null | undefined, song: Song): boolean {
  return Boolean(song.nativeReplayAvailable || (user && user.id === song.userId));
}

/**
 * What can be done to a song, handed down once from the app. Every song menu
 * and song button reads it from here, so a list, the library page, the song
 * details and the player all offer the same actions.
 */
export interface SongActions {
  reusePrompt?: (song: Song, seedMode?: ReuseSeedMode) => void;
  replay?: (song: Song) => void;
  exportVideo?: (song: Song) => void;
  addToPlaylist?: (song: Song) => void;
  addToAlbum?: (song: Song) => void;
  remove?: (song: Song) => void;
  update?: (song: Song) => void;
  rateSong?: (id: string, rating: number | null) => void;
  unlikeSongs?: (ids: string[]) => void;
  /** Puts songs right after the one playing (next) or at the end of the queue. */
  queue?: (songs: Song[], next: boolean) => void;
}

const SongActionsContext = createContext<SongActions>({});

export const SongActionsProvider: React.FC<{ value: SongActions; children: React.ReactNode }> = ({ value, children }) => (
  <SongActionsContext.Provider value={value}>{children}</SongActionsContext.Provider>
);

export const useSongActions = () => useContext(SongActionsContext);
