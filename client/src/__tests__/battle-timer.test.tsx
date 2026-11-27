/**
 * Tests for src/components/battle/Timer.tsx — visible countdown + screen-reader announcements (FR-04, AC-03, NFR-07).
 */
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Timer } from '@/components/battle/Timer';

const T0 = 1_700_000_000_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
});

function digits() {
  return document.querySelector('.timer-digits')!.textContent;
}

function liveRegion() {
  return document.querySelector('[aria-live="polite"]')!;
}

describe('Timer', () => {
  it('renders a labelled role=timer with whole seconds above 10s', () => {
    render(<Timer endsAt={T0 + 15_000} durationMs={15_000} label="Question timer" />);
    const timer = screen.getByRole('timer', { name: 'Question timer' });
    expect(timer).toBeInTheDocument();
    expect(timer).toHaveAttribute('data-testid', 'timer');
    expect(digits()).toBe('15');
    expect(screen.getByText('15 seconds remaining')).toBeInTheDocument();
  });

  it('switches to tenths below 10 seconds and applies warn/urgent classes', () => {
    render(<Timer endsAt={T0 + 15_000} durationMs={15_000} label="t" />);
    const timer = screen.getByRole('timer');
    expect(timer).not.toHaveClass('is-warn');
    expect(timer).not.toHaveClass('is-urgent');

    act(() => {
      vi.advanceTimersByTime(5_100); // 9.9s left
    });
    expect(digits()).toBe('9.9');
    expect(timer).toHaveClass('is-warn');
    expect(timer).not.toHaveClass('is-urgent');

    act(() => {
      vi.advanceTimersByTime(5_000); // 4.9s left
    });
    expect(digits()).toBe('4.9');
    expect(timer).toHaveClass('is-urgent');
    expect(timer).not.toHaveClass('is-warn');
  });

  it('shows 0, is-expired and fires onExpire exactly once when time runs out (AC-03)', () => {
    const onExpire = vi.fn();
    render(<Timer endsAt={T0 + 3_000} durationMs={3_000} label="t" onExpire={onExpire} />);
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    const timer = screen.getByRole('timer');
    expect(timer).toHaveClass('is-expired');
    expect(timer).not.toHaveClass('is-urgent');
    expect(digits()).toBe('0');
    expect(screen.getByText('Time is up')).toBeInTheDocument();
    expect(onExpire).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(digits()).toBe('0');
  });

  it('announces 10s, 5s and time-up once each in a polite live region', () => {
    render(<Timer endsAt={T0 + 12_000} durationMs={12_000} label="t" />);
    expect(liveRegion()).toHaveTextContent('');

    act(() => {
      vi.advanceTimersByTime(2_000); // exactly 10s left -> seconds === 10
    });
    expect(liveRegion()).toHaveTextContent('10 seconds left.');

    act(() => {
      vi.advanceTimersByTime(1_000); // 9s left — no new announcement
    });
    expect(liveRegion()).toHaveTextContent('10 seconds left.');

    act(() => {
      vi.advanceTimersByTime(4_100); // 4.9s left -> seconds === 5
    });
    expect(liveRegion()).toHaveTextContent('5 seconds left.');

    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(liveRegion()).toHaveTextContent('Time is up.');
  });

  it('does not render the live region when announce=false', () => {
    render(<Timer endsAt={T0 + 12_000} durationMs={12_000} label="t" announce={false} />);
    expect(document.querySelector('[aria-live]')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(document.querySelector('[aria-live]')).toBeNull();
  });

  it('resets announcements when a new deadline arrives (next question)', () => {
    const { rerender } = render(<Timer endsAt={T0 + 11_000} durationMs={11_000} label="t" />);
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(liveRegion()).toHaveTextContent('10 seconds left.');

    const now = Date.now();
    rerender(<Timer endsAt={now + 11_000} durationMs={11_000} label="t" />);
    expect(liveRegion()).toHaveTextContent('');
    expect(screen.getByRole('timer')).not.toHaveClass('is-expired');
    expect(digits()).toBe('11');

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(liveRegion()).toHaveTextContent('10 seconds left.');
  });

  it('renders a neutral 0 with no announcements when there is no deadline', () => {
    render(<Timer endsAt={null} durationMs={15_000} label="t" />);
    expect(digits()).toBe('0');
    expect(screen.getByRole('timer')).not.toHaveClass('is-expired');
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(liveRegion()).toHaveTextContent('');
  });

  it('hides the rapidly-changing digits and SVG from assistive tech', () => {
    render(<Timer endsAt={T0 + 15_000} durationMs={15_000} label="t" />);
    expect(document.querySelector('.timer-digits')).toHaveAttribute('aria-hidden', 'true');
    expect(document.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });

  it('draws the arc proportionally to the remaining fraction', () => {
    const size = 96;
    render(<Timer endsAt={T0 + 10_000} durationMs={10_000} label="t" size={size} />);
    const arc = document.querySelector('.timer-arc')!;
    const radius = (size - 8) / 2;
    const circumference = 2 * Math.PI * radius;
    const [dashFull] = arc.getAttribute('stroke-dasharray')!.split(' ').map(Number);
    expect(dashFull).toBeCloseTo(circumference, 5);

    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    const [dashHalf] = arc.getAttribute('stroke-dasharray')!.split(' ').map(Number);
    expect(dashHalf).toBeCloseTo(circumference / 2, 5);
    expect(screen.getByRole('timer')).toHaveStyle({ width: `${size}px`, height: `${size}px` });
  });
});
