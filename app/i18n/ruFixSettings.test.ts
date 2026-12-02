import { describe, expect, it } from 'vitest';
import { localEngineLabel, ruFixSettings } from './ruFixSettings';

describe('names of the local engines in the window language', () => {
  it('speaks Russian about the engines the service names in English', () => {
    expect(localEngineLabel('ru', { id: 'local-assistant', display_name: 'Local GGUF model' })).toBe('Локальная модель GGUF');
    expect(localEngineLabel('ru', { id: 'whisper', display_name: 'Whisper.cpp (local)' })).toBe('Whisper.cpp (на этом компьютере)');
    expect(localEngineLabel('ru', { id: 'cli-claude', display_name: 'Claude Code (agent CLI)' })).toBe('Claude Code (CLI-агент)');
  });

  it('leaves an engine of an unknown id as the service names it', () => {
    expect(localEngineLabel('ru', { id: 'cover-engine', display_name: 'Test cover engine' })).toBe('Test cover engine');
  });

  it('has every word in every language', () => {
    for (const words of Object.values(ruFixSettings)) {
      for (const text of Object.values(words)) expect(text).toBeTruthy();
    }
  });
});
