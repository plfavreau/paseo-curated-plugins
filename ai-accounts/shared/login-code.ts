/** The pasted text when it is the complete answer to this login page: Claude's `code#state`, or its callback URL. */
export function matchingLoginCode(text: string, loginUrl: string): string | null {
  // Not URLSearchParams: React Native only implements part of it.
  const stateOf = (url: string) => /[?&#]state=([^&#\s]+)/.exec(url)?.[1];
  const state = stateOf(loginUrl);
  const value = text.trim();
  if (!state || /\s/.test(value)) return null;
  if (/^https?:\/\//.test(value)) return /\/callback\?/.test(value) && /[?&#]code=[^&#]+/.test(value) && stateOf(value) === state ? value : null;
  const [code, codeState, ...rest] = value.split("#");
  return code && codeState === state && rest.length === 0 ? value : null;
}
