import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ErrorNote, FailureNote, type Failure } from './kit/ErrorNote';
import { useI18n } from '../context/I18nContext';
import { errorNoteStrings } from '../i18n/errorNote';
import { serviceErrorStrings } from '../i18n/ruFixServiceErrors';
import { toolsPageStrings } from '../i18n/toolsPage';
import { readOk, statusFailure } from '../services/toolStatus';
import { DEVICES, DevicePicker, type Device } from './DevicePicker';
import { FieldLabel } from './kit/FieldLabel';

export type DeviceToolId = 'stems' | 'midi' | 'restore' | 'recognise' | 'effects' | 'foley' | 'voice';
export type ToolDeviceSavePhase = 'start' | 'success' | 'failure';

type ToolDeviceState = { device: Device; build: string | null; error: string | null; auto: string | null; card: string | null; card_error?: string | null };
type ToolDevices = Record<DeviceToolId, ToolDeviceState>;
type DeviceView = {
  state: ToolDeviceState | null;
  error: (Failure & { saving?: boolean }) | null;
  readBackError: Failure | null;
  saving: boolean;
};

const buildName = (build: string | null | undefined) => (build === 'cpu' ? 'CPU' : build ?? undefined);
const deviceRequestTimeoutMs = 10_000;
const initialView: DeviceView = { state: null, error: null, readBackError: null, saving: false };
const deviceViews = new Map<DeviceToolId, DeviceView>();
const deviceListeners = new Set<() => void>();

function subscribeToDeviceViews(notify: () => void) {
  deviceListeners.add(notify);
  return () => { deviceListeners.delete(notify); };
}

function stateOf(body: { tools?: Partial<ToolDevices> }, tool: DeviceToolId, tracked: boolean): ToolDeviceState {
  const state = body.tools?.[tool];
  if (!state) throw new Error(`the service did not report where ${tool} computes`);
  if (tracked && !DEVICES.includes(state.device)) throw new Error(`the service reported an invalid device for ${tool}`);
  return state;
}

async function readDevice(path: string, tool: DeviceToolId, tracked: boolean, init?: RequestInit) {
  const controller = tracked ? new AbortController() : undefined;
  const timeout = controller && setTimeout(() => {
    controller.abort(new DOMException('The device request timed out.', 'TimeoutError'));
  }, deviceRequestTimeoutMs);
  try {
    const response = await fetch(path, controller ? { ...init, signal: controller.signal } : init);
    return stateOf(await readOk(response), tool, tracked);
  } finally {
    clearTimeout(timeout);
  }
}

/** Where one tool computes, the same control in every tool: the choice, and the build it becomes on this computer. */
export const ToolDevice: React.FC<{
  tool: DeviceToolId;
  disabled?: boolean;
  onChange?: () => void;
  onSavePhase?: (phase: ToolDeviceSavePhase, deviceConfirmed?: boolean) => void;
  /** Overrides whether the card is offered, for a tool that installs the card's build on its own. */
  cardAvailable?: boolean;
}> = ({ tool, disabled, onChange, onSavePhase, cardAvailable }) => {
  const { t, language } = useI18n();
  const page = toolsPageStrings[language];
  const tracked = Boolean(onSavePhase);
  const [localView, setLocalView] = useState(initialView);
  const readView = useCallback(() => tracked ? deviceViews.get(tool) : undefined, [tool, tracked]);
  const sharedView = useSyncExternalStore(subscribeToDeviceViews, readView);
  const { state, error, readBackError, saving } = tracked ? sharedView ?? initialView : localView;
  const latest = useRef(0);
  const localSaving = useRef(false);

  const updateView = useCallback((update: Partial<DeviceView>) => {
    if (tracked) {
      deviceViews.set(tool, { ...initialView, ...readView(), ...update });
      deviceListeners.forEach(notify => notify());
    } else {
      if (update.saving !== undefined) localSaving.current = update.saving;
      setLocalView(current => ({ ...current, ...update }));
    }
  }, [readView, tool, tracked]);

  const load = useCallback(async () => {
    const before = readView();
    if (before?.saving || before?.readBackError) return;
    const request = ++latest.current;
    try {
      const next = await readDevice('/v1/tools/devices', tool, tracked);
      if (request !== latest.current || readView() !== before) return;
      updateView({ state: next, error: null });
    } catch (problem) {
      if (request === latest.current && readView() === before) {
        updateView({ error: statusFailure('componentStatus', problem) });
      }
    }
  }, [readView, tool, tracked, updateView]);

  useEffect(() => {
    if (!tracked) updateView(initialView);
    void load();
    return () => { latest.current += 1; };
  }, [load, tracked, updateView]);

  const readBackDevice = async () => {
    const request = ++latest.current;
    if (tracked) updateView({ saving: true });
    try {
      // A failed PUT may still change the service's in-memory selection.
      const next = await readDevice('/v1/tools/devices', tool, tracked);
      if (!tracked && request !== latest.current) return;
      updateView({ state: next, readBackError: null, saving: false });
    } catch (problem) {
      if (!tracked && request !== latest.current) return;
      updateView({ readBackError: statusFailure('componentStatus', problem), saving: false });
      onSavePhase?.('failure', false);
      return;
    }
    onSavePhase?.('failure', true);
  };

  const choose = async (device: Device) => {
    if (disabled || saving || !state || (tracked ? readView()?.saving : localSaving.current)) return;
    const request = ++latest.current;
    updateView({ saving: true });
    onSavePhase?.('start');
    try {
      const next = await readDevice(`/v1/tools/devices/${tool}`, tool, tracked, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device }),
      });
      if (!tracked && request !== latest.current) return;
      updateView({ state: next, error: null, readBackError: null, saving: false });
    } catch (problem) {
      if (tracked || request === latest.current) {
        updateView({ error: { ...statusFailure('componentSave', problem), saving: true } });
        void readBackDevice();
      }
      return;
    }
    onSavePhase?.('success');
    if (request === latest.current) onChange?.();
  };

  const hasCard = Boolean(state?.card && state.card !== 'cpu');
  return (
    <div className="grid text-xs">
      <FieldLabel>{t('separationRuntime')}</FieldLabel>
      <fieldset disabled={disabled || saving || !state}>
        <DevicePicker value={state ? state.device : 'auto'} onChange={device => void choose(device)}
          cardAvailable={cardAvailable ?? hasCard} cardReason={state?.card_error ?? undefined}
          detail={{ auto: buildName(state?.auto), cuda: hasCard ? buildName(state?.card) : undefined }} />
      </fieldset>
      {error?.saving && <div className="mt-1.5"><ErrorNote compact text={serviceErrorStrings[language].toolDeviceSaveFailed} detail={error.detail} reason={error.reason} /></div>}
      {error && !error.saving && <div className="mt-1.5"><FailureNote compact failure={error}
        action={{ label: errorNoteStrings[language].retry, run: () => void load() }} /></div>}
      {readBackError && <div className="mt-1.5"><FailureNote compact failure={readBackError}
        action={{ label: errorNoteStrings[language].retry, disabled: saving, run: () => {
          if (!readView()?.saving) void readBackDevice();
        } }} /></div>}
      {!error && state?.error && <div className="mt-1.5"><ErrorNote compact text={page.unavailable} detail={state.error} /></div>}
    </div>
  );
};
