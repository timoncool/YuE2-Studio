import { invoke } from '@tauri-apps/api/core';
import { isDesktop } from './externalLinks';

/** Restarts the studio service in the desktop app; in a browser asks whether it answers again. Throws while it does not. */
export async function restartOrRecheck(): Promise<void> {
  if (isDesktop()) {
    await invoke('restart_offline_studio');
  } else {
    const response = await fetch('/health');
    if (!response.ok) throw new Error(`/health answered ${response.status}`);
    const health = await response.json();
    if (health?.status !== 'ok') throw new Error(`/health reports ${String(health?.status)}`);
  }
  window.location.reload();
}
