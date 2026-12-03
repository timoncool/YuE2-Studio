import React, { useEffect, useState } from 'react';
import { Download, Library } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { toolResultStrings } from '../../i18n/toolResult';
import { saveFile } from '../../services/saveFile';
import { AudioCompare } from './AudioCompare';
import { SecondaryButton } from './Buttons';
import { FieldLabel } from './FieldLabel';
import { Notice } from './Notice';
import { StemPlayer } from './StemPlayer';

export function ToolResult({ songId, title, resultUrl, originalUrl, fileExt, actions }: {
  songId: string;
  title: string;
  resultUrl: string;
  originalUrl?: string | null;
  fileExt: string;
  actions?: React.ReactNode;
}) {
  const { language } = useI18n();
  const words = toolResultStrings[language];
  const playerKey = JSON.stringify([songId, resultUrl, originalUrl]);
  const [handoff, setHandoff] = useState<{ key: string; position: number; playing: boolean } | null>(null);
  const originalFailure = handoff?.key === playerKey ? handoff : null;

  useEffect(() => setHandoff(null), [playerKey]);

  return (
    <section>
      <FieldLabel>{words.result}</FieldLabel>
      {originalUrl && !originalFailure ? (
        <AudioCompare key={playerKey} original={originalUrl} processed={resultUrl} onSideError={(side, transport) => {
          if (side === 'before') setHandoff({ key: playerKey, ...transport });
        }} />
      ) : (
        <StemPlayer key={playerKey} src={resultUrl} startAt={originalFailure?.position} autoPlay={originalFailure?.playing} />
      )}
      <div className="mt-2 space-y-2">
        {originalUrl && originalFailure && <Notice variant="plain" role="status" text={words.noOriginal} />}
        <div className="flex flex-wrap gap-2">
          <SecondaryButton onClick={() => window.dispatchEvent(new CustomEvent('yue:show-song', { detail: { songId } }))}>
            <Library size={14} aria-hidden />{words.openInLibrary}
          </SecondaryButton>
          {actions}
          <SecondaryButton onClick={() => void saveFile(`${title}.${fileExt}`, { url: resultUrl })}>
            <Download size={14} aria-hidden />{words.saveFile.replace('{ext}', fileExt.toUpperCase())}
          </SecondaryButton>
        </div>
      </div>
    </section>
  );
}
