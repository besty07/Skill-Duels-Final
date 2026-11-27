import { forwardRef } from 'react';
import { Check, X } from 'lucide-react';
import type { AnswerRecord, LiveQuestion, Reveal } from '@/types';
import type { AnswerFeedback } from '@/hooks/useMatch';

interface QuestionCardProps {
  question: LiveQuestion;
  questionCount: number;
  phase: 'question' | 'reveal';
  feedback: AnswerFeedback | null;
  pendingOption: number | null;
  reveal: Reveal | null | undefined;
  /** Authoritative record of this player's answer (from match:state / reveal). */
  myRecord: AnswerRecord | null;
  opponentAnswer: number | null;
  locked: boolean;
  onAnswer: (index: number) => void;
}

const KEYS = ['1', '2', '3', '4', '5', '6'];

export const QuestionCard = forwardRef<HTMLHeadingElement, QuestionCardProps>(function QuestionCard(
  { question, questionCount, phase, feedback, pendingOption, reveal, myRecord, opponentAnswer, locked, onAnswer },
  headingRef,
) {
  const mine = myRecord?.optionIndex ?? feedback?.optionIndex ?? null;
  const answered = mine !== null;
  const disabled = locked || answered || pendingOption !== null || phase === 'reveal';

  return (
    <section className="question-card" aria-labelledby="question-heading">
      <div className="question-meta">
        <span className="eyebrow">
          Question {question.index + 1} of {questionCount}
        </span>
        <span className={`tag tag-${question.difficulty === 'hard' ? 'error' : question.difficulty === 'medium' ? 'gold' : 'success'}`}>{question.difficulty}</span>
      </div>
      <h2 id="question-heading" ref={headingRef} tabIndex={-1} className="question-text" data-testid="text-question">
        <span className="visually-hidden">
          Question {question.index + 1} of {questionCount}:{' '}
        </span>
        {question.text}
      </h2>

      <div className="option-list" role="group" aria-label="Answer options">
        {question.options.map((opt, i) => {
          const isMine = mine === i;
          const isPending = pendingOption === i;
          const isCorrect = reveal ? reveal.correctIndex === i : null;
          const isOpp = opponentAnswer === i;
          let stateClass = '';
          let stateText = '';
          if (phase === 'reveal' && reveal) {
            if (isCorrect) {
              stateClass = 'is-correct';
              stateText = 'Correct answer';
            } else if (isMine) {
              stateClass = 'is-wrong';
              stateText = 'Your answer — incorrect';
            }
          } else if (isMine) {
            const correct = myRecord?.correct ?? feedback?.correct ?? null;
            stateClass = correct === null ? 'is-selected' : correct ? 'is-correct' : 'is-wrong';
            stateText = correct === null ? 'Your answer' : correct ? 'Your answer — correct' : 'Your answer — incorrect';
          } else if (isPending) {
            stateClass = 'is-pending';
            stateText = 'Sending…';
          }
          return (
            <button
              key={i}
              type="button"
              className={`option ${stateClass}`}
              onClick={() => {
                if (!disabled) onAnswer(i);
              }}
              aria-disabled={disabled || undefined}
              aria-pressed={isMine}
              aria-describedby={stateText ? `opt-state-${i}` : undefined}
              data-testid={`option-${i}`}
            >
              <span className="option-key kbd" aria-hidden="true">
                {KEYS[i]}
              </span>
              <span className="option-text">{opt}</span>
              <span className="option-state" id={`opt-state-${i}`}>
                {stateClass === 'is-correct' && <Check size={18} aria-hidden="true" />}
                {stateClass === 'is-wrong' && <X size={18} aria-hidden="true" />}
                {isPending && <span className="spinner" aria-hidden="true" />}
                {stateText && <span className="visually-hidden">{stateText}</span>}
                {isMine && phase === 'reveal' && <span className="option-who">you</span>}
                {isOpp && phase === 'reveal' && (
                  <span className="option-who them">
                    <span aria-hidden="true">opp</span>
                    <span className="visually-hidden">opponent's answer</span>
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>

      {phase === 'question' && !answered && pendingOption === null && !locked && (
        <p className="question-hint muted text-sm">Pick an answer. Faster correct answers score more. Press 1–{question.options.length} to answer with the keyboard.</p>
      )}
      <div className="question-foot" aria-live="polite" aria-atomic="true">
        {phase === 'question' && answered && (myRecord || feedback?.accepted) && (
          <span className={`strong ${(myRecord?.correct ?? feedback?.correct) ? 'text-success' : 'text-error'}`}>
            {(myRecord?.correct ?? feedback?.correct) ? `Correct — +${myRecord?.points ?? feedback?.points ?? 0} points.` : 'Not quite.'} Waiting for your opponent…
          </span>
        )}
        {phase === 'question' && locked && !answered && <span className="muted text-sm">Time is up for this question.</span>}
        {phase === 'reveal' && reveal && (
          <span className="strong">
            {mine === reveal.correctIndex ? `Correct — +${myRecord?.points ?? feedback?.points ?? 0} points.` : mine === null ? 'No answer in time.' : 'Incorrect.'}{' '}
            {reveal.explanation && <span className="muted" style={{ fontWeight: 400 }}>{reveal.explanation}</span>}
          </span>
        )}
      </div>
    </section>
  );
});
