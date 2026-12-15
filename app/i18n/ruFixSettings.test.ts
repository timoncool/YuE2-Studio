import { describe, expect, it } from 'vitest';
import { componentKindLabel } from '../services/modelCatalog';
import { localEngineLabel, ruFixSettings } from './ruFixSettings';

describe('names of the local engines in the window language', () => {
  it('speaks Russian about the engines the service names in English', () => {
    expect(localEngineLabel('ru', { id: 'local-assistant', display_name: 'Local GGUF model' })).toBe('Локальная модель GGUF');
    expect(localEngineLabel('ru', { id: 'whisper', display_name: 'Whisper.cpp (local)' })).toBe('CrisperWhisper 2.0 Turbo (на этом компьютере)');
    expect(localEngineLabel('ru', { id: 'cli-claude', display_name: 'Claude Code (agent CLI)' })).toBe('Claude Code (CLI-агент)');
  });

  it('leaves an engine of an unknown id as the service names it', () => {
    expect(localEngineLabel('ru', { id: 'cover-engine', display_name: 'Test cover engine' })).toBe('Test cover engine');
  });

  it('names what a component is for in the window language and leaves the names of the models', () => {
    expect(componentKindLabel('companion', 'ru')).toBe('Дополнение декодера');
    expect(componentKindLabel('backbone', 'ru')).toBe('Основная модель');
    expect(componentKindLabel('vae', 'ru')).toBe('VAE');
    expect(componentKindLabel('transcriber-base', 'ru')).toBe('MERT-v2');
    expect(componentKindLabel('a-kind-from-a-newer-service', 'ru')).toBe('Другой компонент');
    expect(componentKindLabel('companion', 'en')).toBe('Decoder companion');
  });

  it('has every word in every language', () => {
    for (const words of Object.values(ruFixSettings)) {
      for (const text of Object.values(words)) expect(text).toBeTruthy();
    }
  });
});
