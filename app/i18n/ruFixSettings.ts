import type { Language } from './translations';

const en = {
  systemResources: 'Resources',
  defaultLocalDisplayName: 'Local Studio',
  engineLocalGguf: 'Local GGUF model',
  engineParakeetLocal: 'Parakeet TDT 0.6B (local)',
  engineWhisperLocal: 'Whisper.cpp (local)',
  engineAgentCli: '{name} (agent CLI)',
};

/** Words of the settings pages that were drawn from English literals or from the service's English display names. */
export const ruFixSettings: Record<Language, typeof en> = {
  en,
  ru: {
    systemResources: 'Ресурсы',
    defaultLocalDisplayName: 'Локальная студия',
    engineLocalGguf: 'Локальная модель GGUF',
    engineParakeetLocal: 'Parakeet TDT 0.6B (на этом компьютере)',
    engineWhisperLocal: 'Whisper.cpp (на этом компьютере)',
    engineAgentCli: '{name} (CLI-агент)',
  },
  zh: {
    systemResources: '资源',
    defaultLocalDisplayName: '本地工作室',
    engineLocalGguf: '本地 GGUF 模型',
    engineParakeetLocal: 'Parakeet TDT 0.6B（本机）',
    engineWhisperLocal: 'Whisper.cpp（本机）',
    engineAgentCli: '{name}（命令行智能体）',
  },
  ja: {
    systemResources: 'リソース',
    defaultLocalDisplayName: 'ローカルスタジオ',
    engineLocalGguf: 'ローカル GGUF モデル',
    engineParakeetLocal: 'Parakeet TDT 0.6B（このコンピューター）',
    engineWhisperLocal: 'Whisper.cpp（このコンピューター）',
    engineAgentCli: '{name}（CLI エージェント）',
  },
  ko: {
    systemResources: '리소스',
    defaultLocalDisplayName: '로컬 스튜디오',
    engineLocalGguf: '로컬 GGUF 모델',
    engineParakeetLocal: 'Parakeet TDT 0.6B (이 컴퓨터)',
    engineWhisperLocal: 'Whisper.cpp (이 컴퓨터)',
    engineAgentCli: '{name} (CLI 에이전트)',
  },
  pt: {
    systemResources: 'Recursos',
    defaultLocalDisplayName: 'Estúdio local',
    engineLocalGguf: 'Modelo GGUF local',
    engineParakeetLocal: 'Parakeet TDT 0.6B (neste computador)',
    engineWhisperLocal: 'Whisper.cpp (neste computador)',
    engineAgentCli: '{name} (agente de linha de comando)',
  },
};

const AGENT_CLI_SUFFIX = ' (agent CLI)';

/** What the studio calls a local engine the service lists: its own words by engine id, the service's name for the rest. */
export function localEngineLabel(language: Language, engine: { id: string; display_name: string }): string {
  const words = ruFixSettings[language];
  if (engine.id === 'local-assistant') return words.engineLocalGguf;
  if (engine.id === 'parakeet') return words.engineParakeetLocal;
  if (engine.id === 'whisper') return words.engineWhisperLocal;
  if (engine.id.startsWith('cli-') && engine.display_name.endsWith(AGENT_CLI_SUFFIX)) {
    return words.engineAgentCli.replace('{name}', engine.display_name.slice(0, -AGENT_CLI_SUFFIX.length));
  }
  return engine.display_name;
}
