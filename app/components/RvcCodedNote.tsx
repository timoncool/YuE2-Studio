import { useI18n } from '../context/I18nContext';
import { rvcCodeText } from '../i18n/rvcCodes';
import { voiceReplaceStrings } from '../i18n/voiceReplace';
import { ApiError } from '../services/rvcVoices';
import { ErrorNote, type NoteAction } from './kit/ErrorNote';

/** What went wrong in the vocal replacement flow: the server's code, or any other failure. */
export interface Coded { code: string | null; detail: string | null }

export const codedOf = (failure: unknown): Coded => failure instanceof ApiError
  ? { code: failure.code, detail: failure.message }
  : { code: null, detail: failure instanceof Error ? failure.message : String(failure) };

/**
 * A failure told by its code in the window's language, the server's raw text under Details. A code the window does not
 * know gets the general line of the action.
 */
export function RvcCodedNote({ failure, general, name, action, onClose }: {
  failure: Coded;
  general?: string;
  name?: string;
  action?: NoteAction;
  onClose?: () => void;
}) {
  const { language } = useI18n();
  const text = rvcCodeText(language, failure.code, failure.detail, name) ?? general ?? voiceReplaceStrings[language].failedGeneric;
  return <ErrorNote compact text={text} detail={failure.detail} action={action} onClose={onClose} />;
}
