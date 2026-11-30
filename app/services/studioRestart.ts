import { invoke } from '@tauri-apps/api/core';
import { isDesktop } from './externalLinks';

export async function restartOrRecheck(): Promise<void> {
  if (isDesktop()) {
    await invoke('restart_offline_studio');
  } else {
    const response = await fetch('/health');
    if (!response.ok) return;
    const health = await response.json();
    if (health?.music_engine?.id !== 'yue2-cpp' || health?.status !== 'ok') return;
  }
  window.location.reload();
}
