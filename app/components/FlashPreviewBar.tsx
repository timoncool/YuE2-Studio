import React from 'react';
import { Pause, Play, X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { recipeText } from '../i18n/musicRecipes';

export const FlashPlayback = React.createContext<{
    jobId: string;
    paused: boolean;
    toggle: () => void;
    stop: () => void;
} | null>(null);

export function FlashPreviewBar() {
    const playback = React.useContext(FlashPlayback);
    const { t, language } = useI18n();
    if (!playback) return null;

    const label = playback.paused ? t('play') : t('pause');
    const listen = recipeText[language].listen;
    const control = 'flex h-11 w-11 shrink-0 items-center justify-center rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pink-500';
    return (
        <div className="min-w-0 shrink-0 border-t border-zinc-200 bg-white pb-[env(safe-area-inset-bottom)] text-zinc-900 dark:border-white/10 dark:bg-black/95 dark:text-white">
            <div className="flex items-center gap-3 px-3 py-2 sm:px-6">
                <button type="button" aria-label={label} title={label} onClick={() => playback.toggle()}
                    className={`${control} bg-zinc-900 text-white hover:bg-zinc-700 dark:bg-white dark:text-black dark:hover:bg-zinc-200`}>
                    {playback.paused ? <Play size={20} fill="currentColor" /> : <Pause size={20} fill="currentColor" />}
                </button>
                <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold">ACE Music V1 Flash</div>
                    <div className="truncate text-xs text-zinc-600 dark:text-zinc-400" title={listen}>{listen}</div>
                </div>
                <button type="button" aria-label={t('close')} title={t('close')} onClick={() => playback.stop()}
                    className={`${control} hover:bg-zinc-100 dark:hover:bg-white/10`}>
                    <X size={20} />
                </button>
            </div>
        </div>
    );
}
