/**
 * Safe wrapper around localStorage. Some embedded/privacy contexts throw on
 * access; the app must keep working (in-memory) when that happens.
 */
const memory = new Map<string, string>();

function available(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const probe = '__skillduels_probe__';
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return window.localStorage;
  } catch {
    return null;
  }
}

export const storage = {
  get(key: string): string | null {
    const ls = available();
    if (ls) return ls.getItem(key);
    return memory.get(key) ?? null;
  },
  set(key: string, value: string): void {
    const ls = available();
    if (ls) ls.setItem(key, value);
    else memory.set(key, value);
  },
  remove(key: string): void {
    const ls = available();
    if (ls) ls.removeItem(key);
    memory.delete(key);
  },
};

export const TOKEN_KEY = 'skillduels.token';
export const THEME_KEY = 'skillduels.theme';
