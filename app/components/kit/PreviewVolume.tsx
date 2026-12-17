import { useEffect, useState } from 'react';
import { useI18n } from '../../context/I18nContext';

const storageKey = 'studio.previewVolume';
const defaultVolume = 0.5;

const labels = {
  ru: 'Громкость прослушивания',
  en: 'Preview volume',
  de: 'Vorschau-Lautstärke',
  sl: 'Glasnost predogleda',
  hu: 'Előnézet hangereje',
  ja: '試聴音量',
  ko: '미리 듣기 음량',
  pt: 'Volume de pré-escuta',
  zh: '试听音量',
};

function readVolume() {
  try {
    const stored = window.localStorage.getItem(storageKey);
    if (!stored?.trim()) return defaultVolume;
    const volume = Number(stored);
    return volume >= 0 && volume <= 1 ? volume : defaultVolume;
  } catch {
    return defaultVolume;
  }
}

export function usePreviewVolume(player: { readonly current: HTMLAudioElement | null }): [number, (value: number) => void] {
  const [volume, setVolume] = useState(defaultVolume);
  useEffect(() => {
    setVolume(readVolume());
    const sync = (event: Event) => {
      const next = (event as CustomEvent<number>).detail;
      if (!Number.isFinite(next) || next < 0 || next > 1) return;
      if (player.current) player.current.volume = next;
      setVolume(next);
    };
    window.addEventListener(storageKey, sync);
    return () => window.removeEventListener(storageKey, sync);
  }, [player]);

  return [volume, value => {
    if (!Number.isFinite(value) || value < 0 || value > 1) return;
    window.dispatchEvent(new CustomEvent(storageKey, { detail: value }));
    try {
      window.localStorage.setItem(storageKey, String(value));
    } catch {
      // The current preview remains adjustable without storage.
    }
  }];
}

export function PreviewVolume({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const { language } = useI18n();
  const percent = Math.round(value * 100);
  return (
    <label className="grid w-max max-w-full text-[13px] text-zinc-600 dark:text-zinc-400">
      {labels[language]}: {percent}%
      <input type="range" min={0} max={100} step={1} value={percent}
        onChange={event => onChange(event.currentTarget.valueAsNumber / 100)}
        className="w-full accent-pink-500" />
    </label>
  );
}
