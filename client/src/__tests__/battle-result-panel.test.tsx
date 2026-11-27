/**
 * Tests for src/components/battle/ResultPanel.tsx — post-match result screen (AC-04, FR-02, FR-10).
 */
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { ResultPanel } from '@/components/battle/ResultPanel';
import type { MatchResult, MatchState } from '@/types';
import { makeBadge, makeMatchResult, makeMatchState, makeResultPlayer } from './test-utils';

function renderPanel(result: MatchResult, { userId = 'user-1', state = makeMatchState({ status: 'finished', phase: 'finished', result }), categoryId }: { userId?: string; state?: MatchState | null; categoryId?: string } = {}) {
  return render(
    <MemoryRouter>
      <ResultPanel result={result} state={state} userId={userId} matchId="match-1" categoryId={categoryId} />
    </MemoryRouter>,
  );
}

describe('ResultPanel', () => {
  it('renders a victory headline, both final scores and correct counts for the winner', () => {
    renderPanel(makeMatchResult());
    expect(screen.getByTestId('result-panel')).toHaveClass('result-win');
    expect(screen.getByTestId('text-outcome')).toHaveTextContent('You won the duel');
    expect(screen.getByText(/Your XP and rank have been updated/)).toBeInTheDocument();
    expect(screen.getByTestId('score-final-me')).toHaveTextContent('420');
    expect(screen.getByTestId('score-final-opponent')).toHaveTextContent('210');
    expect(screen.getByText('4/5 correct')).toBeInTheDocument();
    expect(screen.getByText('2/5 correct')).toBeInTheDocument();
    expect(screen.getByText('bob')).toBeInTheDocument();
    expect(screen.getByText(/Duel complete · Logic/)).toBeInTheDocument();
  });

  it('renders the loser perspective for the other player', () => {
    renderPanel(makeMatchResult(), { userId: 'user-2' });
    expect(screen.getByTestId('result-panel')).toHaveClass('result-loss');
    expect(screen.getByTestId('text-outcome')).toHaveTextContent('Lost this one');
    expect(screen.getByText(/Every duel still pays/)).toBeInTheDocument();
    expect(screen.getByTestId('score-final-me')).toHaveTextContent('210');
    expect(screen.getByTestId('score-final-opponent')).toHaveTextContent('420');
    expect(screen.getByText('ada')).toBeInTheDocument();
  });

  it('renders a draw', () => {
    const result = makeMatchResult({
      winnerId: null,
      draw: true,
      players: [
        makeResultPlayer({ userId: 'user-1', username: 'ada', score: 300, correctCount: 3, outcome: 'draw', xpEarned: 30, xpBefore: 100, xpAfter: 130, tierBefore: 'Bronze', tierAfter: 'Bronze' }),
        makeResultPlayer({ userId: 'user-2', username: 'bob', score: 300, correctCount: 3, outcome: 'draw', xpEarned: 30, xpBefore: 100, xpAfter: 130, tierBefore: 'Bronze', tierAfter: 'Bronze' }),
      ],
    });
    renderPanel(result);
    expect(screen.getByTestId('result-panel')).toHaveClass('result-draw');
    expect(screen.getByTestId('text-outcome')).toHaveTextContent('Dead heat');
    expect(screen.getByText('DRAW')).toBeInTheDocument();
    expect(screen.getByText(/Identical scores/)).toBeInTheDocument();
  });

  it('shows the XP delta, before → after and breakdown lines (AC-04)', () => {
    renderPanel(makeMatchResult());
    expect(screen.getByTestId('text-xp-earned')).toHaveTextContent('+80');
    expect(screen.getByText('1,200 → 1,280 XP')).toBeInTheDocument();
    const list = document.querySelector('.xp-breakdown')!;
    const items = within(list as HTMLElement).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Correct answers');
    expect(items[0]).toHaveTextContent('+40');
    expect(items[1]).toHaveTextContent('Victory bonus');
    expect(items[1]).toHaveTextContent('+40');
  });

  it('shows the current tier when unchanged and a promotion tag when it changed', () => {
    const { unmount } = renderPanel(makeMatchResult());
    expect(screen.getByText('Silver')).toHaveClass('tag-outline');
    unmount();

    const promoted = makeMatchResult();
    promoted.players[0] = { ...promoted.players[0], xpBefore: 1_450, xpAfter: 1_530, tierBefore: 'Silver', tierAfter: 'Gold' };
    renderPanel(promoted);
    const tag = screen.getByText(/Silver → Gold/);
    expect(tag.closest('.tag')).toHaveClass('tag-gold');
  });

  it('lists newly earned badges (FR-10)', () => {
    const result = makeMatchResult();
    result.players[0] = { ...result.players[0], newBadges: [makeBadge({ key: 'first-win', name: 'First Blood' }), makeBadge({ key: 'streak-3', name: 'Hat-trick' })] };
    renderPanel(result);
    expect(screen.getByText('New badges')).toBeInTheDocument();
    expect(screen.getByTestId('badge-first-win')).toHaveTextContent('First Blood');
    expect(screen.getByTestId('badge-streak-3')).toHaveTextContent('Hat-trick');
  });

  it('uses singular "New badge" for one badge and omits the section when none', () => {
    const one = makeMatchResult();
    one.players[0] = { ...one.players[0], newBadges: [makeBadge()] };
    const { unmount } = renderPanel(one);
    expect(screen.getByText('New badge')).toBeInTheDocument();
    unmount();

    renderPanel(makeMatchResult());
    expect(screen.queryByText(/New badge/)).not.toBeInTheDocument();
  });

  it('describes a forfeit from each side', () => {
    const forfeit = makeMatchResult({ endReason: 'forfeit' });
    const { unmount } = renderPanel(forfeit, { userId: 'user-2' }); // I lost by forfeiting
    expect(screen.getByTestId('text-outcome')).toHaveTextContent('You forfeited');
    expect(screen.getByText(/You left the duel early/)).toBeInTheDocument();
    expect(screen.getByText('forfeit')).toBeInTheDocument(); // eyebrow shows the reason
    unmount();

    renderPanel(forfeit, { userId: 'user-1' });
    expect(screen.getByTestId('text-outcome')).toHaveTextContent('Opponent forfeited');
  });

  it('describes an abandoned match', () => {
    renderPanel(makeMatchResult({ endReason: 'abandoned' }));
    expect(screen.getByTestId('text-outcome')).toHaveTextContent('Match abandoned');
  });

  it('links to play again (with category), review, and dashboard', () => {
    renderPanel(makeMatchResult(), { categoryId: 'cat-1' });
    expect(screen.getByTestId('button-play-again')).toHaveAttribute('href', '/play/cat-1');
    expect(screen.getByTestId('button-review')).toHaveAttribute('href', '/matches/match-1');
    expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('href', '/dashboard');
  });

  it('falls back to /play when no category is known', () => {
    renderPanel(makeMatchResult());
    expect(screen.getByTestId('button-play-again')).toHaveAttribute('href', '/play');
  });

  it('is a labelled region whose heading can receive focus', () => {
    renderPanel(makeMatchResult());
    const region = screen.getByTestId('result-panel');
    expect(region).toHaveAttribute('aria-labelledby', 'result-title');
    expect(screen.getByTestId('text-outcome')).toHaveAttribute('tabindex', '-1');
  });

  it('derives the question total from correct counts when state is unavailable', () => {
    renderPanel(makeMatchResult(), { state: null });
    // max(4, 2) = 4 → "4/4 correct" and "2/4 correct"
    expect(screen.getByText('4/4 correct')).toBeInTheDocument();
    expect(screen.getByText('2/4 correct')).toBeInTheDocument();
  });

  it('renders safely for a spectator who is not in the player list', () => {
    renderPanel(makeMatchResult(), { userId: 'ghost' });
    expect(screen.getByTestId('score-final-me')).toHaveTextContent('0');
    expect(screen.queryByTestId('text-xp-earned')).not.toBeInTheDocument();
  });
});
