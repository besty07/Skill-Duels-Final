/**
 * Unit tests for src/lib/storage.ts — token persistence wrapper (FR-01 session persistence).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { THEME_KEY, TOKEN_KEY, storage } from '@/lib/storage';

describe('storage (localStorage available)', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('round-trips values through window.localStorage', () => {
    storage.set('k', 'v');
    expect(window.localStorage.getItem('k')).toBe('v');
    expect(storage.get('k')).toBe('v');
  });

  it('returns null for unknown keys', () => {
    expect(storage.get('missing')).toBeNull();
  });

  it('removes keys', () => {
    storage.set('k', 'v');
    storage.remove('k');
    expect(storage.get('k')).toBeNull();
    expect(window.localStorage.getItem('k')).toBeNull();
  });

  it('does not leave the probe key behind', () => {
    storage.get('anything');
    expect(window.localStorage.length).toBe(0);
  });

  it('exports stable, namespaced keys', () => {
    expect(TOKEN_KEY).toBe('skillduels.token');
    expect(THEME_KEY).toBe('skillduels.theme');
    expect(TOKEN_KEY).not.toBe(THEME_KEY);
  });
});

describe('storage (localStorage throws — privacy mode / sandboxed iframe)', () => {
  const original = Object.getOwnPropertyDescriptor(window, 'localStorage');

  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('denied', 'SecurityError');
      },
    });
  });

  afterEach(() => {
    if (original) Object.defineProperty(window, 'localStorage', original);
  });

  it('falls back to in-memory storage without throwing', () => {
    expect(() => storage.set('mem', '1')).not.toThrow();
    expect(storage.get('mem')).toBe('1');
    storage.remove('mem');
    expect(storage.get('mem')).toBeNull();
  });
});

describe('storage (setItem throws — quota exceeded)', () => {
  it('falls back to memory when the probe write fails', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    expect(() => storage.set('q', 'v')).not.toThrow();
    expect(storage.get('q')).toBe('v');
    spy.mockRestore();
    storage.remove('q');
  });
});
