import { describe, expect, it } from 'vitest';
import { authHeaders, forgetToken, normalizeToken, readToken, saveToken, tokenKey, type TokenStore } from './token.ts';

const PT = 'pt_01MA8F3QKWG1F79M6FZ2TACAXR';
const OTHER = 'pt_01MA7KMJFWSBH9XPDYYNVKZQ03';
const TOKEN = 'k3J9_vQx-2mN8pL0rT5wYz';

function memoryStore(): TokenStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const throwing: TokenStore = {
  getItem: () => {
    throw new DOMException('denied', 'SecurityError');
  },
  setItem: () => {
    throw new DOMException('quota', 'QuotaExceededError');
  },
  removeItem: () => {
    throw new DOMException('denied', 'SecurityError');
  },
};

describe('owner token handling', () => {
  it('accepts a pasted token with whitespace or a Bearer prefix, and rejects anything else', () => {
    expect(normalizeToken(`  ${TOKEN}\n`)).toBe(TOKEN);
    expect(normalizeToken(`Bearer ${TOKEN}`)).toBe(TOKEN);
    expect(normalizeToken('short')).toBeNull();
    expect(normalizeToken('has spaces in the middle of it')).toBeNull();
    expect(normalizeToken(`${TOKEN}<script>`)).toBeNull();
  });

  it('stores the token per playtest in the given store, and only there', () => {
    const store = memoryStore();
    expect(saveToken(store, PT, ` ${TOKEN} `)).toBe(TOKEN);
    expect([...store.data.entries()]).toEqual([[tokenKey(PT), TOKEN]]);
    expect(readToken(store, PT)).toBe(TOKEN);
    expect(readToken(store, OTHER)).toBeNull();
  });

  it('stores nothing for a malformed token and ignores a tampered stored value', () => {
    const store = memoryStore();
    expect(saveToken(store, PT, 'nope')).toBeNull();
    expect(store.data.size).toBe(0);
    store.data.set(tokenKey(PT), 'bad value');
    expect(readToken(store, PT)).toBeNull();
  });

  it('forgets the token for that playtest only', () => {
    const store = memoryStore();
    saveToken(store, PT, TOKEN);
    saveToken(store, OTHER, TOKEN);
    forgetToken(store, PT);
    expect(readToken(store, PT)).toBeNull();
    expect(readToken(store, OTHER)).toBe(TOKEN);
  });

  it('keeps working in memory when storage is missing or refuses', () => {
    expect(saveToken(throwing, PT, TOKEN)).toBe(TOKEN);
    expect(readToken(throwing, PT)).toBeNull();
    expect(() => forgetToken(throwing, PT)).not.toThrow();
    expect(saveToken(null, PT, TOKEN)).toBe(TOKEN);
    expect(readToken(null, PT)).toBeNull();
  });

  it('sends the token only as a Bearer header', () => {
    expect(authHeaders(TOKEN)).toEqual({ Authorization: `Bearer ${TOKEN}` });
  });
});
