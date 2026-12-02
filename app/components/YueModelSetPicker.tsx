import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { apiUrl } from '../services/apiBase';
import type { ModelComponent } from '../services/modelCatalog';
import { useStudioConnection } from '../services/studioQueries';
import type { NativeProfile } from '../services/nativeMusicProfiles';
import { NativeModelSetPicker } from './NativeModelSetPicker';
import { ConfirmDialog } from './ConfirmDialog';
import { useI18n } from '../context/I18nContext';
import { nativeModelSetStrings } from '../i18n/nativeModelSet';

/**
 * YuE2's sets in the same quality card ACE-Step and MiniMax use: the studio's setup holds them (its catalogue, what
 * is on disk, the running download), and a set becomes the studio's once its files are all there.
 */

type CatalogProfile = { id: string; label: string; labels?: Record<string, string>; vram_gb?: number; advanced?: boolean; components: string[]; total_bytes: number };
type Catalog = { recommended_profile_id?: string; profiles: CatalogProfile[]; components?: Pick<ModelComponent, 'id' | 'filename' | 'partial_bytes'>[] };
type Status = {
  ready: boolean;
  selected_profile_id?: string | null;
  selected_component_ids?: string[] | null;
  installed_components?: string[];
  components?: { id: string; bytes: number }[];
  active?: { profile_id: string | null; status: string } | null;
  hardware?: { recommended?: string };
};
type Selection = { profile_id: string } | { component_ids: string[] };

async function read<T>(path: string): Promise<T> {
  const response = await fetch(apiUrl(path));
  if (!response.ok) throw new Error(await responseError(response));
  return (await response.json().catch(() => { throw new Error(`HTTP ${response.status}`); })) as T;
}

async function responseError(response: Response): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error ?? `HTTP ${response.status}`;
}

export type YueActiveDownload = { profileId: string | null; controls: React.ReactNode };

/** `manage` adds deleting a set and a half-finished download, for Settings; the create form only chooses. */
export function YueModelSetPicker({ onChanged, manage = false, connectionShownByParent = false, revision, activeDownload }: {
  onChanged: () => void;
  manage?: boolean;
  revision?: string;
  connectionShownByParent?: boolean;
  activeDownload?: YueActiveDownload;
}) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const wanted = useRef<Selection | null>(null);
  const selectionQueue = useRef(Promise.resolve());
  const selectionChanged = useRef(false);
  const [replacingIncompleteCustom, setReplacingIncompleteCustom] = useState(false);
  const [error, setError] = useState<'offline' | Failure | null>(null);
  const [removing, setRemoving] = useState<CatalogProfile | null>(null);
  const { offline } = useStudioConnection();
  const { language, t } = useI18n();
  const text = nativeModelSetStrings[language];

  const load = useCallback(async (selection = wanted.current) => {
    try {
      const [nextCatalog, nextStatus] = await Promise.all([read<Catalog>('/setup/catalog'), read<Status>('/setup/status')]);
      if (wanted.current !== selection) return;
      setCatalog(nextCatalog);
      setStatus(nextStatus);
      setError(current => current === 'offline' || current?.key === 'yueSets' ? null : current);
    } catch (reason) {
      if (wanted.current !== selection) return;
      setError(current => {
        if (current && current !== 'offline' && current.key !== 'yueSets') return current;
        if (reason instanceof TypeError) return current ?? 'offline';
        return failureOf('yueSets', reason);
      });
    }
  }, []);
  const lastRead = useRef<{ offline: boolean; revision?: string }>(undefined);
  useEffect(() => {
    const previous = lastRead.current;
    lastRead.current = { offline, revision };
    if (!offline && (!previous || previous.offline || (previous.revision !== undefined && previous.revision !== revision))) {
      void load();
    }
  }, [load, offline, revision]);

  const installed = new Set(status?.installed_components ?? []);
  const bytes = new Map((status?.components ?? []).map(component => [component.id, component.bytes]));
  const recommended = status?.hardware?.recommended ?? catalog?.recommended_profile_id;
  const profiles: NativeProfile[] = (catalog?.profiles ?? []).map(profile => {
    const missing = profile.components.filter(id => !installed.has(id));
    return {
      id: profile.id, label: profile.label, labels: profile.labels, vram_gb: profile.vram_gb, advanced: profile.advanced,
      recommended: profile.id === recommended, total_bytes: profile.total_bytes, components: profile.components,
      missing, missing_bytes: missing.reduce((sum, id) => sum + (bytes.get(id) ?? 0), 0), ready: missing.length === 0,
      installing: activeDownload?.profileId === profile.id || (status?.active?.status === 'downloading' && status.active.profile_id === profile.id),
    };
  });
  const customIds = status?.selected_profile_id ? undefined : status?.selected_component_ids;
  const customSet = customIds?.length ? {
    label: t('customSet'),
    missingMessage: status?.ready === true ? null : `${t('customSet')}: ${t('missingBadge')}`,
    onSelect: () => {
      const selection = { component_ids: customIds };
      wanted.current = selection;
      setChosen(null);
      settle(selection);
    },
  } : undefined;
  const selectedId = chosen ?? (customSet ? undefined : status?.selected_profile_id ?? recommended);
  const selected = profiles.find(profile => profile.id === selectedId);

  const settle = (selection: Selection) => {
    // A sent POST can still commit. Send any superseding choice after it, not in parallel.
    selectionQueue.current = selectionQueue.current.then(async () => {
      if (wanted.current !== selection) return;
      let settled = false;
      try {
        const current = await read<Status>('/setup/status');
        if (wanted.current !== selection) return;
        const profileId = 'profile_id' in selection ? selection.profile_id : null;
        const profile = catalog?.profiles.find(entry => entry.id === profileId);
        const alreadySelected = 'profile_id' in selection ? current.selected_profile_id === profileId
          : !current.selected_profile_id && JSON.stringify(current.selected_component_ids) === JSON.stringify(selection.component_ids);
        if (alreadySelected || (profileId && !profile?.components.every(id => current.installed_components?.includes(id)))) {
          setStatus(current);
          settled = alreadySelected;
        } else {
          // The server won't reselect an incomplete custom set once it has been replaced.
          setReplacingIncompleteCustom(Boolean(profileId && !current.selected_profile_id && current.selected_component_ids?.length && !current.ready));
          const response = await fetch(apiUrl('/setup/select'), {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(selection),
          });
          if (!response.ok) throw new Error(await responseError(response));
          selectionChanged.current = true;
          settled = true;
        }
      } catch (reason) {
        if (wanted.current === selection && !(reason instanceof TypeError)) setError(failureOf('modelSet', reason));
      }
      if (wanted.current === selection && selectionChanged.current) {
        await load(selection);
        if (wanted.current === selection) {
          selectionChanged.current = false;
          onChanged();
        }
      }
      if (wanted.current === selection && settled) {
        wanted.current = null;
        setChosen(null);
      }
      setReplacingIncompleteCustom(false);
    });
  };

  // files half-way through a download, per set: they can be resumed by choosing the set, or deleted
  const partialIds = (id: string) => {
    const profile = catalog?.profiles.find(entry => entry.id === id);
    return (profile?.components ?? []).filter(component => !installed.has(component)
      && (catalog?.components?.find(entry => entry.id === component)?.partial_bytes ?? 0) > 0);
  };
  const remove = async (ids: string[]) => {
    if (!ids.length) return;
    try {
      const response = await fetch(apiUrl('/setup/remove'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }),
      });
      if (!response.ok) throw new Error(await responseError(response));
    } catch (reason) {
      if (!(reason instanceof TypeError)) setError(failureOf('modelsRemove', reason));
      return;
    }
    await load();
    onChanged();
  };

  const failure = error === 'offline' ? null : error;
  const otherDownload = activeDownload && (selected?.ready || activeDownload.profileId !== selected?.id) ? activeDownload : undefined;
  if (!catalog) return <>{failure && <FailureNote compact failure={failure} />}{otherDownload?.controls}</>;
  return (
    <fieldset disabled={offline || replacingIncompleteCustom} className="min-w-0">
      <fieldset disabled={Boolean(otherDownload)} className="min-w-0">
        <NativeModelSetPicker engine="yue2-cpp" name="YuE2" profiles={profiles} selected={selected} customSet={customSet} engineInstalled settings={manage} connectionShownByParent={connectionShownByParent}
          onSelect={id => {
            const selection = { profile_id: id };
            wanted.current = selection;
            setChosen(id);
            settle(selection);
          }}
          onChanged={() => { void load(); onChanged(); }}
          onReady={() => {
            if (!wanted.current && selectedId) wanted.current = { profile_id: selectedId };
            const selection = wanted.current;
            if (selection && 'profile_id' in selection) settle(selection);
          }}
          onRemove={manage ? id => setRemoving(catalog.profiles.find(entry => entry.id === id) ?? null) : undefined}
          partial={id => partialIds(id).length > 0}
          onDiscardPartial={manage ? id => void remove(partialIds(id)) : undefined} />
      </fieldset>
      {otherDownload?.controls}
      {failure && <FailureNote compact failure={failure} onClose={() => setError(null)} />}
      {removing && <ConfirmDialog isOpen title={text.removeSet(removing.labels?.[language] ?? removing.label)} confirmLabel={text.remove}
        message={text.removeSetConfirm(removing.labels?.[language] ?? removing.label)}
        onConfirm={() => { const set = removing; setRemoving(null); void remove(set.components); }} onCancel={() => setRemoving(null)} />}
    </fieldset>
  );
}
