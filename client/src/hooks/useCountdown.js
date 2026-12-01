import { useEffect, useRef, useState } from 'react';
import { msRemaining, serverNow } from '@/lib/time';

function compute(endsAt, durationMs) {
  const remaining = msRemaining(endsAt, serverNow());
  const total = durationMs && durationMs > 0 ? durationMs : remaining;
  return {
    remainingMs: remaining,
    fraction: total > 0 ? Math.min(1, Math.max(0, remaining / total)) : 0,
    seconds: Math.ceil(remaining / 1000),
    expired: typeof endsAt === 'number' && remaining <= 0,
  };
}

function same(a, b) {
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
  endsAt,
  durationMs,
  onExpire,
  tickMs = 100,
) {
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
    const update = () => {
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
