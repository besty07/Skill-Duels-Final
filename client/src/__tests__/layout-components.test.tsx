/**
 * Tests for Dialog (modal a11y), ConnectionStatus (NFR-01/NFR-05 feedback),
 * MatchRow (history), BadgeGrid (FR-10) and RouteAnnouncer (NFR-07).
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BadgeGrid } from '@/components/BadgeGrid';
import { MatchRow } from '@/components/MatchRow';
import { ConnectionStatus } from '@/components/layout/ConnectionStatus';
import { RouteAnnouncer } from '@/components/layout/RouteAnnouncer';
import { Dialog } from '@/components/ui/Dialog';
import { SocketContext } from '@/context/SocketContext';
import type { MatchSummary } from '@/types';
import { makeBadge, makeSocketContext } from './test-utils';

/* ------------------------------------------------------------------ */
/* Dialog                                                              */
/* ------------------------------------------------------------------ */

function DialogHarness({ locked = false, description = 'Are you sure?' }: { locked?: boolean; description?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        open
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Confirm"
        description={description}
        locked={locked}
        footer={
          <>
            <button type="button" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button type="button" data-autofocus>
              Confirm
            </button>
          </>
        }
      >
        <p>Body</p>
      </Dialog>
    </div>
  );
}

describe('Dialog', () => {
  it('renders nothing while closed', () => {
    render(<DialogHarness />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('is a labelled, described modal that moves focus to the autofocus element', async () => {
    render(<DialogHarness />);
    await userEvent.click(screen.getByRole('button', { name: 'open' }));
    const dialog = screen.getByRole('dialog', { name: 'Confirm' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleDescription('Are you sure?');
    expect(screen.getByRole('button', { name: 'Confirm' })).toHaveFocus();
    expect(document.body.style.overflow).toBe('hidden');
  });

  it('closes via the close button, Escape and backdrop, restoring focus and scroll', async () => {
    render(<DialogHarness />);
    const opener = screen.getByRole('button', { name: 'open' });

    await userEvent.click(opener);
    await userEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
    expect(document.body.style.overflow).toBe('');

    await userEvent.click(opener);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await userEvent.click(opener);
    await userEvent.pointer({ keys: '[MouseLeft]', target: document.querySelector('.dialog-backdrop')! });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('clicking inside the panel does not close it', async () => {
    render(<DialogHarness />);
    await userEvent.click(screen.getByRole('button', { name: 'open' }));
    await userEvent.click(screen.getByText('Body'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('when locked: no close button, Escape and backdrop are ignored', async () => {
    render(<DialogHarness locked />);
    await userEvent.click(screen.getByRole('button', { name: 'open' }));
    expect(screen.queryByRole('button', { name: 'Close dialog' })).not.toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await userEvent.pointer({ keys: '[MouseLeft]', target: document.querySelector('.dialog-backdrop')! });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('omits aria-describedby without a description', async () => {
    render(<DialogHarness description="" />);
    await userEvent.click(screen.getByRole('button', { name: 'open' }));
    expect(screen.getByRole('dialog')).not.toHaveAttribute('aria-describedby');
  });
});

/* ------------------------------------------------------------------ */
/* ConnectionStatus                                                    */
/* ------------------------------------------------------------------ */

describe('ConnectionStatus', () => {
  function renderStatus(overrides: Parameters<typeof makeSocketContext>[0]) {
    const value = makeSocketContext(overrides);
    render(
      <MemoryRouter>
        <SocketContext.Provider value={value}>
          <ConnectionStatus />
        </SocketContext.Provider>
      </MemoryRouter>,
    );
    return value;
  }

  it('is a persistent polite status region reflecting the current state', () => {
    renderStatus({ status: 'connected' });
    const region = screen.getByTestId('connection-status');
    expect(region).toHaveAttribute('role', 'status');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toHaveAttribute('data-status', 'connected');
  });

  it('shows a Live tag when connected', () => {
    renderStatus({ status: 'connected' });
    expect(screen.getByText('Live')).toHaveClass('tag-success');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('renders an empty region when offline (signed out)', () => {
    renderStatus({ status: 'offline' });
    expect(screen.getByTestId('connection-status')).toBeEmptyDOMElement();
  });

  it.each([
    ['connecting', 0, 'Connecting…'],
    ['reconnecting', 1, 'Reconnecting…'],
    ['reconnecting', 3, 'Reconnecting (attempt 3)…'],
  ] as const)('renders a retry button for %s (attempts=%i)', async (status, attempts, label) => {
    const value = renderStatus({ status, attempts });
    const btn = screen.getByRole('button', { name: `${label} Retry connection` });
    expect(btn).toHaveClass('tag-error');
    await userEvent.click(btn);
    expect(value.reconnectNow).toHaveBeenCalledTimes(1);
  });

  it('links to the login page when the session expired', () => {
    renderStatus({ status: 'unauthorized' });
    const link = screen.getByRole('link', { name: /Session expired — sign in/ });
    expect(link).toHaveAttribute('href', '/login');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

/* ------------------------------------------------------------------ */
/* MatchRow                                                            */
/* ------------------------------------------------------------------ */

describe('MatchRow', () => {
  const now = Date.now();
  const base: MatchSummary = {
    id: 'm1',
    status: 'finished',
    category: { id: 'c1', name: 'Logic' },
    questionCount: 5,
    players: [
      { userId: 'u1', username: 'ada', score: 300, correctCount: 3, xpEarned: 60 },
      { userId: 'u2', username: 'bob', score: 200, correctCount: 2, xpEarned: 20 },
    ],
    winnerId: 'u1',
    draw: false,
    endReason: 'completed',
    startedAt: now - 10 * 60_000,
    finishedAt: now - 5 * 60_000,
  };

  function renderRow(match: MatchSummary, userId = 'u1') {
    return render(
      <MemoryRouter>
        <ul>
          <MatchRow match={match} userId={userId} />
        </ul>
      </MemoryRouter>,
    );
  }

  it('renders a win with an accessible summary link to the review page', () => {
    renderRow(base);
    const link = screen.getByRole('link', { name: 'Victory against bob in Logic, 300 to 200' });
    expect(link).toHaveAttribute('href', '/matches/m1');
    expect(screen.getByText('Victory')).toHaveClass('tag-success');
    expect(screen.getByText('vs bob')).toBeInTheDocument();
    expect(screen.getByText(/Logic · 5 questions · 5m ago/)).toBeInTheDocument();
    expect(screen.getByText('+60 XP')).toBeInTheDocument();
    expect(screen.getByTestId('row-match-m1')).toBeInTheDocument();
  });

  it('renders the loss perspective for the other player', () => {
    renderRow(base, 'u2');
    expect(screen.getByRole('link', { name: 'Defeat against ada in Logic, 200 to 300' })).toBeInTheDocument();
    expect(screen.getByText('Defeat')).toHaveClass('tag-error');
    expect(screen.getByText('+20 XP')).toBeInTheDocument();
  });

  it('renders draws, forfeits, abandoned and in-progress matches', () => {
    const { unmount } = renderRow({ ...base, draw: true, winnerId: null });
    expect(screen.getByText('Draw')).toBeInTheDocument();
    unmount();

    const second = renderRow({ ...base, endReason: 'forfeit' });
    expect(screen.getByText(/· forfeit/)).toBeInTheDocument();
    second.unmount();

    const third = renderRow({ ...base, status: 'abandoned' });
    expect(screen.getByText('Abandoned')).toBeInTheDocument();
    third.unmount();

    renderRow({ ...base, status: 'active', finishedAt: null });
    expect(screen.getByText('In progress')).toBeInTheDocument();
    expect(screen.getByRole('link')).toHaveAttribute('href', '/battle/m1');
    expect(screen.getByText(/10m ago/)).toBeInTheDocument(); // falls back to startedAt
  });
});

/* ------------------------------------------------------------------ */
/* BadgeGrid                                                           */
/* ------------------------------------------------------------------ */

describe('BadgeGrid', () => {
  it('lists earned badges with their earned date', () => {
    render(<BadgeGrid badges={[makeBadge({ key: 'a', name: 'Alpha', earnedAt: Date.UTC(2026, 0, 2, 10, 0) })]} />);
    const list = screen.getByRole('list', { name: 'Badges' });
    expect(list).toBeInTheDocument();
    const card = screen.getByTestId('badge-a');
    expect(card).toHaveClass('is-earned');
    expect(card).toHaveTextContent('Alpha');
    expect(card).toHaveTextContent(/Earned/);
    expect(screen.queryByText('(locked)')).not.toBeInTheDocument();
  });

  it('renders the full catalog with locked entries announced to assistive tech', () => {
    render(<BadgeGrid badges={[makeBadge({ key: 'a', name: 'Alpha' })]} catalog={[makeBadge({ key: 'a', name: 'Alpha' }), makeBadge({ key: 'b', name: 'Beta' })]} />);
    expect(screen.getByTestId('badge-a')).toHaveClass('is-earned');
    const locked = screen.getByTestId('badge-b');
    expect(locked).toHaveClass('is-locked');
    expect(locked).toHaveTextContent('(locked)');
  });

  it('hides the earned date in compact mode', () => {
    render(<BadgeGrid badges={[makeBadge({ key: 'a', earnedAt: Date.now() })]} compact />);
    expect(screen.queryByText(/Earned/)).not.toBeInTheDocument();
    expect(screen.getByRole('list')).toHaveClass('badge-grid-compact');
  });

  it('renders an empty list gracefully', () => {
    render(<BadgeGrid badges={[]} />);
    expect(screen.getByRole('list')).toBeEmptyDOMElement();
  });
});

/* ------------------------------------------------------------------ */
/* RouteAnnouncer                                                      */
/* ------------------------------------------------------------------ */

describe('RouteAnnouncer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function App() {
    return (
      <MemoryRouter initialEntries={['/a']}>
        <RouteAnnouncer />
        <nav>
          <Link to="/b">go b</Link>
        </nav>
        <main>
          <Routes>
            <Route path="/a" element={<h1>Page A</h1>} />
            <Route path="/b" element={<h1>Page B</h1>} />
          </Routes>
        </main>
      </MemoryRouter>
    );
  }

  it('stays silent on initial load, then announces and focuses the new h1 after navigation', () => {
    render(<App />);
    const live = document.querySelector('[aria-live="polite"]')!;
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(live).toHaveTextContent('');

    fireEvent.click(screen.getByRole('link', { name: 'go b' }));
    act(() => {
      vi.advanceTimersByTime(100);
    });
    const h1 = screen.getByRole('heading', { name: 'Page B' });
    expect(live).toHaveTextContent('Navigated to Page B');
    expect(h1).toHaveAttribute('tabindex', '-1');
    expect(h1).toHaveFocus();
  });
});
