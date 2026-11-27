import { useEffect, useRef, useState } from 'react';
import { useCountdown } from '@/hooks/useCountdown';

interface TimerProps {
  endsAt: number | null | undefined;
  durationMs: number | null | undefined;
  /** Short label for assistive tech, e.g. "Question timer". */
  label: string;
  size?: number;
  onExpire?: () => void;
  /** Announce thresholds in a polite live region (default true). */
  announce?: boolean;
}

/**
 * Circular countdown. Digits are aria-hidden (they change every 100 ms);
 * a separate polite live region announces only 10 s, 5 s and time-up.
 */
export function Timer({ endsAt, durationMs, label, size = 96, onExpire, announce = true }: TimerProps) {
  const { remainingMs, fraction, seconds, expired } = useCountdown(endsAt, durationMs, onExpire);
  const [message, setMessage] = useState('');
  const announced = useRef<Set<string>>(new Set());

  useEffect(() => {
    announced.current = new Set();
    setMessage('');
  }, [endsAt]);

  useEffect(() => {
    if (!announce || typeof endsAt !== 'number') return;
    const say = (key: string, text: string) => {
      if (announced.current.has(key)) return;
      announced.current.add(key);
      setMessage(text);
    };
    if (expired) say('zero', 'Time is up.');
    else if (seconds === 5) say('five', '5 seconds left.');
    else if (seconds === 10) say('ten', '10 seconds left.');
  }, [seconds, expired, announce, endsAt]);

  const radius = (size - 8) / 2;
  const circumference = 2 * Math.PI * radius;
  const dash = circumference * fraction;
  const urgent = remainingMs > 0 && remainingMs <= 5000;
  const warn = remainingMs > 5000 && remainingMs <= 10000;
  const hasDeadline = typeof endsAt === 'number';
  const display = !hasDeadline || remainingMs <= 0 ? '0' : remainingMs >= 10000 ? String(seconds) : (remainingMs / 1000).toFixed(1);

  return (
    <div className={`timer ${urgent ? 'is-urgent' : warn ? 'is-warn' : ''} ${expired ? 'is-expired' : ''}`} role="timer" aria-label={label} data-testid="timer" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle className="timer-track" cx={size / 2} cy={size / 2} r={radius} />
        <circle className="timer-arc" cx={size / 2} cy={size / 2} r={radius} strokeDasharray={`${dash} ${circumference}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      <span className="timer-digits mono" aria-hidden="true">
        {expired ? '0' : display}
      </span>
      <span className="visually-hidden">{expired ? 'Time is up' : `${seconds} seconds remaining`}</span>
      {announce && (
        <span className="visually-hidden" aria-live="polite" aria-atomic="true">
          {message}
        </span>
      )}
    </div>
  );
}
