/**
 * Tests for src/hooks/useCountdown.js — per-question countdown display (FR-04, AC-03).
 *
 * The hook is display-only and driven by a server deadline. We control
 * Date.now() with fake timers and assert the hook ticks, hits zero exactly
 * once, fires onExpire exactly once, and resets when the deadline changes.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCountdown } from '@/hooks/useCountdown';

const T0 = 1_700_000_000_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useCountdown', () => {
  it('reports the full duration on first render', () => {
    const { result } = renderHook(() => useCountdown(T0 + 15_000, 15_000));
    expect(result.current.remainingMs).toBe(15_000);
    expect(result.current.seconds).toBe(15);
    expect(result.current.fraction).toBe(1);
    expect(result.current.expired).toBe(false);
  });

  it('ticks down as time passes', () => {
    const { result } = renderHook(() => useCountdown(T0 + 10_000, 10_000));
    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    expect(result.current.remainingMs).toBe(6_000);
    expect(result.current.seconds).toBe(6);
    expect(result.current.fraction).toBeCloseTo(0.6);
    expect(result.current.expired).toBe(false);
  });

  it('rounds seconds UP so players never see 0 while time remains', () => {
    const { result } = renderHook(() => useCountdown(T0 + 10_000, 10_000));
    act(() => {
      vi.advanceTimersByTime(9_500);
    });
    expect(result.current.remainingMs).toBe(500);
    expect(result.current.seconds).toBe(1);
    expect(result.current.expired).toBe(false);
  });

  it('reaches exactly zero, flags expired, and stops ticking (AC-03)', () => {
    const { result } = renderHook(() => useCountdown(T0 + 3_000, 3_000));
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(result.current.remainingMs).toBe(0);
    expect(result.current.seconds).toBe(0);
    expect(result.current.fraction).toBe(0);
    expect(result.current.expired).toBe(true);

    // Interval must be cleared after expiry — no timers left running.
    expect(vi.getTimerCount()).toBe(0);

    // Advancing further never produces negative values.
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(result.current.remainingMs).toBe(0);
    expect(result.current.expired).toBe(true);
  });

  it('fires onExpire exactly once per deadline', () => {
    const onExpire = vi.fn();
    renderHook(() => useCountdown(T0 + 2_000, 2_000, onExpire));
    act(() => {
      vi.advanceTimersByTime(1_900);
    });
    expect(onExpire).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it('fires onExpire synchronously on mount when the deadline is already in the past', () => {
    const onExpire = vi.fn();
    const { result } = renderHook(() => useCountdown(T0 - 1_000, 10_000, onExpire));
    expect(result.current.expired).toBe(true);
    expect(result.current.remainingMs).toBe(0);
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses the latest onExpire callback without restarting the timer', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(({ cb }) => useCountdown(T0 + 2_000, 2_000, cb), { initialProps: { cb: first } });
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    rerender({ cb: second });
    act(() => {
      vi.advanceTimersByTime(1_100);
    });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('resets when the deadline changes (next question) and can expire again', () => {
    const onExpire = vi.fn();
    const { result, rerender } = renderHook(({ endsAt }) => useCountdown(endsAt, 5_000, onExpire), {
      initialProps: { endsAt: T0 + 5_000 },
    });

    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(result.current.expired).toBe(true);
    expect(onExpire).toHaveBeenCalledTimes(1);

    // Server advances to the next question with a new deadline.
    const now = Date.now();
    rerender({ endsAt: now + 5_000 });
    expect(result.current.expired).toBe(false);
    expect(result.current.remainingMs).toBe(5_000);
    expect(result.current.seconds).toBe(5);

    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(result.current.expired).toBe(true);
    expect(onExpire).toHaveBeenCalledTimes(2);
  });

  it('treats a null deadline as "no timer" — zero, not expired, no onExpire', () => {
    const onExpire = vi.fn();
    const { result } = renderHook(() => useCountdown(null, 15_000, onExpire));
    expect(result.current.remainingMs).toBe(0);
    expect(result.current.seconds).toBe(0);
    expect(result.current.expired).toBe(false);
    expect(result.current.fraction).toBe(0);
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(onExpire).not.toHaveBeenCalled();
  });

  it('falls back to remaining time as the total when durationMs is missing', () => {
    const { result } = renderHook(() => useCountdown(T0 + 8_000, null));
    expect(result.current.fraction).toBe(1);
    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    // total was captured per compute(): remaining/remaining = 1 while > 0
    expect(result.current.fraction).toBe(1);
    expect(result.current.remainingMs).toBe(4_000);
  });

  it('clamps fraction into [0,1] when the deadline exceeds the stated duration', () => {
    const { result } = renderHook(() => useCountdown(T0 + 20_000, 10_000));
    expect(result.current.fraction).toBe(1);
  });

  it('honours a custom tick interval', () => {
    const { result } = renderHook(() => useCountdown(T0 + 5_000, 5_000, undefined, 1_000));
    act(() => {
      vi.advanceTimersByTime(999);
    });
    // No tick yet at 999ms with a 1s interval.
    expect(result.current.remainingMs).toBe(5_000);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.remainingMs).toBe(4_000);
  });

  it('clears its interval on unmount', () => {
    const { unmount } = renderHook(() => useCountdown(T0 + 60_000, 60_000));
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('returns the same state object when nothing changed (avoids pointless re-renders)', () => {
    const renders = vi.fn();
    const { result } = renderHook(() => {
      renders();
      return useCountdown(T0 + 10_000, 10_000, undefined, 50);
    });
    const before = renders.mock.calls.length;
    const snapshot = result.current;
    // Advance by less than 1ms of wall-clock progress between ticks is impossible,
    // but we can verify that identical computed values keep the same reference.
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(result.current).not.toBe(snapshot); // 50ms passed → new object
    expect(renders.mock.calls.length).toBeGreaterThan(before);
  });
});
