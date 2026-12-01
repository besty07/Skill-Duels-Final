/**
 * Shared Vitest setup for client/src/__tests__.
 *
 * vite.config.js points `test.setupFiles` at this file.
 */
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';

// Fresh storage + timers for every test; many modules read localStorage.
beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

// One hook so the order is explicit: unmount React trees FIRST (flushing any
// pending state updates while mocks are still in place), then reset timers and
// mocks. Vitest 2 runs afterEach hooks in reverse registration order and
// vi.restoreAllMocks() also resets vi.fn() implementations, so two separate
// hooks would reset mocks before the unmount flush and leak harness errors.
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// jsdom lacks a few browser APIs that layout/animation code commonly touches.
if (!window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

if (!('ResizeObserver' in window)) {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperty(window, 'ResizeObserver', { writable: true, value: ResizeObserverStub });
}

if (!('scrollTo' in window) || typeof window.scrollTo !== 'function') {
  Object.defineProperty(window, 'scrollTo', { writable: true, value: () => {} });
}

if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}
