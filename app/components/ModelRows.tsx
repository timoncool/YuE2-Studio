import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { engineCardText } from '../i18n/engineCards';
import { modelPageLabels } from '../i18n/enginePage';
import { musicSourceStrings } from '../i18n/musicSource';
import type { CatalogueModel } from '../services/studioQueries';
import { AudioCppModelInstall } from './HeartMuLaControls';
import { CatalogBadge } from './kit/Catalog';
import { managedRecipe, type RecipeEngine } from '../services/musicRecipes';

export type ModelVariant = {
  engine: RecipeEngine;
  engineName: string;
  catalogue: string;
  model: CatalogueModel & { description?: string };
  familyId?: string;
  title: string;
  quant: string;
  unsupported: boolean;
  inUse: boolean;
  installPath?: string;
  setPendingInstalls: Dispatch<SetStateAction<number>>;
};

export function modelInstallPath(engine: ModelVariant['engine'], path?: string | null) {
  if (managedRecipe(engine) && path === `/v1/music/recipes/${engine}/install`) return path;
  if (engine === 'audio.cpp' && path === '/v1/music/audio-cpp/models/install') return path;
  if (engine === 'hotstep' && path && /^\/v1\/music\/native\/hotstep\/(?:[a-z0-9_-]+\/)?install$/.test(path)) return path;
}

export function ModelRow({ engine, title, description, status, children }: {
  engine: string; title: string; description?: string; status?: ReactNode; children?: ReactNode;
}) {
  return (
    <li data-engine={engine} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium text-zinc-900 dark:text-white">{title}</span>
          {status}
        </div>
        {description && <p className="text-xs text-zinc-500 dark:text-zinc-400">{description}</p>}
      </div>
      {children}
    </li>
  );
}

export function CatalogueModelRow({ variant, onChanged, offline }: {
  variant: ModelVariant; onChanged: () => void; offline: boolean;
}) {
  const { language } = useI18n();
  const text = engineCardText[language];
  const labels = modelPageLabels[language];
  const source = musicSourceStrings[language];
  const hints: Record<string, string> = { ...source.hintModels, yue2: source.hintYue, ace_step: source.hintAce, minimax_music3: source.hintMiniMax };
  const { model, familyId, engine, engineName, title, quant, catalogue, installPath, unsupported, inUse, setPendingInstalls } = variant;
  const description = [model.description || hints[model.id] || (familyId && hints[familyId]), quant].filter(Boolean).join(' · ');
  const downloaded = model.ready && !model.installing;
  return (
    <ModelRow engine={engine} title={title} description={description} status={<>
      <CatalogBadge tone="muted">{engineName}</CatalogBadge>
      {model.status === 'experimental' && <CatalogBadge tone="muted">{labels.experimental}</CatalogBadge>}
      {unsupported && <CatalogBadge tone="muted">{labels.unsupported}</CatalogBadge>}
      {inUse && <CatalogBadge tone="accent">{text.inUse}</CatalogBadge>}
    </>}>
      <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
        {downloaded && <CheckCircle2 size={14} aria-hidden />}
        {installPath && !unsupported ? (
          <AudioCppModelInstall secondary compact model={model.id} bytes={model.missing_bytes ?? 0} language={language}
            onInstalled={onChanged} offline={offline} windowRow={{ model, setPendingInstalls, downloadedLabel: text.downloaded }}
            target={{ catalogue, installPath, label: title }} />
        ) : downloaded ? text.downloaded : !unsupported && (
          <CatalogBadge tone="muted">{labels.unsupported}</CatalogBadge>
        )}
      </div>
    </ModelRow>
  );
}
