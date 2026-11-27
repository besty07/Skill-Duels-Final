import { useEffect, useRef, useState } from 'react';
import { msRemaining, serverNow } from '@/lib/time';

export interface Countdown {
  /** Milliseconds left until the deadline (0 when expired or no deadline). */
  remainingMs: number;
  /** 0–1 fraction of the total duration that is still left. */
  fraction: number;
  /** Whole seconds left, rounded up — what players read. */
  seconds: number;
  expired: boolean;
}

function compute(endsAt: number | null | undefined, durationMs: number | null | undefined): Countdown {
  const remaining = msRemaining(endsAt, serverNow());
  const total = durationMs && durationMs > 0 ? durationMs : remaining;
  return {
    remainingMs: remaining,
    fraction: total > 0 ? Math.min(1, Math.max(0, remaining / total)) : 0,
    seconds: Math.ceil(remaining / 1000),
    expired: typeof endsAt === 'number' && remaining <= 0,
  };
}

function same(a: Countdown, b: Countdown): boolean {
  return a.remainingMs === b.remainingMs && a.expired === b.expired && a.seconds === b.seconds;
}

/**
 * Display-only countdown driven by a server deadline. The server closes the
 * question regardless of what this timer says; `onExpire` fires once per
 * deadline so the UI can lock inputs while it waits for the next phase.
 *
 * The value is recomputed synchronously when the deadline changes, so a
 * component never renders stale digits from the previous question.
 */
export function useCountdown(
  endsAt: number | null | undefined,
  durationMs: number | null | undefined,
  onExpire?: () => void,
  tickMs = 100,
): Countdown {
  const key = `${endsAt ?? 'none'}:${durationMs ?? 'none'}`;
  const [snapshot, setSnapshot] = useState(() => ({ key, value: compute(endsAt, durationMs) }));
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;

  // Derive fresh state during render when the deadline changes (React's
  // documented pattern for props-derived state).
  let current = snapshot.value;
  if (snapshot.key !== key) {
    current = compute(endsAt, durationMs);
    setSnapshot({ key, value: current });
  }

  useEffect(() => {
    let fired = false;
    const update = (): boolean => {
      const next = compute(endsAt, durationMs);
      setSnapshot((prev) => (prev.key === key && same(prev.value, next) ? prev : { key, value: next }));
      if (next.expired && !fired) {
        fired = true;
        onExpireRef.current?.();
      }
      return next.expired;
    };
    if (update()) return;
    const id = window.setInterval(() => {
      if (update()) window.clearInterval(id);
    }, tickMs);
    return () => window.clearInterval(id);
  }, [key, endsAt, durationMs, tickMs]);

  return current;
}
