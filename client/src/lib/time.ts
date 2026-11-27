/**
 * Clock helpers. The server is authoritative for every deadline; the client only
 * renders `phaseEndsAt - now`, where `now` is corrected by the measured offset
 * between the server clock and the local clock.
 */

let clockOffset = 0; // serverTime - Date.now()

/** Record a server timestamp received "just now" to refine the offset estimate. */
export function sampleServerTime(serverTime: number | undefined | null): void {
  if (typeof serverTime !== 'number' || !Number.isFinite(serverTime)) return;
  const sample = serverTime - Date.now();
  // Exponential smoothing; first sample is taken verbatim.
  clockOffset = clockOffset === 0 ? sample : Math.round(clockOffset * 0.7 + sample * 0.3);
}

export function getClockOffset(): number {
  return clockOffset;
}

/** Local estimate of the server's current time. */
export function serverNow(): number {
  return Date.now() + clockOffset;
}

/** Milliseconds remaining until a server deadline (never negative). */
export function msRemaining(endsAt: number | null | undefined, now: number = serverNow()): number {
  if (typeof endsAt !== 'number') return 0;
  return Math.max(0, endsAt - now);
}

/** "12.4" style seconds with one decimal for short timers. */
export function formatSeconds(ms: number, decimals = 0): string {
  const safe = Math.max(0, ms);
  if (decimals <= 0) return String(Math.ceil(safe / 1000));
  return (safe / 1000).toFixed(decimals);
}

/** mm:ss for longer durations. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** Human-friendly relative time: "just now", "4m ago", "3d ago". */
export function timeAgo(timestamp: number | null | undefined, now: number = Date.now()): string {
  if (!timestamp) return '—';
  const diff = Math.max(0, now - timestamp);
  const s = Math.floor(diff / 1000);
  if (s < 45) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  const w = Math.floor(d / 7);
  if (w < 5) return `${w}w ago`;
  return new Date(timestamp).toLocaleDateString();
}

export function formatDate(timestamp: number | null | undefined): string {
  if (!timestamp) return '—';
  return new Date(timestamp).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** 1.2s / 850ms style response-time formatting. */
export function formatResponseTime(ms: number | null | undefined): string {
  if (typeof ms !== 'number') return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}
