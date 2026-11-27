/**
 * Tests for ScoreBar (live two-player scores — FR-05, AC-02) and QuestionCard
 * (answer options, lock states, reveal — FR-03, FR-04, AC-03, NFR-07).
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { QuestionCard } from '@/components/battle/QuestionCard';
import { ScoreBar } from '@/components/battle/ScoreBar';
import type { LiveQuestion, MatchPlayer } from '@/types';
import { expectActive, expectInert, makeMatchState } from './test-utils';

function player(overrides: Partial<MatchPlayer> & { userId: string }): MatchPlayer {
  return { username: overrides.userId, xp: 0, tier: 'Bronze', score: 0, correctCount: 0, connected: true, answeredCurrent: false, ...overrides };
}

/* ------------------------------------------------------------------ */
/* ScoreBar                                                            */
/* ------------------------------------------------------------------ */

describe('ScoreBar', () => {
  const me = player({ userId: 'u1', username: 'ada', tier: 'Silver', score: 220, correctCount: 2 });
  const opp = player({ userId: 'u2', username: 'bob', tier: 'Gold', score: 110, correctCount: 1 });

  it('renders both players with labelled scores and "You" for the local player', () => {
    render(<ScoreBar me={me} opponent={opp} showAnswered={false} />);
    expect(screen.getByTestId('score-me')).toHaveTextContent('220');
    expect(screen.getByTestId('score-opponent')).toHaveTextContent('110');
    expect(screen.getByLabelText('Your score 220')).toBeInTheDocument();
    expect(screen.getByLabelText("bob's score 110")).toBeInTheDocument();
    expect(screen.getByText('You')).toBeInTheDocument();
    expect(screen.getByText('bob')).toBeInTheDocument();
    expect(screen.getByText(/Silver · 2 correct/)).toBeInTheDocument();
    expect(screen.getByText(/Gold · 1 correct/)).toBeInTheDocument();
  });

  it('describes the lead from my perspective', () => {
    const { rerender } = render(<ScoreBar me={me} opponent={opp} showAnswered={false} />);
    expect(screen.getByText('+110 ahead')).toHaveClass('ahead');

    rerender(<ScoreBar me={{ ...me, score: 50 }} opponent={opp} showAnswered={false} />);
    expect(screen.getByText('60 behind')).toHaveClass('behind');

    rerender(<ScoreBar me={{ ...me, score: 110 }} opponent={opp} showAnswered={false} />);
    expect(screen.getByText('level')).toBeInTheDocument();
  });

  it('re-renders scores when props change (live update path — AC-02)', () => {
    const { rerender } = render(<ScoreBar me={me} opponent={opp} showAnswered={false} />);
    rerender(<ScoreBar me={me} opponent={{ ...opp, score: 330, correctCount: 3 }} showAnswered={false} />);
    expect(screen.getByTestId('score-opponent')).toHaveTextContent('330');
    expect(screen.getByText('110 behind')).toBeInTheDocument();
  });

  it('shows the answered flag only when showAnswered is on', () => {
    const { rerender } = render(<ScoreBar me={me} opponent={{ ...opp, answeredCurrent: true }} showAnswered={false} />);
    expect(screen.queryByText(/answered/)).not.toBeInTheDocument();
    rerender(<ScoreBar me={me} opponent={{ ...opp, answeredCurrent: true }} showAnswered />);
    expect(screen.getByText(/answered/)).toBeInTheDocument();
  });

  it('flags a disconnected player as offline', () => {
    render(<ScoreBar me={me} opponent={{ ...opp, connected: false }} showAnswered={false} />);
    expect(screen.getByText(/offline/)).toHaveClass('tag-error');
  });

  it('renders skeletons and no lead text while players are unknown', () => {
    const { container } = render(<ScoreBar me={undefined} opponent={undefined} showAnswered={false} />);
    expect(container.querySelectorAll('.skeleton')).toHaveLength(2);
    expect(screen.queryByText(/ahead|behind|level/)).not.toBeInTheDocument();
    expect(screen.getByText('VS')).toBeInTheDocument();
  });

  it('applies the compact modifier', () => {
    const { container } = render(<ScoreBar me={me} opponent={opp} showAnswered={false} compact />);
    expect(container.firstElementChild).toHaveClass('is-compact');
  });
});

/* ------------------------------------------------------------------ */
/* QuestionCard                                                        */
/* ------------------------------------------------------------------ */

const question: LiveQuestion = makeMatchState().question!;

function renderCard(overrides: Partial<Parameters<typeof QuestionCard>[0]> = {}) {
  const onAnswer = vi.fn();
  const props = {
    question,
    questionCount: 5,
    phase: 'question' as const,
    feedback: null,
    pendingOption: null,
    reveal: null,
    myRecord: null,
    opponentAnswer: null,
    locked: false,
    onAnswer,
    ...overrides,
  };
  const utils = render(<QuestionCard {...props} />);
  return { ...utils, onAnswer };
}

describe('QuestionCard', () => {
  it('renders the question text, progress and difficulty', () => {
    renderCard();
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(question.text);
    expect(screen.getByTestId('text-question')).toHaveTextContent(question.text);
    expect(screen.getByText('Question 1 of 5')).toBeInTheDocument();
    expect(screen.getByText('easy')).toHaveClass('tag-success');
  });

  it('renders every option as a real button with a keyboard hint and hint copy', () => {
    renderCard();
    const group = screen.getByRole('group', { name: 'Answer options' });
    const buttons = within(group).getAllByRole('button');
    expect(buttons).toHaveLength(4);
    expect(buttons.map((b) => b.textContent)).toEqual(['118', '224', '332', '464']); // key + text
    buttons.forEach((b) => expectActive(b));
    // Keyboard hint mentions the 1–N range; copy is split across JSX text nodes so match the <p>'s full text.
    expect(screen.getByText((_, el) => el?.tagName === 'P' && /1–4/.test(el.textContent ?? '') && /keyboard|key/i.test(el.textContent ?? ''))).toBeInTheDocument();
  });

  it('calls onAnswer with the option index on click', async () => {
    const { onAnswer } = renderCard();
    await userEvent.click(screen.getByTestId('option-2'));
    expect(onAnswer).toHaveBeenCalledWith(2);
  });

  it('disables all options while an answer is pending and marks the pending one', () => {
    renderCard({ pendingOption: 1 });
    screen.getAllByTestId(/option-\d/).forEach((b) => expectInert(b));
    expect(screen.getByTestId('option-1')).toHaveClass('is-pending');
    expect(screen.getByText('Sending…')).toBeInTheDocument();
  });

  it('locks options when the timer expires without an answer (AC-03)', () => {
    const { onAnswer } = renderCard({ locked: true });
    screen.getAllByTestId(/option-\d/).forEach((b) => expectInert(b));
    expect(screen.getByText('Time is up for this question.')).toBeInTheDocument();
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('shows a correct answer with aria-pressed and points feedback', () => {
    renderCard({ feedback: { accepted: true, correct: true, points: 110, optionIndex: 2 } });
    const chosen = screen.getByTestId('option-2');
    expect(chosen).toHaveClass('is-correct');
    expect(chosen).toHaveAttribute('aria-pressed', 'true');
    expect(chosen).toHaveAttribute('aria-describedby', 'opt-state-2');
    expect(screen.getByText('Your answer — correct')).toBeInTheDocument();
    expect(screen.getByText(/Correct — \+110 points\. Waiting for your opponent…/)).toBeInTheDocument();
    screen.getAllByTestId(/option-\d/).forEach((b) => expectInert(b));
  });

  it('shows a wrong answer', () => {
    renderCard({ feedback: { accepted: true, correct: false, points: 0, optionIndex: 0 } });
    expect(screen.getByTestId('option-0')).toHaveClass('is-wrong');
    expect(screen.getByText('Your answer — incorrect')).toBeInTheDocument();
    expect(screen.getByText(/Not quite\. Waiting for your opponent…/)).toBeInTheDocument();
  });

  it('prefers the authoritative server record over local feedback', () => {
    renderCard({
      myRecord: { optionIndex: 3, correct: true, points: 95, timeMs: 1_200 },
      feedback: { accepted: true, correct: false, points: 0, optionIndex: 1 },
    });
    expect(screen.getByTestId('option-3')).toHaveClass('is-correct');
    expect(screen.getByTestId('option-1')).not.toHaveClass('is-wrong');
    expect(screen.getByText(/\+95 points/)).toBeInTheDocument();
  });

  it('reveal phase highlights the correct option, my wrong pick and the opponent pick', () => {
    renderCard({
      phase: 'reveal',
      reveal: { correctIndex: 2, explanation: 'Each term doubles.', answers: {} },
      myRecord: { optionIndex: 0, correct: false, points: 0, timeMs: 2_000 },
      opponentAnswer: 2,
    });
    expect(screen.getByTestId('option-2')).toHaveClass('is-correct');
    expect(screen.getByTestId('option-0')).toHaveClass('is-wrong');
    expect(screen.getByText('you')).toBeInTheDocument();
    expect(screen.getByText('opp')).toBeInTheDocument();
    expect(screen.getByText('Incorrect.')).toBeInTheDocument();
    expect(screen.getByText('Each term doubles.')).toBeInTheDocument();
    screen.getAllByTestId(/option-\d/).forEach((b) => expectInert(b));
  });

  it('reveal phase without an answer says so', () => {
    renderCard({ phase: 'reveal', reveal: { correctIndex: 1, answers: {} } });
    expect(screen.getByText('No answer in time.')).toBeInTheDocument();
  });

  it('reveal phase with a correct answer shows the points', () => {
    renderCard({
      phase: 'reveal',
      reveal: { correctIndex: 1, answers: {} },
      myRecord: { optionIndex: 1, correct: true, points: 120, timeMs: 900 },
    });
    expect(screen.getByText(/Correct — \+120 points\./)).toBeInTheDocument();
  });

  it('footer is a polite live region so state changes are announced (NFR-07)', () => {
    const { container } = renderCard();
    const foot = container.querySelector('.question-foot[aria-live]')!;
    expect(foot).toHaveAttribute('aria-live', 'polite');
    expect(foot).toHaveAttribute('aria-atomic', 'true');
  });

  it('forwards the heading ref for focus management', () => {
    const ref = { current: null as HTMLHeadingElement | null };
    render(
      <QuestionCard
        ref={ref}
        question={question}
        questionCount={5}
        phase="question"
        feedback={null}
        pendingOption={null}
        reveal={null}
        myRecord={null}
        opponentAnswer={null}
        locked={false}
        onAnswer={() => {}}
      />,
    );
    expect(ref.current?.tagName).toBe('H2');
    expect(ref.current).toHaveAttribute('tabindex', '-1');
  });

  it('colours difficulty tags', () => {
    const { rerender } = render(
      <QuestionCard question={{ ...question, difficulty: 'medium' }} questionCount={1} phase="question" feedback={null} pendingOption={null} reveal={null} myRecord={null} opponentAnswer={null} locked={false} onAnswer={() => {}} />,
    );
    expect(screen.getByText('medium')).toHaveClass('tag-gold');
    rerender(
      <QuestionCard question={{ ...question, difficulty: 'hard' }} questionCount={1} phase="question" feedback={null} pendingOption={null} reveal={null} myRecord={null} opponentAnswer={null} locked={false} onAnswer={() => {}} />,
    );
    expect(screen.getByText('hard')).toHaveClass('tag-error');
  });
});
