/**
 * The dashboard's owner token. Asked for once per tab and kept in sessionStorage only: never in
 * the URL, never in localStorage or cookies, never logged. Cleared when the API answers 401.
 */

/** Same shape the API accepts (api/src/auth.ts bearerToken). */
export const TOKEN_PATTERN = /^[A-Za-z0-9._~+/=-]{16,256}$/;

export type TokenStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const tokenKey = (playtestId: string): string => `afterplay:owner:${playtestId}`;

/** The trimmed token, or null when it can't be an owner token. */
export function normalizeToken(input: string): string | null {
  const t = input.trim().replace(/^Bearer\s+/i, '');
  return TOKEN_PATTERN.test(t) ? t : null;
}

/** sessionStorage, or null where the browser refuses it (some privacy modes throw). */
export function sessionStore(): TokenStore | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function readToken(store: TokenStore | null, playtestId: string): string | null {
  try {
    const v = store?.getItem(tokenKey(playtestId)) ?? null;
    return v !== null && TOKEN_PATTERN.test(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * Validates and stores the token for this playtest. Returns it, or null if it is malformed. If
 * storage is unavailable the caller still gets the token and keeps it in memory for this page.
 */
export function saveToken(store: TokenStore | null, playtestId: string, input: string): string | null {
  const token = normalizeToken(input);
  if (!token) return null;
  try {
    store?.setItem(tokenKey(playtestId), token);
  } catch {
    // Memory only for this page.
  }
  return token;
}

export function forgetToken(store: TokenStore | null, playtestId: string): void {
  try {
    store?.removeItem(tokenKey(playtestId));
  } catch {
    // nothing stored
  }
}

export function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}
