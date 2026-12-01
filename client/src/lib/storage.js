/**
 * Safe wrapper around localStorage. Some embedded/privacy contexts throw on
 * access; the app must keep working (in-memory) when that happens.
 */
const memory = new Map();

function available() {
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
  get(key) {
    const ls = available();
    if (ls) return ls.getItem(key);
    return memory.get(key) ?? null;
  },
  set(key, value) {
    const ls = available();
    if (ls) ls.setItem(key, value);
    else memory.set(key, value);
  },
  remove(key) {
    const ls = available();
    if (ls) ls.removeItem(key);
    memory.delete(key);
  },
};

export const TOKEN_KEY = 'skillduels.token';
export const THEME_KEY = 'skillduels.theme';
export const SIDEBAR_KEY = 'skillduels.sidebar';
