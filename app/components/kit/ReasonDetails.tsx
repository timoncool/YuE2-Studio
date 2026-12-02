import { useI18n } from '../../context/I18nContext';
import { errorNoteStrings } from '../../i18n/errorNote';

/** The words the service itself gave for a state, folded away behind the window's own sentence about it. */
export function ReasonDetails({ text }: { text: string }) {
  const { language } = useI18n();
  const words = errorNoteStrings[language as keyof typeof errorNoteStrings] ?? errorNoteStrings.en;
  return (
    <details className="text-[12px] text-[var(--color-muted)]">
      <summary className="cursor-pointer">{words.details}</summary>
      <p className="mono mt-1 select-text break-words">{text}</p>
    </details>
  );
}
