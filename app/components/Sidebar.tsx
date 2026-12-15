import React, { useEffect, useState } from 'react';
import { useUpdateCount } from './UpdateScreen';
import { useUnseenNews } from '../services/newsSeen';
import { selectedPairBadge } from '../services/musicPair';
import { sidebarBadgeStrings } from '../i18n/sidebarBadges';
import { useOpenRouterSettings, useSetupStatus } from '../services/studioQueries';
import { Cpu, Disc, Layers, Library, Mic, Moon, Newspaper, ScrollText, Search, SlidersHorizontal, Sun } from 'lucide-react';
import { enginePageStrings, modelPageLabels } from '../i18n/enginePage';
import { voicesPageStrings } from '../i18n/voicesPage';
import { ruFixSettings } from '../i18n/ruFixSettings';
import { View } from '../types';
import { useI18n } from '../context/I18nContext';
import { setupLabel } from '../services/modelCatalog';
import { ResourceMonitor } from './ResourceMonitor';
import { PlayerExtraButtons } from './player/PlayerExtraButtons';

interface SidebarProps {
  musicEngine?: import('../types').MusicEngine;
  pairBadge?: import('../services/musicPair').PairBadge;
  updateShown?: boolean;
  currentView: View;
  onNavigate: (view: View) => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  user?: { username: string; isAdmin?: boolean; avatar_url?: string } | null;
  onOpenSettings?: () => void;
  onOpenEngines?: () => void;
  /** The update screen, where one button downloads everything the update needs. */
  onOpenUpdates?: () => void;
  isOpen?: boolean;
  onToggle?: () => void;
  /** The journal: whether it is open. */
  journalOpen?: boolean;
  onToggleJournal?: () => void;
}

type NativeSetupStatus = {
  music_pair_instance_id?: string;
  ready: boolean;
  engine_ready: boolean;
  engine_id: string;
  selected_profile_id?: string | null;
  selected_component_ids?: string[] | null;
  own_model?: string | null;
  own_model_name?: Record<string, string> | null;
};

const StatusLine: React.FC<{ active: boolean; pending?: boolean; label: string; hint?: string }> = ({ active, pending, label, hint }) => (
  <div className="flex min-w-0 items-center gap-1.5 text-zinc-500 dark:text-zinc-400" title={hint ?? label}>
    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${active ? 'bg-emerald-500' : pending ? 'animate-pulse bg-amber-400' : 'bg-zinc-400 dark:bg-zinc-600'}`} />
    <span className="truncate">{label}</span>
  </div>
);

const SystemWidget: React.FC<Pick<SidebarProps, 'isOpen' | 'musicEngine' | 'pairBadge'>> = ({ isOpen, musicEngine = 'local', pairBadge }) => {
  const { t, language } = useI18n();
  const tt = t as unknown as (key: string) => string;
  const setupQuery = useSetupStatus<NativeSetupStatus>();
  const setup = setupQuery.isError ? null : setupQuery.data ?? null;
  const unreachable = setupQuery.isError;
  const openRouter = useOpenRouterSettings<{ configured?: boolean }>().data ?? null;

  // The credential lives in the native server, never in browser storage, so
  // the badge asks the server whether one is configured.
  const openRouterConfigured = openRouter?.configured === true;
  // setup.ready and engine_ready describe YuE2 only. Use the editor's current
  // selection instead of opening a second polling loop for other engines.
  if (musicEngine !== 'local' && !unreachable) {
    const badge = selectedPairBadge(musicEngine, setup?.music_pair_instance_id, pairBadge);
    const label = badge?.label ?? musicEngine;
    const detail = badge?.detail ?? t('modelLoading');
    const active = badge?.state === 'ready';
    const pending = !badge || badge.state === 'busy';
    if (!isOpen) return (
      <div className="flex w-full justify-center py-2" title={`${label} · ${detail}`}>
        <span className={`h-2 w-2 rounded-full ${active ? 'bg-emerald-500' : pending ? 'animate-pulse bg-amber-400' : 'bg-zinc-400'}`} />
      </div>
    );
    return (
      <div className="space-y-1.5 rounded-xl border border-zinc-200/70 bg-zinc-50/80 px-3 py-2 text-[10px] dark:border-white/5 dark:bg-zinc-900/50">
        <StatusLine active={active} pending={pending} label={label} />
        <StatusLine active={active} pending={pending} label={detail} />
        <StatusLine active={openRouterConfigured} label={openRouterConfigured ? t('openRouterConfigured') : t('openRouterNotConfigured')} />
      </div>
    );
  }
  const engineReady = setup?.engine_ready === true;
  const modelReady = setup?.ready === true;
  const profile = setupLabel(t, language, setup);
  // Without a model set on disk the engine is not starting, it is waiting.
  // a card is there, but the engine went down its devices to the processor: ready, and many times slower
  const onProcessor = engineReady && (setup as { engine_on_processor?: boolean } | null)?.engine_on_processor === true;
  const engineLabel = unreachable ? t('engineUnavailable') : onProcessor ? t('engineOnProcessor') : engineReady ? t('engineReachable') : modelReady ? t('engineStarting') : tt('engineWaitsForModels');
  const modelLabel = modelReady ? `${t('profileReady')}: ${profile}` : t('profileNotInstalled');

  if (!isOpen) {
    return (
      <div className="flex w-full justify-center py-2" title={onProcessor ? `${engineLabel}. ${t('engineOnProcessorHint')}` : `${engineLabel} · ${modelLabel}`}>
        <span className={`h-2 w-2 rounded-full ${onProcessor ? 'bg-amber-400' : engineReady && modelReady ? 'bg-emerald-500' : unreachable ? 'bg-rose-500' : 'animate-pulse bg-amber-400'}`} />
      </div>
    );
  }

  // With nobody answering, the model and provider lines would be guesses. Say
  // the one thing that is actually known: the service is not responding.
  if (unreachable) {
    return (
      <div className="space-y-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[10px]">
        <StatusLine active={false} label={t('serviceUnavailable')} />
      </div>
    );
  }

  return (
    <div className="space-y-1.5 rounded-xl border border-zinc-200/70 bg-zinc-50/80 px-3 py-2 text-[10px] dark:border-white/5 dark:bg-zinc-900/50">
      <StatusLine active={engineReady && modelReady && !onProcessor} pending={onProcessor || (!unreachable && !(engineReady && modelReady))} label={engineLabel} hint={onProcessor ? t('engineOnProcessorHint') : undefined} />
      <StatusLine active={modelReady} pending={!unreachable && !modelReady} label={modelLabel} />
      <StatusLine active={openRouterConfigured} label={openRouterConfigured ? t('openRouterConfigured') : t('openRouterNotConfigured')} />
    </div>
  );
};

export const Sidebar: React.FC<SidebarProps> = ({
  musicEngine,
  pairBadge,
  currentView,
  updateShown = false,
  onNavigate,
  theme,
  onToggleTheme,
  user,
  onOpenSettings,
  onOpenEngines,
  onOpenUpdates,
  isOpen = true,
  onToggle,
  journalOpen = false,
  onToggleJournal,
}) => {
  const { t, language } = useI18n();
  const activeView = updateShown ? undefined : currentView;
  const { pending_catalogue: pendingCatalogue, portable } = useSetupStatus<{ pending_catalogue?: number | null; portable?: boolean }>().data ?? {};
  const updates = useUpdateCount() + (pendingCatalogue ? 1 : 0);
  const unseenNews = useUnseenNews(language);
  const shownName = user?.username || ruFixSettings[language].defaultLocalDisplayName;

  return (
    <>
      {isOpen && onToggle && (
        <div className="fixed inset-0 z-40 bg-black/60 backdrop-blur-xs md:hidden" onClick={onToggle} />
      )}

      <aside className={`fixed inset-y-0 left-0 z-50 flex h-full min-h-0 shrink-0 flex-col overflow-hidden border-r border-zinc-200 bg-white py-4 transition-[width,transform] duration-300 dark:border-white/5 dark:bg-suno-sidebar md:relative md:inset-auto ${isOpen ? 'w-[min(20rem,calc(var(--vw)*100-2.5rem))] md:w-[200px]' : 'w-[72px] max-md:-translate-x-full'}`}>
        <div className="mb-6 flex min-w-0 items-center justify-between gap-2 px-3">
          <div className="flex min-w-0 items-center gap-3">
            {/* The studio mark: the application icon. */}
            <button type="button" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] transition-transform hover:scale-105" onClick={() => onNavigate('create')} title="Ultimate Music Studio (UMS)">
              {/* The application's own icon, so the window and the taskbar
                  show the same mark. */}
              <img src="/brand/yue2.png" alt="" className="h-10 w-10" />
            </button>
            {isOpen && (
              <span className="flex min-w-0 flex-col" title="Ultimate Music Studio (UMS)">
                <span className="text-[13px] font-bold leading-[1.15] text-zinc-900 dark:text-white">Ultimate Music Studio</span>
                <span className="flex flex-wrap gap-x-1.5 text-[10px] font-medium leading-4 text-zinc-500 dark:text-zinc-400"><span>v{__APP_VERSION__}</span>{portable && <span>{t('portableEdition')}</span>}</span>
              </span>
            )}
          </div>
          {onToggle && (
            <button type="button" onClick={onToggle} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-black dark:text-zinc-400 dark:hover:bg-white/10 dark:hover:text-white" title={isOpen ? t('collapseSidebar') : t('expandSidebar')}>
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                {isOpen ? <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /> : <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />}
              </svg>
            </button>
          )}
        </div>

        <nav className="flex min-h-0 w-full flex-1 flex-col gap-2 overflow-y-auto px-3">
          <NavItem icon={<Disc size={20} />} label={t('create')} active={activeView === 'create'} onClick={() => onNavigate('create')} isExpanded={isOpen} />
          <NavItem icon={<Library size={20} />} label={t('library')} active={activeView === 'library'} onClick={() => onNavigate('library')} isExpanded={isOpen} />
          <NavItem icon={<Search size={20} />} label={t('search')} active={activeView === 'search'} onClick={() => onNavigate('search')} isExpanded={isOpen} />
          <NavItem icon={<Layers size={20} />} label={t('adaptersNav')} active={activeView === 'adapters'} onClick={() => onNavigate('adapters')} isExpanded={isOpen} />
          <NavItem icon={<Mic size={20} />} label={voicesPageStrings[language].nav} active={activeView === 'voices'} onClick={() => onNavigate('voices')} isExpanded={isOpen} />
          <NavItem icon={<SlidersHorizontal size={20} />} label={t('studioTools')} active={activeView === 'tools'} onClick={() => onNavigate('tools')} isExpanded={isOpen} />
          {onOpenEngines && <NavItem icon={<Cpu size={20} />} label={enginePageStrings[language][0]} shortLabel={modelPageLabels[language].shortNav} active={updateShown}
            onClick={!pendingCatalogue && updates > 0 && onOpenUpdates ? onOpenUpdates : onOpenEngines} isExpanded={isOpen} badge={updates} badgeLabel={sidebarBadgeStrings[language].updates(updates)} />}
          <NavItem icon={<Newspaper size={20} />} label={t('news')} active={activeView === 'news'} onClick={() => onNavigate('news')} isExpanded={isOpen}
            badge={unseenNews} badgeLabel={sidebarBadgeStrings[language].news(unseenNews)} />
          {onToggleJournal && <NavItem icon={<ScrollText size={20} />} label={t('journal')} active={journalOpen && !updateShown} opens={journalOpen} onClick={onToggleJournal} isExpanded={isOpen} />}

          <div className="mt-auto flex flex-col gap-2">
            {/* the files panel docks its chip here */}
            <div id="dock-slot" className="flex flex-col" />
            {/* the player's extras, also when no song is loaded and the player bar is away */}
            <div className={isOpen ? 'flex flex-col gap-1' : 'flex flex-col gap-2'}>
              <PlayerExtraButtons layout={isOpen ? 'list' : 'rail'} />
            </div>
            <ResourceMonitor isOpen={isOpen} />
            <SystemWidget isOpen={isOpen} musicEngine={musicEngine} pairBadge={pairBadge} />
            <button type="button" onClick={onToggleTheme} className={`flex w-full items-center gap-3 rounded-xl text-zinc-500 transition-all duration-200 hover:bg-zinc-100 hover:text-black dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-white ${isOpen ? 'justify-start px-3 py-2.5' : 'aspect-square justify-center'}`} title={theme === 'dark' ? t('lightMode') : t('darkMode')}>
              <span className="shrink-0">{theme === 'dark' ? <Sun size={20} /> : <Moon size={20} />}</span>
              {isOpen && <span className="truncate text-sm font-medium">{theme === 'dark' ? t('lightMode') : t('darkMode')}</span>}
            </button>

              <button type="button" onClick={onOpenSettings} className={`flex w-full items-center gap-3 rounded-xl text-zinc-500 transition-all duration-200 hover:bg-zinc-100 hover:text-black dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-white ${isOpen ? 'justify-start px-3 py-2.5' : 'aspect-square justify-center'}`} title={`${shownName} - ${t('settings')}`}>
                <span className="flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/20 bg-linear-to-br from-pink-500 to-purple-600 text-xs font-bold text-white">{shownName.charAt(0).toUpperCase()}</span>
                {isOpen && <span className="min-w-0 flex-1 truncate text-left text-sm font-medium">{shownName}</span>}
              </button>
          </div>
        </nav>
      </aside>
    </>
  );
};

interface NavItemProps {
  icon: React.ReactNode;
  label: string;
  active?: boolean;
  onClick: () => void;
  isExpanded?: boolean;
  /** For an item that opens a panel rather than a page: whether it is open. */
  opens?: boolean;
  /** What waits there: updates to download, news not read yet. */
  badge?: number;
  badgeLabel?: string;
  shortLabel?: string;
}

const NavItem: React.FC<NavItemProps> = ({ icon, label, shortLabel, active, onClick, isExpanded, opens, badge, badgeLabel }) => {
  const space = React.useRef<HTMLSpanElement>(null);
  const measure = React.useRef<HTMLSpanElement>(null);
  const [useShortLabel, setUseShortLabel] = React.useState(false);
  React.useLayoutEffect(() => {
    const available = space.current;
    const fullLabel = measure.current;
    if (!shortLabel || !available || !fullLabel) return;
    const fit = () => setUseShortLabel(fullLabel.getBoundingClientRect().width > available.getBoundingClientRect().width);
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(fit);
    observer.observe(available);
    observer.observe(fullLabel);
    return () => observer.disconnect();
  }, [isExpanded, label, shortLabel]);

  return (
    <button type="button" onClick={onClick} aria-expanded={opens} aria-current={active && opens === undefined ? 'page' : undefined} aria-label={badge ? `${label} · ${badgeLabel ?? badge}` : shortLabel ? label : undefined} className={`group relative flex w-full shrink-0 items-center ${shortLabel ? 'gap-1.5' : 'gap-3'} overflow-hidden rounded-xl transition-all duration-200 ${isExpanded ? 'justify-start px-3 py-1.5' : 'aspect-square justify-center'} ${active ? 'bg-zinc-100 text-black dark:bg-white/10 dark:text-white' : 'text-zinc-500 hover:bg-zinc-100 hover:text-black dark:hover:bg-white/5 dark:hover:text-white'}`} title={label}>
      {active && <span className="absolute left-0 top-1/2 h-8 w-1 -translate-y-1/2 rounded-r-full bg-pink-500" />}
      <span className="relative shrink-0">
        {icon}
        {Boolean(badge) && !isExpanded && <span aria-hidden className="absolute -right-1.5 -top-1.5 grid min-w-4 place-items-center rounded-full bg-pink-600 px-1 text-[10px] leading-4 font-bold text-white">{badge! > 9 ? '9+' : badge}</span>}
      </span>
      {isExpanded && <span ref={space} className={`relative min-w-0 flex-1 text-left text-sm font-medium ${shortLabel ? 'whitespace-nowrap' : 'truncate'}`}>
        {shortLabel && <span ref={measure} aria-hidden className="invisible absolute w-max whitespace-nowrap">{label}</span>}
        {useShortLabel ? shortLabel : label}
      </span>}
      {Boolean(badge) && isExpanded && <span aria-hidden className="shrink-0 rounded-full bg-pink-600 px-1.5 text-[11px] leading-5 font-bold text-white">+{badge! > 99 ? '99' : badge}</span>}
    </button>
  );
};
