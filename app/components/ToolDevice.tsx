import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ErrorNote, FailureNote, type Failure } from './kit/ErrorNote';
import { useI18n } from '../context/I18nContext';
import { errorNoteStrings } from '../i18n/errorNote';
import { serviceErrorStrings } from '../i18n/ruFixServiceErrors';
import { toolsPageStrings } from '../i18n/toolsPage';
import { readOk, statusFailure } from '../services/toolStatus';
import { DevicePicker, type Device } from './DevicePicker';
import { FieldLabel } from './kit/FieldLabel';

export type DeviceToolId = 'stems' | 'midi' | 'restore' | 'recognise' | 'effects' | 'foley' | 'voice';

type ToolDeviceState = { device: Device; build: string | null; error: string | null; auto: string | null; card: string | null };
type ToolDevices = Record<DeviceToolId, ToolDeviceState>;

const buildName = (build: string | null | undefined) => (build === 'cpu' ? 'CPU' : build ?? undefined);

function stateOf(body: { tools?: Partial<ToolDevices> }, tool: DeviceToolId): ToolDeviceState {
  const state = body.tools?.[tool];
  if (!state) throw new Error(`the service did not report where ${tool} computes`);
  return state;
}

/** Where one tool computes, the same control in every tool: the choice, and the build it becomes on this computer. */
export const ToolDevice: React.FC<{
  tool: DeviceToolId;
  disabled?: boolean;
  onChange?: () => void;
  /** Overrides whether the card is offered, for a tool that installs the card's build on its own. */
  cardAvailable?: boolean;
}> = ({ tool, disabled, onChange, cardAvailable }) => {
  const { t, language } = useI18n();
  const page = toolsPageStrings[language];
  const [state, setState] = useState<ToolDeviceState | null>(null);
  const [error, setError] = useState<(Failure & { saving?: boolean }) | null>(null);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const next = stateOf(await readOk(await fetch('/v1/tools/devices')), tool);
      if (request !== latest.current) return;
      setState(next);
      setError(null);
    } catch (problem) {
      if (request === latest.current) setError(statusFailure('componentStatus', problem));
    }
  }, [tool]);

  useEffect(() => {
    void load();
    return () => { latest.current += 1; };
  }, [load]);

  const choose = async (device: Device) => {
    const request = ++latest.current;
    try {
      const next = stateOf(await readOk(await fetch(`/v1/tools/devices/${tool}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device }),
      })), tool);
      if (request !== latest.current) return;
      setState(next);
      setError(null);
    } catch (problem) {
      if (request === latest.current) setError({ ...statusFailure('componentSave', problem), saving: true });
      return;
    }
    onChange?.();
  };

  const hasCard = Boolean(state?.card && state.card !== 'cpu');
  return (
    <div className="grid text-xs">
      <FieldLabel>{t('separationRuntime')}</FieldLabel>
      <fieldset disabled={disabled || !state}>
        <DevicePicker value={state ? state.device : 'auto'} onChange={device => void choose(device)}
          cardAvailable={cardAvailable ?? hasCard}
          detail={{ auto: buildName(state?.auto), cuda: hasCard ? buildName(state?.card) : undefined }} />
      </fieldset>
      {error?.saving && <div className="mt-1.5"><ErrorNote compact text={serviceErrorStrings[language].toolDeviceSaveFailed} detail={error.detail} reason={error.reason} /></div>}
      {error && !error.saving && <div className="mt-1.5"><FailureNote compact failure={error}
        action={state === null ? { label: errorNoteStrings[language].retry, run: () => void load() } : undefined} /></div>}
      {!error && state?.error && <div className="mt-1.5"><ErrorNote compact text={page.unavailable} detail={state.error} /></div>}
    </div>
  );
};
