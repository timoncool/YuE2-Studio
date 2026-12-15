import type { Language } from './translations';

const en = {
  systemResources: 'Resources',
  defaultLocalDisplayName: 'Local Studio',
  engineLocalGguf: 'Local GGUF model',
  engineParakeetLocal: 'Parakeet TDT 0.6B (local)',
  engineWhisperLocal: 'CrisperWhisper 2.0 Turbo (local)',
  engineAgentCli: '{name} (agent CLI)',
  rvcUnsupported: 'Voice replacement through RVC does not run on this computer.',
  hipUnavailable: 'The AMD runtime cannot be used on this computer.',
  updateWhyUnknown: 'The studio changed this part of itself in this version.',
  modelRoleBackbone: 'Backbone',
  modelRoleDecoder: 'Decoder',
  modelRoleCompanion: 'Decoder companion',
  modelRoleUnknown: 'Other component',
};

/** Words of the settings pages that were drawn from English literals or from the service's English display names. */
export const ruFixSettings: Record<Language, typeof en> = {
  en,
  de: {
    systemResources: 'Ressourcen',
    defaultLocalDisplayName: 'Lokales Studio',
    engineLocalGguf: 'Lokales GGUF-Modell',
    engineParakeetLocal: 'Parakeet TDT 0.6B (lokal)',
    engineWhisperLocal: 'CrisperWhisper 2.0 Turbo (lokal)',
    engineAgentCli: '{name} (Agenten-CLI)',
    rvcUnsupported: 'Gesang lässt sich auf diesem Computer nicht mit RVC ersetzen.',
    hipUnavailable: 'Die AMD-Laufzeit kann auf diesem Computer nicht verwendet werden.',
    updateWhyUnknown: 'Das Studio hat diesen Teil in dieser Version geändert.',
    modelRoleBackbone: 'Hauptmodell',
    modelRoleDecoder: 'Decoder',
    modelRoleCompanion: 'Decoder-Ergänzung',
    modelRoleUnknown: 'Andere Komponente',
  },
  ru: {
    systemResources: 'Ресурсы',
    defaultLocalDisplayName: 'Локальная студия',
    engineLocalGguf: 'Локальная модель GGUF',
    engineParakeetLocal: 'Parakeet TDT 0.6B (на этом компьютере)',
    engineWhisperLocal: 'CrisperWhisper 2.0 Turbo (на этом компьютере)',
    engineAgentCli: '{name} (CLI-агент)',
    rvcUnsupported: 'Замена голоса через RVC на этом компьютере не работает.',
    hipUnavailable: 'Среда AMD на этом компьютере недоступна.',
    updateWhyUnknown: 'В этой версии студия изменила эту часть.',
    modelRoleBackbone: 'Основная модель',
    modelRoleDecoder: 'Декодер',
    modelRoleCompanion: 'Дополнение декодера',
    modelRoleUnknown: 'Другой компонент',
  },
  zh: {
    systemResources: '资源',
    defaultLocalDisplayName: '本地工作室',
    engineLocalGguf: '本地 GGUF 模型',
    engineParakeetLocal: 'Parakeet TDT 0.6B（本机）',
    engineWhisperLocal: 'CrisperWhisper 2.0 Turbo（本机）',
    engineAgentCli: '{name}（命令行智能体）',
    rvcUnsupported: '此电脑无法通过 RVC 替换人声。',
    hipUnavailable: '此电脑无法使用 AMD 运行时。',
    updateWhyUnknown: '此版本中工作室更改了这一部分。',
    modelRoleBackbone: '主模型',
    modelRoleDecoder: '解码器',
    modelRoleCompanion: '解码器附件',
    modelRoleUnknown: '其他组件',
  },
  ja: {
    systemResources: 'リソース',
    defaultLocalDisplayName: 'ローカルスタジオ',
    engineLocalGguf: 'ローカル GGUF モデル',
    engineParakeetLocal: 'Parakeet TDT 0.6B（このコンピューター）',
    engineWhisperLocal: 'CrisperWhisper 2.0 Turbo（このコンピューター）',
    engineAgentCli: '{name}（CLI エージェント）',
    rvcUnsupported: 'このコンピューターでは RVC による声の置き換えは動作しません。',
    hipUnavailable: 'このコンピューターでは AMD ランタイムを使えません。',
    updateWhyUnknown: 'このバージョンでスタジオがこの部分を変更しました。',
    modelRoleBackbone: 'メインモデル',
    modelRoleDecoder: 'デコーダー',
    modelRoleCompanion: 'デコーダーの補助',
    modelRoleUnknown: 'その他のコンポーネント',
  },
  ko: {
    systemResources: '리소스',
    defaultLocalDisplayName: '로컬 스튜디오',
    engineLocalGguf: '로컬 GGUF 모델',
    engineParakeetLocal: 'Parakeet TDT 0.6B (이 컴퓨터)',
    engineWhisperLocal: 'CrisperWhisper 2.0 Turbo (이 컴퓨터)',
    engineAgentCli: '{name} (CLI 에이전트)',
    rvcUnsupported: '이 컴퓨터에서는 RVC 음성 교체가 작동하지 않습니다.',
    hipUnavailable: '이 컴퓨터에서는 AMD 런타임을 사용할 수 없습니다.',
    updateWhyUnknown: '이 버전에서 스튜디오가 이 부분을 바꿨습니다.',
    modelRoleBackbone: '메인 모델',
    modelRoleDecoder: '디코더',
    modelRoleCompanion: '디코더 보조',
    modelRoleUnknown: '기타 구성 요소',
  },
  pt: {
    systemResources: 'Recursos',
    defaultLocalDisplayName: 'Estúdio local',
    engineLocalGguf: 'Modelo GGUF local',
    engineParakeetLocal: 'Parakeet TDT 0.6B (neste computador)',
    engineWhisperLocal: 'CrisperWhisper 2.0 Turbo (neste computador)',
    engineAgentCli: '{name} (agente de linha de comando)',
    rvcUnsupported: 'A troca de voz pelo RVC não funciona neste computador.',
    hipUnavailable: 'O runtime AMD não pode ser usado neste computador.',
    updateWhyUnknown: 'O estúdio mudou esta parte nesta versão.',
    modelRoleBackbone: 'Modelo principal',
    modelRoleDecoder: 'Decodificador',
    modelRoleCompanion: 'Complemento do decodificador',
    modelRoleUnknown: 'Outro componente',
  },
  hu: {
    systemResources: 'Erőforrások',
    defaultLocalDisplayName: 'Helyi stúdió',
    engineLocalGguf: 'Helyi GGUF-modell',
    engineParakeetLocal: 'Parakeet TDT 0.6B (helyi)',
    engineWhisperLocal: 'CrisperWhisper 2.0 Turbo (helyi)',
    engineAgentCli: '{name} (parancssori ügynök)',
    rvcUnsupported: 'Az RVC-hangcsere ezen a gépen nem fut.',
    hipUnavailable: 'Az AMD futtatókörnyezet nem használható ezen a gépen.',
    updateWhyUnknown: 'A stúdió ezen része ebben a verzióban megváltozott.',
    modelRoleBackbone: 'Alapmodell',
    modelRoleDecoder: 'Dekóder',
    modelRoleCompanion: 'Dekóderkiegészítő',
    modelRoleUnknown: 'Más összetevő',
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
