import React, { useCallback, useEffect, useState } from 'react';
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
  selected_profile_id?: string | null;
  selected_component_ids?: string[] | null;
  installed_components?: string[];
  components?: { id: string; bytes: number }[];
  active?: { profile_id: string | null; status: string } | null;
  hardware?: { recommended?: string };
};

async function read<T>(path: string): Promise<T> {
  const response = await fetch(apiUrl(path));
  if (!response.ok) throw new Error(await responseError(response));
  return (await response.json().catch(() => { throw new Error(`HTTP ${response.status}`); })) as T;
}

async function responseError(response: Response): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error ?? `HTTP ${response.status}`;
}

/** `manage` adds deleting a set and a half-finished download, for Settings; the create form only chooses. */
export function YueModelSetPicker({ onChanged, manage = false, connectionShownByParent = false }: {
  onChanged: () => void;
  manage?: boolean;
  connectionShownByParent?: boolean;
}) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [error, setError] = useState<'offline' | Failure | null>(null);
  const [removing, setRemoving] = useState<CatalogProfile | null>(null);
  const { offline } = useStudioConnection();
  const { language, t } = useI18n();
  const text = nativeModelSetStrings[language];

  const load = useCallback(async () => {
    try {
      const [nextCatalog, nextStatus] = await Promise.all([read<Catalog>('/setup/catalog'), read<Status>('/setup/status')]);
      setCatalog(nextCatalog);
      setStatus(nextStatus);
      setError(current => current === 'offline' || current?.key === 'yueSets' ? null : current);
    } catch (reason) {
      setError(current => {
        if (current && current !== 'offline' && current.key !== 'yueSets') return current;
        if (reason instanceof TypeError) return current ?? 'offline';
        return failureOf('yueSets', reason);
      });
    }
  }, []);
  useEffect(() => { if (!offline) void load(); }, [load, offline]);

  const installed = new Set(status?.installed_components ?? []);
  const bytes = new Map((status?.components ?? []).map(component => [component.id, component.bytes]));
  const recommended = status?.hardware?.recommended ?? catalog?.recommended_profile_id;
  const profiles: NativeProfile[] = (catalog?.profiles ?? []).map(profile => {
    const missing = profile.components.filter(id => !installed.has(id));
    return {
      id: profile.id, label: profile.label, labels: profile.labels, vram_gb: profile.vram_gb, advanced: profile.advanced,
      recommended: profile.id === recommended, total_bytes: profile.total_bytes, components: profile.components,
      missing, missing_bytes: missing.reduce((sum, id) => sum + (bytes.get(id) ?? 0), 0), ready: missing.length === 0,
      installing: status?.active?.status === 'downloading' && status.active.profile_id === profile.id,
    };
  });
  const customIds = status?.selected_profile_id ? undefined : status?.selected_component_ids;
  const customMissing = customIds?.filter(id => !installed.has(id));
  const customSet = customIds?.length ? {
    label: t('customSet'),
    missingMessage: customMissing?.length ? t('adoptMissing').replace('{files}', customMissing.map(id =>
      catalog?.components?.find(component => component.id === id)?.filename ?? id).join(', ')) : null,
    onSelect: () => setChosen(null),
  } : undefined;
  const selectedId = chosen ?? (customSet ? undefined : status?.selected_profile_id ?? recommended);
  const selected = profiles.find(profile => profile.id === selectedId);

  // a set the setup does not hold yet stays chosen in the window until its download finishes
  const settle = async (id: string) => {
    try {
      const profile = catalog?.profiles.find(entry => entry.id === id);
      const onDisk = new Set((await read<Status>('/setup/status')).installed_components ?? []);
      if (!profile || !profile.components.every(component => onDisk.has(component))) return;
      const response = await fetch(apiUrl('/setup/select'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile_id: id }),
      });
      if (!response.ok) throw new Error(await responseError(response));
    } catch (reason) {
      if (!(reason instanceof TypeError)) setError(failureOf('modelSet', reason));
      return;
    }
    await load();
    setChosen(current => current === id ? null : current);
    onChanged();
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
  if (!catalog) return failure ? <FailureNote compact failure={failure} /> : null;
  return (
    <fieldset disabled={offline} className="min-w-0">
      <NativeModelSetPicker engine="yue2-cpp" name="YuE2" profiles={profiles} selected={selected} customSet={customSet} engineInstalled connectionShownByParent={connectionShownByParent}
        onSelect={id => { setChosen(id); if (profiles.find(entry => entry.id === id)?.ready) void settle(id); }}
        onChanged={() => { void load(); onChanged(); }}
        onReady={() => { if (selectedId) void settle(selectedId); }}
        onRemove={manage ? id => setRemoving(catalog.profiles.find(entry => entry.id === id) ?? null) : undefined}
        partial={id => partialIds(id).length > 0}
        onDiscardPartial={manage ? id => void remove(partialIds(id)) : undefined} />
      {failure && <FailureNote compact failure={failure} onClose={() => setError(null)} />}
      {removing && <ConfirmDialog isOpen title={text.removeSet(removing.labels?.[language] ?? removing.label)} confirmLabel={text.remove}
        message={text.removeSetConfirm(removing.labels?.[language] ?? removing.label)}
        onConfirm={() => { const set = removing; setRemoving(null); void remove(set.components); }} onCancel={() => setRemoving(null)} />}
    </fieldset>
  );
}
