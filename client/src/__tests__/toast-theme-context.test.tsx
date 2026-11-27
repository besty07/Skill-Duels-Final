/**
 * Tests for ToastContext (visible feedback — NFR-05) and ThemeContext (persistence via storage).
 */
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider, useTheme } from '@/context/ThemeContext';
import { ToastProvider, useToast } from '@/context/ToastContext';
import { THEME_KEY } from '@/lib/storage';

/* ------------------------------------------------------------------ */
/* Toasts                                                              */
/* ------------------------------------------------------------------ */

function ToastHarness() {
  const { notify, toasts } = useToast();
  return (
    <div>
      <button type="button" onClick={() => notify({ kind: 'success', title: 'Saved', description: 'All good' })}>
        success
      </button>
      <button type="button" onClick={() => notify({ kind: 'error', title: 'Failed' })}>
        error
      </button>
      <button type="button" onClick={() => notify({ kind: 'info', title: 'Sticky', durationMs: 0 })}>
        sticky
      </button>
      <span data-testid="count">{toasts.length}</span>
    </div>
  );
}

describe('ToastProvider', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('throws when useToast is used outside the provider', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => useToast())).toThrow(/inside ToastProvider/);
    spy.mockRestore();
  });

  it('renders a polite live region for notifications', () => {
    render(
      <ToastProvider>
        <ToastHarness />
      </ToastProvider>,
    );
    const region = screen.getByLabelText('Notifications');
    expect(region).toHaveAttribute('aria-live', 'polite');
  });

  it('shows success toasts as role=status and error toasts as role=alert', async () => {
    render(
      <ToastProvider>
        <ToastHarness />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'success' }));
    expect(screen.getByRole('status')).toHaveTextContent('Saved');
    expect(screen.getByRole('status')).toHaveTextContent('All good');

    fireEvent.click(screen.getByRole('button', { name: 'error' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Failed');
    expect(screen.getByTestId('count')).toHaveTextContent('2');
  });

  it('auto-dismisses after the default duration (4.5s)', async () => {
    render(
      <ToastProvider>
        <ToastHarness />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'success' }));
    expect(screen.getByTestId('count')).toHaveTextContent('1');
    act(() => {
      vi.advanceTimersByTime(4_499);
    });
    expect(screen.getByTestId('count')).toHaveTextContent('1');
    act(() => {
      vi.advanceTimersByTime(2);
    });
    expect(screen.getByTestId('count')).toHaveTextContent('0');
  });

  it('keeps durationMs=0 toasts until dismissed manually', async () => {
    render(
      <ToastProvider>
        <ToastHarness />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'sticky' }));
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByText('Sticky')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.queryByText('Sticky')).not.toBeInTheDocument();
    expect(screen.getByTestId('count')).toHaveTextContent('0');
  });

  it('caps the stack at 4 visible toasts (drops the oldest)', async () => {
    render(
      <ToastProvider>
        <ToastHarness />
      </ToastProvider>,
    );
    for (let i = 0; i < 6; i++) {
      fireEvent.click(screen.getByRole('button', { name: 'sticky' }));
    }
    expect(screen.getByTestId('count')).toHaveTextContent('4');
  });

  it('notify returns an id that dismiss() accepts', () => {
    const { result } = renderHook(() => useToast(), {
      wrapper: ({ children }: { children: ReactNode }) => <ToastProvider>{children}</ToastProvider>,
    });
    let id = 0;
    act(() => {
      id = result.current.notify({ kind: 'info', title: 'Hi', durationMs: 0 });
    });
    expect(result.current.toasts.map((t) => t.id)).toEqual([id]);
    act(() => {
      result.current.dismiss(id);
    });
    expect(result.current.toasts).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Theme                                                               */
/* ------------------------------------------------------------------ */

describe('ThemeProvider', () => {
  const wrapper = ({ children }: { children: ReactNode }) => <ThemeProvider>{children}</ThemeProvider>;

  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  it('throws when useTheme is used outside the provider', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => useTheme())).toThrow(/inside ThemeProvider/);
    spy.mockRestore();
  });

  it('defaults to light when the OS has no dark preference and sets data-theme on <html>', () => {
    const { result } = renderHook(() => useTheme(), { wrapper });
    expect(result.current.theme).toBe('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  it('restores a saved theme from storage', () => {
    window.localStorage.setItem(THEME_KEY, 'dark');
    const { result } = renderHook(() => useTheme(), { wrapper });
    expect(result.current.theme).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('ignores garbage in storage', () => {
    window.localStorage.setItem(THEME_KEY, 'neon');
    const { result } = renderHook(() => useTheme(), { wrapper });
    expect(result.current.theme).toBe('light');
  });

  it('follows the OS dark preference when nothing is saved', () => {
    const original = window.matchMedia;
    window.matchMedia = ((q: string) => ({
      matches: q.includes('dark'),
      media: q,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
    try {
      const { result } = renderHook(() => useTheme(), { wrapper });
      expect(result.current.theme).toBe('dark');
    } finally {
      window.matchMedia = original;
    }
  });

  it('toggleTheme flips and persists the choice', () => {
    const { result } = renderHook(() => useTheme(), { wrapper });
    act(() => {
      result.current.toggleTheme();
    });
    expect(result.current.theme).toBe('dark');
    expect(window.localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    act(() => {
      result.current.toggleTheme();
    });
    expect(result.current.theme).toBe('light');
    expect(window.localStorage.getItem(THEME_KEY)).toBe('light');
  });

  it('setTheme sets an explicit value', () => {
    const { result } = renderHook(() => useTheme(), { wrapper });
    act(() => {
      result.current.setTheme('dark');
    });
    expect(result.current.theme).toBe('dark');
  });
});
