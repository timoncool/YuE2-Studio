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
  const [originalFailed, setOriginalFailed] = useState(false);

  useEffect(() => setOriginalFailed(false), [songId, originalUrl]);

  return (
    <section>
      <FieldLabel>{words.result}</FieldLabel>
      {originalUrl && !originalFailed ? (
        <AudioCompare original={originalUrl} processed={resultUrl} onSideError={side => {
          if (side === 'before') setOriginalFailed(true);
        }} />
      ) : (
        <StemPlayer src={resultUrl} />
      )}
      <div className="mt-2 space-y-2">
        {originalUrl && originalFailed && <Notice variant="plain" role="status" text={words.noOriginal} />}
        <div className="flex flex-wrap gap-2">
          <SecondaryButton onClick={() => window.dispatchEvent(new CustomEvent('yue:show-song', { detail: { songId } }))}>
            <Library size={14} aria-hidden />{words.openInLibrary}
          </SecondaryButton>
          {actions}
          <SecondaryButton onClick={() => void saveFile(`${title}.${fileExt}`, { url: resultUrl })}>
            <Download size={14} aria-hidden />{words.saveWav}
          </SecondaryButton>
        </div>
      </div>
    </section>
  );
}
