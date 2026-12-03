/** What each agent CLI runs once in a terminal to sign in. */
export const CLI_SIGNIN: Record<string, string> = {
  claude: 'claude auth login',
  codex: 'codex login',
  opencode: 'opencode auth login',
  antigravity: 'agy',
  muse: 'muse',
};

type Key = 'cliNotSignedIn' | 'cliNoCredit' | 'cliThrottled' | 'cliSigninHow';

/** The machine tags the server appends to classified CLI failures. */
const TAGS: Array<{ tag: string; key: Exclude<Key, 'cliSigninHow'> }> = [
  { tag: '[cli_no_credit]', key: 'cliNoCredit' },
  { tag: '[cli_throttled]', key: 'cliThrottled' },
];

/**
 * A failure of the agent CLI assistant in the interface language. A sign-in
 * failure names the command of the CLI the server quoted, or of `fallback`.
 */
export function classifyCliFailure(raw: string, t: (key: Key) => string, fallback = ''): { title: string; context?: string } | undefined {
  if (raw.includes('[cli_not_signed_in]')) {
    const id = Object.keys(CLI_SIGNIN).find((candidate) => raw.includes(`\`${CLI_SIGNIN[candidate]}\``)) ?? fallback;
    const how = t('cliSigninHow').replace('{command}', CLI_SIGNIN[id] ?? id);
    return { title: `${t('cliNotSignedIn')} ${how.charAt(0).toUpperCase()}${how.slice(1)}` };
  }
  for (const { tag, key } of TAGS) {
    if (raw.includes(tag)) return { title: t(key), context: raw.replace(tag, '').trim() };
  }
}

export function explainCliFailure(raw: string, t: (key: Key) => string, fallback = ''): string {
  const failure = classifyCliFailure(raw, t, fallback);
  if (!failure) return raw;
  return failure.context ? `${failure.title} ${failure.context}` : failure.title;
}
