import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChoiceTabs } from './DevicePicker';
import { BarChart3, Bell, Boxes, Bug, Cloud, Gauge, FolderOpen, Headphones, Image as ImageIcon, Info, Monitor, Plug, User as UserIcon, X } from 'lucide-react';
import { SiGithub } from '@icons-pack/react-simple-icons';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../context/I18nContext';
import { studioAdditions } from '../i18n/studioAdditions';
import { LANGUAGE_NAMES, type Language } from '../i18n/translations';
import { ProviderSettings } from './ProviderSettings';
import { Select } from './kit/Select';
import { ErrorNote, FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { Notice } from './kit/Notice';
import { EngineSettings } from './EngineSettings';
import { EnginesAndUpdates, type ModelsPageHandle } from './EnginesAndUpdates';
import { engineCardText } from '../i18n/engineCards';
import { SetupGate, type SetupSelection } from './SetupGate';
import { CoverTemplateSettings } from './CoverTemplateSettings';
import { AgentPanel } from './AgentPanel';
import { FileTagSettings } from './FileTagSettings';
import { supportsWindowsSongNotifications } from '../services/songNotifications';
import { NotificationSettings } from './NotificationSettings';
import { MusicLocationSettings } from './MusicLocationSettings';
import { RuntimeSettings } from './RuntimeSettings';
import { Switch } from './kit/Switch';
import { immersiveVisualizer, onImmersiveVisualizer, setImmersiveVisualizer } from '../services/visualizerState';
import { persistentLibraryStrings, setPersistentFiltersEnabled, usePersistentFilters } from '../services/libraryBrowsePreferences';
import { HubSettings } from './HubSettings';
import { STUDIO_REPO_URL, STUDIO_SITE_URL, type ReportFacts } from '../services/issueReport';
import { ProblemReportDialog } from './ProblemReportDialog';
import { ABOUT_HEADING, ABOUT_LINK, AuthorLinks } from './AuthorLinks';
import { FIELD_HINT_TEXT } from './kit/FieldLabel';
import { Hint } from './kit/Hint';
import { LINK_CHOICE_TITLE } from './kit/LinkChoice';
import { SupportAuthor } from './SupportAuthor';
import { useSetupStatus, useStudioHealth } from '../services/studioQueries';
import { onSidebarExtras, setSidebarExtras, sidebarExtras, type SidebarExtras } from '../services/playerPanels';
import { djStrings } from '../i18n/dj';
import { ruFixSettings } from '../i18n/ruFixSettings';
import { pageZoom, setUiScale, storedUiScale, UI_SCALE_EVENT, UI_SCALE_MAX, UI_SCALE_MIN, UI_SCALE_STEP } from '../services/uiScale';

/**
 * Settings.
 *
 * This began as one long scroll of unrelated panels, where finding the engine
 * flags meant scrolling past the display name and the language picker. It is a
 * two-pane dialog now: sections on the left, one at a time on the right,
 * grouped by what a setting actually governs - what runs on this machine, what
 * runs in the cloud, the two optional extras, and the interface.
 */

/// The assistant and the karaoke recogniser are not sections of their own: they
/// are set up where they are installed, on the models page. Having both was one
/// capability drawn twice, and the two drawings disagreed.
const sectionIds = ['account', 'models', 'engines', 'engine', 'cloud', 'agent', 'covers', 'interface', 'privacy', 'notifications', 'runtime', 'music', 'about'] as const;
type SectionId = typeof sectionIds[number];

export function isSettingsTarget(value: unknown): value is string {
  return typeof value === 'string' && (value.split(':', 1)[0] !== 'notifications' || supportsWindowsSongNotifications()) && sectionIds.some(id => id === value.split(':', 1)[0]);
}

const INPUT =
  'w-full rounded-lg border-2 border-zinc-300 bg-white px-4 py-2.5 text-sm font-medium text-zinc-900 outline-hidden focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-white';

const settingsCorrupt: Record<Language | 'sl', { message: string; backup: string }> = {
  de: { message: 'Die Einstellungsdatei ist beschädigt. Das Studio verwendet die eingebauten Einstellungen und kann Änderungen nicht in der Datei speichern.', backup: 'Sicherungskopie:' },
  en: { message: 'The settings file is corrupt. The studio is using built-in settings and cannot save changes to the file.', backup: 'Backup:' },
  sl: { message: 'Datoteka z nastavitvami je poškodovana. Studio uporablja vgrajene nastavitve in sprememb ne more shraniti v datoteko.', backup: 'Varnostna kopija:' },
  ru: { message: 'Файл настроек повреждён. Студия использует встроенные настройки и не может сохранить изменения в файл.', backup: 'Резервная копия:' },
  zh: { message: '设置文件已损坏。工作室正在使用内置设置，无法将更改保存到文件。', backup: '备份：' },
  ja: { message: '設定ファイルが破損しています。スタジオは組み込みの設定で動作しており、変更をファイルに保存できません。', backup: 'バックアップ：' },
  ko: { message: '설정 파일이 손상되었습니다. 스튜디오는 기본 제공 설정을 사용 중이며 변경 사항을 파일에 저장할 수 없습니다.', backup: '백업:' },
  pt: { message: 'O ficheiro de definições está danificado. O estúdio está a usar as definições incorporadas e não pode guardar alterações no ficheiro.', backup: 'Cópia de segurança:' },
  hu: { message: 'A beállításfájl sérült. A stúdió a beépített beállításokat használja, és nem tudja a módosításokat a fájlba menteni.', backup: 'Biztonsági másolat:' },
};

interface SettingsModalProps {
  isOpen: boolean;
  target: string;
  onNavigate: (section: SectionId) => void;
  onClose: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ isOpen, target, onNavigate, onClose, theme, onToggleTheme }) => {
  const { user, setDisplayName } = useAuth();
  const { t, language, setLanguage } = useI18n();
  const persistentFilters = usePersistentFilters();
  const [immersive, setImmersive] = useState(immersiveVisualizer);
  useEffect(() => onImmersiveVisualizer(setImmersive), []);
  const [requested, focus] = target.split(':');
  // engines live in the models section now; their old addresses still lead there
  const section = requested === 'engines' ? 'models' : requested;
  const sidebarList = useRef<HTMLDivElement>(null);
  const chipRow = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const sidebar = sidebarList.current;
    const chips = chipRow.current;
    if (!isOpen || !sidebar || !chips) return;

    const revealCurrent = () => {
      for (const container of [sidebar, chips]) {
        const vertical = container === sidebar;
        const bounds = container.getBoundingClientRect();
        const size = vertical ? bounds.height : bounds.width;
        if (!size) continue;
        const button = container.querySelector('button[aria-current="page"]');
        if (!button) continue;
        const item = button.getBoundingClientRect();
        const start = vertical ? item.top - bounds.top : item.left - bounds.left;
        const endOverflow = start + (vertical ? item.height : item.width) - size;
        // Leave a fully visible button or one spanning the whole viewport in place.
        if (start * endOverflow <= 0) continue;
        const delta = (Math.abs(start) < Math.abs(endOverflow) ? start : endOverflow) / pageZoom();
        if (vertical) container.scrollTop += delta;
        else container.scrollLeft += delta;
      }
    };
    revealCurrent();
    window.addEventListener('resize', revealCurrent);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(revealCurrent) : null;
    observer?.observe(sidebar);
    observer?.observe(chips);
    return () => {
      window.removeEventListener('resize', revealCurrent);
      observer?.disconnect();
    };
  }, [isOpen, section, language]);
  const sectionText = engineCardText[language].sections;
  const [modelsVisited, setModelsVisited] = useState(false);
  const modelSelection = useRef<SetupSelection>(null);
  const modelsPage = useRef<ModelsPageHandle>(null);
  const [savingModels, setSavingModels] = useState(false);
  useLayoutEffect(() => {
    if (isOpen) window.dispatchEvent(new Event('yue:settings-opened'));
  }, [isOpen]);
  useEffect(() => {
    if (!isOpen) setModelsVisited(false);
    else if (section === 'models') setModelsVisited(true);
  }, [isOpen, section]);
  const reportFacts = useSetupStatus<ReportFacts>().data;
  const settingsProblem = useStudioHealth(isOpen).data?.settings_error;
  const corruptText = settingsCorrupt[language];
  const [reporting, setReporting] = useState(false);
  const [showLangInfo, setShowLangInfo] = useState(false);
  const langInfoRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showLangInfo) return;
    const handleClick = (event: MouseEvent) => {
      if (langInfoRef.current && !langInfoRef.current.contains(event.target as Node)) setShowLangInfo(false);
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [showLangInfo]);

  useEffect(() => {
    if (!isOpen) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || savingModels) return;
      // a confirmation opened over the settings takes this Escape for itself
      if (document.querySelectorAll('[aria-modal="true"], [role="alertdialog"]').length > 1) return;
      onClose();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [isOpen, savingModels, onClose]);

  if (!isOpen) return null;

  const sections: Array<{ id: SectionId; label: string; hint: string; icon: React.ReactNode }> = [
    { id: 'account', label: t('account'), hint: t('accountSectionHint'), icon: <UserIcon size={16} /> },
    { id: 'models', label: sectionText.models, hint: sectionText.modelsHint, icon: <Boxes size={16} /> },
    { id: 'engine', label: sectionText.engine, hint: sectionText.engineHint, icon: <Gauge size={16} /> },
    { id: 'cloud', label: sectionText.cloud, hint: sectionText.cloudHint, icon: <Cloud size={16} /> },
    { id: 'agent', label: t('agentSection'), hint: t('agentSectionHint'), icon: <Plug size={16} /> },
    { id: 'covers', label: t('coversSection'), hint: t('coversSectionHint'), icon: <ImageIcon size={16} /> },
    { id: 'interface', label: t('appearance'), hint: t('interfaceSectionHint'), icon: <Monitor size={16} /> },
    { id: 'privacy', label: t('privacySection'), hint: t('privacySectionHint'), icon: <BarChart3 size={16} /> },
    ...(supportsWindowsSongNotifications() ? [{ id: 'notifications' as const, label: t('shellNotificationsSection'), hint: t('shellNotificationsSectionHint'), icon: <Bell size={16} /> }] : []),
    { id: 'runtime', label: t('shellRuntimeSection'), hint: t('shellRuntimeSectionHint'), icon: <Headphones size={16} /> },
    { id: 'music', label: t('musicLocationTitle'), hint: t('musicLocationSectionHint'), icon: <FolderOpen size={16} /> },
    { id: 'about', label: t('about'), hint: t('aboutSectionHint'), icon: <Info size={16} /> },
  ];

  const active = sections.find((entry) => entry.id === section) ?? sections[0];
  const close = () => {
    if (!savingModels) onClose();
  };
  const done = async () => {
    if (savingModels) return;
    setSavingModels(true);
    try {
      if (!modelSelection.current || await modelSelection.current.saveSelection()) onClose();
      else {
        modelsPage.current?.showModels();
        onNavigate('models');
      }
    } finally {
      setSavingModels(false);
    }
  };

  return (
    <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/50 p-4" onClick={close}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-page-title"
        className="flex h-[calc(var(--vh)*85)] w-full max-w-4xl overflow-hidden rounded-2xl bg-white shadow-2xl dark:bg-zinc-900"
        onClick={(event) => event.stopPropagation()}
      >
        <nav className="hidden min-h-0 w-60 shrink-0 flex-col overflow-hidden border-r border-zinc-200 bg-zinc-50 p-3 dark:border-white/5 dark:bg-black/20 sm:flex">
          <h2 id="settings-nav-title" className="shrink-0 px-2 pb-3 pt-2 text-lg font-bold text-zinc-900 dark:text-white">{t('settings')}</h2>
          <div ref={sidebarList} role="group" aria-labelledby="settings-nav-title" tabIndex={0} className="min-h-0 flex-1 space-y-1 overflow-y-auto">
            {sections.map((entry) => (
              <button
                key={entry.id}
                type="button"
                aria-current={section === entry.id ? 'page' : undefined}
                onClick={() => onNavigate(entry.id)}
                className={`flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                  section === entry.id
                    ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-white'
                    : 'text-zinc-600 hover:bg-zinc-200/60 dark:text-zinc-400 dark:hover:bg-white/5'
                }`}
              >
                <span className="mt-0.5 shrink-0">{entry.icon}</span>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold">{entry.label}</span>
                  <span className="block truncate text-[11px] text-zinc-500 dark:text-zinc-400">{entry.hint}</span>
                </span>
              </button>
            ))}
          </div>
        </nav>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center justify-between border-b border-zinc-200 px-6 py-4 dark:border-white/5">
            <div className="min-w-0">
              <h3 id="settings-page-title" className="truncate text-lg font-bold text-zinc-900 dark:text-white">{active.label}</h3>
              <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">{active.hint}</p>
            </div>
            <button aria-label={t('close')} onClick={close} disabled={savingModels} className="rounded-full p-2 transition-colors hover:bg-zinc-100 dark:hover:bg-white/5">
              <X size={20} className="text-zinc-500" />
            </button>
          </div>

          {/* On a narrow window the sections become a row of chips. */}
          <div ref={chipRow} className="flex gap-1 overflow-x-auto border-b border-zinc-200 px-3 py-2 dark:border-white/5 sm:hidden">
            {sections.map((entry) => (
              <button
                key={entry.id}
                type="button"
                aria-current={section === entry.id ? 'page' : undefined}
                onClick={() => onNavigate(entry.id)}
                className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold ${section === entry.id ? 'bg-zinc-900 text-white dark:bg-white dark:text-black' : 'bg-zinc-100 text-zinc-600 dark:bg-white/5 dark:text-zinc-300'}`}
              >
                {entry.label}
              </button>
            ))}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-6">
            {settingsProblem?.code === 'settings_corrupt' && (
              <ErrorNote compact
                text={settingsProblem.backup_path ? `${corruptText.message} ${corruptText.backup} ${settingsProblem.backup_path}` : corruptText.message}
                detail={[settingsProblem.error, settingsProblem.backup_error].filter(Boolean).join('\n')} />
            )}
            {section === 'account' && (
              <div className="max-w-lg space-y-2">
                <label className="text-sm text-zinc-500 dark:text-zinc-400">{t('username')}</label>
                <input defaultValue={user.username} placeholder={ruFixSettings[language].defaultLocalDisplayName} onBlur={(event) => setDisplayName(event.target.value)} className={INPUT} />
                <p className="text-xs text-zinc-400">{t('displayNameHint')}</p>
              </div>
            )}

            {section === 'covers' && <CoverTemplateSettings />}
            {(section === 'models' || modelsVisited) && (
              <div className="mx-auto max-w-2xl" hidden={section !== 'models'}>
                <SetupGate mode="settings" focus={focus} selectionRef={modelSelection}
                  renderSettings={parts => <EnginesAndUpdates ref={modelsPage} focus={section === 'models' && focus ? target : undefined} {...parts} />} />
              </div>
            )}
            {section === 'engine' && <EngineSettings />}
            {section === 'cloud' && <ProviderSettings />}
            {section === 'agent' && <AgentPanel />}
            {section === 'privacy' && <div className="space-y-8"><HubSettings /><FileTagSettings /></div>}
            {section === 'notifications' && <NotificationSettings />}
            {section === 'runtime' && <RuntimeSettings />}
            {section === 'music' && <MusicLocationSettings />}

            {section === 'interface' && (
              <div className="max-w-lg space-y-6">
                <div className="space-y-3">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-zinc-900 dark:text-white">{t('language')}</span>
                    <div className="relative" ref={langInfoRef}>
                      <button
                        onClick={() => setShowLangInfo(!showLangInfo)}
                        className="rounded-full p-1 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-600 dark:hover:bg-white/10 dark:hover:text-zinc-300"
                      >
                        <Info size={14} />
                      </button>
                      {showLangInfo && (
                        <div className="absolute left-0 top-8 z-10 w-64 rounded-xl border border-zinc-200 bg-white p-3 shadow-xl dark:border-zinc-700 dark:bg-zinc-800">
                          <p className="mb-2 text-xs text-zinc-500 dark:text-zinc-400">{t('localizedBy')}</p>
                          <div className="flex flex-wrap gap-1.5">
                            <a href="https://x.com/bdsqlsz" target="_blank" rel="noopener noreferrer" className="rounded-lg bg-black px-2.5 py-1.5 text-xs font-medium text-white dark:bg-white dark:text-black">@bdsqlsz</a>
                            <a href="https://space.bilibili.com/219296" target="_blank" rel="noopener noreferrer" className="rounded-lg bg-[#00A1D6] px-2.5 py-1.5 text-xs font-medium text-white">青龙圣者</a>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                  <Select<Language> label={t('language')} value={language} onChange={setLanguage} inputClassName={INPUT}
                    options={(Object.entries(LANGUAGE_NAMES) as [Language, string][]).map(([code, name]) => ({ value: code, label: name }))} />
                </div>

                <div className="space-y-3">
                  <span className="text-sm font-semibold text-zinc-900 dark:text-white">{t('appearance')}</span>
                  <ChoiceTabs<'light' | 'dark'> columns={2} value={theme === 'dark' ? 'dark' : 'light'}
                    onChange={next => { if (next !== theme) onToggleTheme(); }}
                    options={[{ id: 'light', label: t('light') }, { id: 'dark', label: t('dark') }]} />
                </div>

                <Switch checked={persistentFilters} onChange={setPersistentFiltersEnabled} label={persistentLibraryStrings[language].label} hint={persistentLibraryStrings[language].hint} />

                <Switch checked={immersive} onChange={setImmersiveVisualizer} label={studioAdditions[language].fullVisualizer} />

                <UiScaleSetting />

                <SidebarExtrasSetting />

                <CloseToTraySetting />

                <NetworkAccessSetting />
              </div>
            )}

            {section === 'about' && (
              <div className="space-y-4 text-sm text-zinc-600 dark:text-zinc-400">
                <div className="max-w-xl space-y-0.5">
                  <p className={LINK_CHOICE_TITLE + " text-zinc-900 dark:text-white"}>Ultimate Music Studio · {t('version')} {__APP_VERSION__}</p>
                  <p className="text-xs">{t('localAIMusicGenerator')}</p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button type="button" onClick={() => setReporting(true)} className={ABOUT_LINK}><Bug size={14} aria-hidden="true" />{t('problemTitle')}</button>
                    <a href={STUDIO_REPO_URL} target="_blank" rel="noopener noreferrer" className={ABOUT_LINK}><SiGithub size={14} aria-hidden="true" />GitHub</a>
                    <a href="https://acemusic.ai" target="_blank" rel="noopener noreferrer" className={ABOUT_LINK}>ACE Music</a>
                    {reporting && <ProblemReportDialog facts={reportFacts} onClose={() => setReporting(false)} />}
                  </div>
                </div>

                <section aria-labelledby="about-author" className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-700/50">
                  <div className="flex items-baseline gap-2 whitespace-nowrap">
                    <h4 id="about-author" className={ABOUT_HEADING}>{t('aboutAuthor')}</h4>
                    <p className={LINK_CHOICE_TITLE + " text-zinc-900 dark:text-white"}>Nerual Dreming</p>
                  </div>
                  <p className={"max-w-xl " + FIELD_HINT_TEXT}>{t('aboutAuthorLede')}</p>
                  <AuthorLinks />
                </section>

                <section aria-labelledby="about-support" className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-700/50">
                  <h4 id="about-support" className={ABOUT_HEADING}>{t('supportTheAuthor')}</h4>
                  <SupportAuthor donatePage={`${STUDIO_SITE_URL}donate.html`} />
                </section>
              </div>
            )}
          </div>

          <div className="flex justify-end border-t border-zinc-200 px-6 py-4 dark:border-white/5">
            <button onClick={() => void done()} disabled={savingModels} className="rounded-lg bg-zinc-900 px-6 py-2 font-semibold text-white transition-colors hover:bg-zinc-800 dark:bg-white dark:text-black dark:hover:bg-zinc-200">
              {t('done')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

/** Which of the player's extras the sidebar keeps: the player bar has them all. */
/** How large the whole interface is drawn; Ctrl with plus, minus and nought changes the same setting. */
const UiScaleSetting: React.FC = () => {
  const { t } = useI18n();
  const [scale, setScale] = React.useState(storedUiScale);
  const [error, setError] = React.useState<Failure | null>(null);
  React.useEffect(() => {
    const onScale = (event: Event) => setScale((event as CustomEvent<number>).detail);
    window.addEventListener(UI_SCALE_EVENT, onScale);
    return () => window.removeEventListener(UI_SCALE_EVENT, onScale);
  }, []);
  const change = (next: number) => {
    setError(null);
    setScale(next);
    setUiScale(next).catch((problem) => setError(failureOf('uiScale', problem)));
  };
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between">
        <span className="text-sm font-semibold text-zinc-900 dark:text-white">{t('uiScale')}</span>
        <span className="text-sm tabular-nums text-zinc-700 dark:text-zinc-200">{scale} %</span>
      </div>
      <input
        type="range"
        min={UI_SCALE_MIN}
        max={UI_SCALE_MAX}
        step={UI_SCALE_STEP}
        value={scale}
        onChange={(event) => change(Number(event.target.value))}
        aria-label={t('uiScale')}
        className="w-full accent-pink-500"
      />
      <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('uiScaleHint')}</p>
      {error && <FailureNote compact failure={error} onClose={() => setError(null)} />}
    </div>
  );
};

const SidebarExtrasSetting: React.FC = () => {
  const { t, language } = useI18n();
  const [extras, setExtras] = React.useState(sidebarExtras);
  React.useEffect(() => onSidebarExtras(setExtras), []);
  const row = (key: keyof SidebarExtras, label: string) => (
    <label key={key} className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-200">
      <input type="checkbox" checked={extras[key]} onChange={(event) => setSidebarExtras({ [key]: event.target.checked })} className="accent-pink-500" />
      {label}
    </label>
  );
  return (
    <div className="space-y-2">
      <span className="text-sm font-semibold text-zinc-900 dark:text-white">{t('sidebarExtras')}</span>
      <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('sidebarExtrasHint')}</p>
      {row('winamp', t('winampTitle'))}
      {row('equalizer', t('eqTitle'))}
      {row('visualizer', t('vizTitle'))}
      {row('dj', djStrings[language].mode)}
    </div>
  );
};

type ShellInvoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

/**
 * Whether closing the window keeps the studio running in the system tray. The desktop shell keeps the choice and owns
 * the tray icon, so there is nothing to show in a browser. A change the shell could not make is shown, not kept.
 */
const CloseToTraySetting: React.FC = () => {
  const { t } = useI18n();
  const invoke = (window as unknown as { __TAURI__?: { core?: { invoke?: ShellInvoke } } }).__TAURI__?.core?.invoke;
  const [enabled, setEnabled] = React.useState<boolean | null>(null);
  const [error, setError] = React.useState<Failure | null>(null);
  React.useEffect(() => {
    invoke?.('close_to_tray')
      .then((saved) => setEnabled(saved === true))
      .catch((reason: unknown) => setError(failureOf('closeToTray', reason)));
  }, [invoke]);
  if (!invoke) return null;
  const change = (next: boolean) => {
    setError(null);
    invoke('set_close_to_tray', { enabled: next })
      .then((saved) => setEnabled(saved === true))
      .catch((reason: unknown) => setError(failureOf('closeToTray', reason)));
  };
  return (
    <div className="space-y-2">
      <label className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-white">
        <input type="checkbox" checked={enabled === true} disabled={enabled === null} onChange={(event) => change(event.target.checked)} className="accent-pink-500" />
        {t('shellCloseToTray')}
      </label>
      <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('shellCloseToTrayHint')}</p>
      {error && <FailureNote compact failure={error} onClose={() => setError(null)} />}
    </div>
  );
};

interface NetworkStatus {
  enabled: boolean;
  key: string | null;
  listening: boolean;
  addresses: string[];
  port: number;
}

/**
 * The studio from another computer's browser: off by default, on with a key.
 * The address is bound when the studio starts, so a change asks for a restart.
 */
const NetworkAccessSetting: React.FC = () => {
  const { t } = useI18n();
  const [status, setStatus] = React.useState<NetworkStatus | null>(null);
  const [error, setError] = React.useState<Failure | null>(null);
  React.useEffect(() => {
    void fetch('/v1/network').then(response => (response.ok ? response.json() : null)).then(setStatus).catch(() => undefined);
  }, []);
  const change = async (body: { enabled?: boolean; new_key?: boolean }) => {
    setError(null);
    try {
      const response = await fetch('/v1/network', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const answer = await response.json().catch(() => null);
      if (!response.ok) throw new Error(answer?.error || `HTTP ${response.status}`);
      setStatus(answer);
    } catch (reason) {
      setError(failureOf('networkAccess', reason));
    }
  };
  // the key comes only to the studio's own computer, where the setting is changed
  if (!status || status.key === null) return null;
  const links = status.key ? status.addresses.map(address => `http://${address}:${status.port}/?key=${status.key}`) : [];
  const restart = status.enabled !== status.listening;
  return (
    <div className="space-y-2">
      <label className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-white">
        <input type="checkbox" checked={status.enabled} onChange={event => void change({ enabled: event.target.checked })} className="accent-pink-500" />
        {t('networkAccess')}
      </label>
      <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('networkAccessHint')}{' '}<Hint text={t('networkAccessHintMore')} /></p>
      {restart && <Notice variant="plain" role={null} text={t('networkAccessRestart')} />}
      {status.enabled && status.key && (
        <div className="space-y-1.5 rounded-lg border border-zinc-200 p-2 text-xs dark:border-white/10">
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-zinc-500">{t('networkAccessKey')}</span>
            <code className="min-w-0 flex-1 truncate font-mono text-zinc-800 dark:text-zinc-100">{status.key}</code>
            <button type="button" onClick={() => void change({ new_key: true })} className="shrink-0 rounded-md border border-zinc-200 px-2 py-0.5 hover:border-pink-400 hover:text-pink-600 dark:border-white/10">{t('networkAccessNewKey')}</button>
          </div>
          {links.map(link => (
            <div key={link} className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate font-mono text-zinc-600 dark:text-zinc-300">{link}</code>
              <button type="button" onClick={() => void navigator.clipboard.writeText(link)} className="shrink-0 rounded-md border border-zinc-200 px-2 py-0.5 hover:border-pink-400 hover:text-pink-600 dark:border-white/10">{t('copy')}</button>
            </div>
          ))}
          <p className="text-zinc-500">{t('networkAccessInternet')}</p>
        </div>
      )}
      {error && <FailureNote compact failure={error} onClose={() => setError(null)} />}
    </div>
  );
};
