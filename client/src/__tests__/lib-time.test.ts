/**
 * Unit tests for src/lib/time.ts — countdown/timer maths (FR-04, AC-03).
 *
 * `clockOffset` is module-level state, so tests that touch it re-import the
 * module through vi.resetModules() to start from a clean slate.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatClock, formatResponseTime, formatSeconds, msRemaining, timeAgo, formatDate } from '@/lib/time';

async function freshTime() {
  vi.resetModules();
  return import('@/lib/time');
}

describe('formatSeconds', () => {
  it('rounds UP to the next whole second so the display never shows 0 while time remains', () => {
    expect(formatSeconds(10_000)).toBe('10');
    expect(formatSeconds(9_999)).toBe('10');
    expect(formatSeconds(9_001)).toBe('10');
    expect(formatSeconds(1)).toBe('1');
  });

  it('shows 0 only when nothing remains', () => {
    expect(formatSeconds(0)).toBe('0');
  });

  it('clamps negative values to 0', () => {
    expect(formatSeconds(-500)).toBe('0');
    expect(formatSeconds(-500, 1)).toBe('0.0');
  });

  it('supports one-decimal display for short timers', () => {
    expect(formatSeconds(12_400, 1)).toBe('12.4');
    expect(formatSeconds(12_449, 1)).toBe('12.4');
    expect(formatSeconds(12_460, 1)).toBe('12.5');
    expect(formatSeconds(0, 1)).toBe('0.0');
  });
});

describe('formatClock', () => {
  it('formats mm:ss with zero padding', () => {
    expect(formatClock(0)).toBe('00:00');
    expect(formatClock(1_000)).toBe('00:01');
    expect(formatClock(59_000)).toBe('00:59');
    expect(formatClock(60_000)).toBe('01:00');
    expect(formatClock(61_000)).toBe('01:01');
    expect(formatClock(600_000)).toBe('10:00');
  });

  it('rounds up partial seconds', () => {
    expect(formatClock(59_001)).toBe('01:00');
    expect(formatClock(500)).toBe('00:01');
  });

  it('clamps negatives to 00:00', () => {
    expect(formatClock(-10)).toBe('00:00');
  });

  it('handles > 99 minutes without truncating', () => {
    expect(formatClock(100 * 60_000)).toBe('100:00');
  });
});

describe('msRemaining', () => {
  it('returns the positive distance to the deadline', () => {
    expect(msRemaining(10_000, 4_000)).toBe(6_000);
  });

  it('never returns a negative number once the deadline has passed (AC-03)', () => {
    expect(msRemaining(4_000, 10_000)).toBe(0);
    expect(msRemaining(4_000, 4_000)).toBe(0);
  });

  it('treats missing deadlines as already expired', () => {
    expect(msRemaining(null, 1_000)).toBe(0);
    expect(msRemaining(undefined, 1_000)).toBe(0);
  });

  it('defaults `now` to the offset-corrected server clock', async () => {
    const t = await freshTime();
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    expect(t.msRemaining(130_000)).toBe(30_000);
    // Server is 5s ahead of us: deadline is closer than Date.now() suggests.
    t.sampleServerTime(105_000);
    expect(t.msRemaining(130_000)).toBe(25_000);
  });
});

describe('server clock offset', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts at zero offset so serverNow() === Date.now()', async () => {
    const t = await freshTime();
    expect(t.getClockOffset()).toBe(0);
    expect(t.serverNow()).toBe(1_000_000);
  });

  it('takes the first sample verbatim', async () => {
    const t = await freshTime();
    t.sampleServerTime(1_002_000);
    expect(t.getClockOffset()).toBe(2_000);
    expect(t.serverNow()).toBe(1_002_000);
  });

  it('smooths subsequent samples (70% old / 30% new)', async () => {
    const t = await freshTime();
    t.sampleServerTime(1_002_000); // offset 2000
    t.sampleServerTime(1_001_000); // sample 1000 -> 0.7*2000 + 0.3*1000 = 1700
    expect(t.getClockOffset()).toBe(1_700);
  });

  it('ignores non-numeric / non-finite samples', async () => {
    const t = await freshTime();
    t.sampleServerTime(undefined);
    t.sampleServerTime(null);
    t.sampleServerTime(Number.NaN);
    t.sampleServerTime(Number.POSITIVE_INFINITY);
    expect(t.getClockOffset()).toBe(0);
  });

  it('a negative offset (server behind local) is also applied', async () => {
    const t = await freshTime();
    t.sampleServerTime(999_000);
    expect(t.getClockOffset()).toBe(-1_000);
    expect(t.serverNow()).toBe(999_000);
  });
});

describe('timeAgo', () => {
  const now = Date.UTC(2026, 9, 6, 12, 0, 0);

  it('returns a dash for missing timestamps', () => {
    expect(timeAgo(null, now)).toBe('—');
    expect(timeAgo(undefined, now)).toBe('—');
    expect(timeAgo(0, now)).toBe('—');
  });

  it('says "just now" for anything under 45s, including future timestamps', () => {
    expect(timeAgo(now, now)).toBe('just now');
    expect(timeAgo(now - 44_000, now)).toBe('just now');
    expect(timeAgo(now + 60_000, now)).toBe('just now');
  });

  it('formats minutes, hours, days and weeks', () => {
    expect(timeAgo(now - 45_000, now)).toBe('0m ago');
    expect(timeAgo(now - 4 * 60_000, now)).toBe('4m ago');
    expect(timeAgo(now - 59 * 60_000, now)).toBe('59m ago');
    expect(timeAgo(now - 60 * 60_000, now)).toBe('1h ago');
    expect(timeAgo(now - 23 * 3_600_000, now)).toBe('23h ago');
    expect(timeAgo(now - 24 * 3_600_000, now)).toBe('1d ago');
    expect(timeAgo(now - 6 * 86_400_000, now)).toBe('6d ago');
    expect(timeAgo(now - 7 * 86_400_000, now)).toBe('1w ago');
    expect(timeAgo(now - 34 * 86_400_000, now)).toBe('4w ago');
  });

  it('falls back to a locale date for 5+ weeks', () => {
    const ts = now - 40 * 86_400_000;
    expect(timeAgo(ts, now)).toBe(new Date(ts).toLocaleDateString());
  });
});

describe('formatDate', () => {
  it('returns a dash for missing values and a non-empty string otherwise', () => {
    expect(formatDate(null)).toBe('—');
    expect(formatDate(undefined)).toBe('—');
    expect(formatDate(0)).toBe('—');
    const out = formatDate(Date.UTC(2026, 9, 6, 12, 0, 0));
    expect(out).not.toBe('—');
    expect(out.length).toBeGreaterThan(0);
  });
});

describe('formatResponseTime', () => {
  it('uses ms below a second and one-decimal seconds above', () => {
    expect(formatResponseTime(850)).toBe('850ms');
    expect(formatResponseTime(849.6)).toBe('850ms');
    expect(formatResponseTime(999)).toBe('999ms');
    expect(formatResponseTime(1_000)).toBe('1.0s');
    expect(formatResponseTime(1_250)).toBe('1.3s');
    expect(formatResponseTime(12_000)).toBe('12.0s');
  });

  it('returns a dash for missing values', () => {
    expect(formatResponseTime(null)).toBe('—');
    expect(formatResponseTime(undefined)).toBe('—');
  });
});
