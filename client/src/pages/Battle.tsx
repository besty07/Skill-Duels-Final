import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Flag, WifiOff } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useSocket } from '@/context/SocketContext';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useMatch } from '@/hooks/useMatch';
import { useCountdown } from '@/hooks/useCountdown';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Avatar } from '@/components/ui/Primitives';
import { Timer } from '@/components/battle/Timer';
import { ScoreBar } from '@/components/battle/ScoreBar';
import { QuestionCard } from '@/components/battle/QuestionCard';
import { ResultPanel } from '@/components/battle/ResultPanel';

function CountdownStage({ endsAt, durationMs }: { endsAt: number | null; durationMs: number }) {
  const { seconds, expired } = useCountdown(endsAt, durationMs);
  // Announced once; the ticking digits are visual only.
  return (
    <div className="countdown-stage">
      <span className="eyebrow">Get ready</span>
      <span className="countdown-number mono" data-testid="text-countdown" aria-hidden="true">
        {expired ? 'Go' : seconds}
      </span>
      <p className="muted" role="status" aria-live="polite">
        Match found. The first question is on its way.
      </p>
    </div>
  );
}

function RevealCountdown({ endsAt, durationMs, last }: { endsAt: number | null; durationMs: number; last: boolean }) {
  const { seconds } = useCountdown(endsAt, durationMs);
  return (
    <span className="muted text-sm">
      {last ? 'Final results' : 'Next question'} in {Math.max(0, seconds)}s
    </span>
  );
}

export function Battle() {
  const { matchId } = useParams<{ matchId: string }>();
  const { user, refreshUser } = useAuth();
  const { status: connection, clearActiveMatch } = useSocket();
  const queryClient = useQueryClient();
  const { state, loadStatus, loadError, me, opponent, result, pendingOption, feedback, notice, answer, leave, rejoin, leaving } = useMatch(matchId);

  const [confirmLeave, setConfirmLeave] = useState(false);
  const [timeUp, setTimeUp] = useState(false);
  const [scoreMessage, setScoreMessage] = useState('');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const resultHandled = useRef<string | null>(null);
  const scoreDebounce = useRef<number | null>(null);

  useDocumentTitle(state ? (state.phase === 'finished' ? 'Result' : `Duel · ${state.category.name}`) : 'Duel');

  const phase = state?.phase;
  const questionIndex = state?.questionIndex ?? -1;
  const userId = user?.id ?? '';

  // Reset the local "time up" lock on every new question; focus the heading.
  useEffect(() => {
    setTimeUp(false);
    if (phase === 'question') {
      const id = window.setTimeout(() => headingRef.current?.focus(), 50);
      return () => window.clearTimeout(id);
    }
  }, [questionIndex, phase]);

  // One debounced polite announcement for live score changes.
  const myScore = me?.score;
  const oppScore = opponent?.score;
  const opponentName = opponent?.username;
  useEffect(() => {
    if (myScore === undefined || oppScore === undefined || !opponentName) return;
    if (scoreDebounce.current) window.clearTimeout(scoreDebounce.current);
    scoreDebounce.current = window.setTimeout(() => {
      setScoreMessage(`Score: you ${myScore}, ${opponentName} ${oppScore}.`);
    }, 600);
    return () => {
      if (scoreDebounce.current) window.clearTimeout(scoreDebounce.current);
    };
  }, [myScore, oppScore, opponentName]);

  // Announce when the live connection comes back mid-match.
  const wasDisconnected = useRef(false);
  useEffect(() => {
    if (connection !== 'connected') {
      if (state && state.phase !== 'finished') wasDisconnected.current = true;
      return;
    }
    if (wasDisconnected.current) {
      wasDisconnected.current = false;
      setScoreMessage('Connection restored. You are back in the duel.');
    }
  }, [connection, state]);

  // Finished without a settled result yet: the match is still over for lobby purposes.
  useEffect(() => {
    if (phase === 'finished' && matchId) clearActiveMatch(matchId);
  }, [phase, matchId, clearActiveMatch]);

  // When the match finishes: refresh the signed-in user's XP/rank, invalidate caches, clear the active flag.
  useEffect(() => {
    if (!result || !matchId || resultHandled.current === matchId) return;
    resultHandled.current = matchId;
    clearActiveMatch(matchId);
    void refreshUser();
    void queryClient.invalidateQueries({ queryKey: ['profile'] });
    void queryClient.invalidateQueries({ queryKey: ['leaderboard'] });
    void queryClient.invalidateQueries({ queryKey: ['matches', matchId] });
  }, [result, matchId, clearActiveMatch, refreshUser, queryClient]);

  // Keyboard shortcuts 1–6 for answers.
  const optionCount = state?.question?.options.length ?? 0;
  const canAnswer = phase === 'question' && !timeUp && !feedback && pendingOption === null && connection === 'connected' && !confirmLeave;
  const onKey = useCallback(
    (e: KeyboardEvent) => {
      if (!canAnswer) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      const n = Number(e.key);
      if (Number.isInteger(n) && n >= 1 && n <= optionCount) {
        e.preventDefault();
        void answer(n - 1);
      }
    },
    [canAnswer, optionCount, answer],
  );
  useEffect(() => {
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onKey]);

  if (!matchId) return null;

  if (loadStatus === 'not_found' || loadStatus === 'forbidden' || loadStatus === 'error') {
    return (
      <div className="status-screen">
        <div className="inner">
          <span className="code">{loadStatus === 'forbidden' ? '403' : loadStatus === 'not_found' ? '404' : 'ERR'}</span>
          <h1>{loadStatus === 'forbidden' ? 'Not your duel' : loadStatus === 'not_found' ? 'Duel not found' : 'Could not join the duel'}</h1>
          <p>{loadStatus === 'forbidden' ? 'Only the two participants can watch a live match.' : loadStatus === 'not_found' ? 'This match does not exist or was cleaned up after a server restart.' : loadError}</p>
          <div className="row">
            {loadStatus === 'error' && (
              <Button variant="primary" onClick={rejoin}>
                Try again
              </Button>
            )}
            <Link to="/play" className="btn btn-outline">
              Find a new duel
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!state) {
    return (
      <div className="status-screen" role="status" aria-live="polite">
        <div className="inner">
          <span className="spinner" aria-hidden="true" />
          <h1>{connection === 'connected' ? 'Joining the duel…' : 'Connecting…'}</h1>
          <p>{connection === 'connected' ? 'Syncing the match state from the server.' : 'Waiting for the live connection. Your match keeps running on the server.'}</p>
        </div>
      </div>
    );
  }

  const disconnected = connection !== 'connected';
  const opponentOffline = opponent ? !opponent.connected : false;
  const phaseDuration = state.phaseEndsAt && state.phaseStartedAt ? state.phaseEndsAt - state.phaseStartedAt : null;
  const myRecord = (state.reveal?.answers[userId] ?? state.myAnswer) ?? null;
  const opponentAnswer = opponent && state.reveal ? (state.reveal.answers[opponent.userId]?.optionIndex ?? null) : null;
  const isLast = state.questionIndex >= state.questionCount - 1;

  return (
    <div className="page battle" data-phase={state.phase}>
      <h1 className="visually-hidden">Duel in {state.category.name}</h1>

      <div className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
        {scoreMessage}
      </div>

      {disconnected && state.phase !== 'finished' && (
        <Alert kind="error" role="alert">
          <div className="row">
            <span className="spinner" aria-hidden="true" />
            <span>
              <strong>Connection lost — reconnecting.</strong> The match keeps running on the server; answers cannot be sent until the connection returns.
            </span>
          </div>
        </Alert>
      )}
      {!disconnected && opponentOffline && state.phase !== 'finished' && (
        <Alert kind="warning" role="status">
          <span className="row">
            <WifiOff size={16} aria-hidden="true" />
            <span>
              <strong>{opponent?.username} lost connection.</strong> The clock keeps running; they can rejoin at any time.
            </span>
          </span>
        </Alert>
      )}
      {notice && (
        <Alert kind="info" role="status">
          {notice}
        </Alert>
      )}

      <div className="battle-top">
        <div className="battle-title">
          <span className="eyebrow">{state.category.name}</span>
          <span className="muted text-sm">
            {state.phase === 'finished' ? 'Finished' : state.questionIndex < 0 ? 'Starting' : `Question ${state.questionIndex + 1} of ${state.questionCount}`}
          </span>
        </div>
        {state.phase !== 'finished' && (
          <Button variant="ghost" size="sm" onClick={() => setConfirmLeave(true)} icon={<Flag size={14} aria-hidden="true" />} data-testid="button-forfeit">
            Forfeit
          </Button>
        )}
      </div>

      <ScoreBar me={me} opponent={opponent} showAnswered={state.phase === 'question'} compact={state.phase === 'finished'} />

      {state.phase === 'countdown' && (
        <div className="battle-stage card">
          <CountdownStage endsAt={state.phaseEndsAt} durationMs={phaseDuration ?? 3000} />
          <div className="countdown-players" aria-hidden="true">
            <div>
              <Avatar name={me?.username ?? 'You'} size="xl" tone="primary" />
              <span>{me?.username}</span>
            </div>
            <span className="mono vs">VS</span>
            <div>
              <Avatar name={opponent?.username ?? '?'} size="xl" tone="secondary" />
              <span>{opponent?.username}</span>
            </div>
          </div>
        </div>
      )}

      {(state.phase === 'question' || state.phase === 'reveal') && state.question && (
        <div className="battle-stage card">
          <div className="battle-stage-head">
            <Timer
              key={`${state.questionIndex}-${state.phase}`}
              endsAt={state.phase === 'question' ? state.question.endsAt : state.phaseEndsAt}
              durationMs={state.phase === 'question' ? state.question.timeLimitMs : phaseDuration}
              label={state.phase === 'question' ? 'Question timer' : 'Reveal timer'}
              onExpire={state.phase === 'question' ? () => setTimeUp(true) : undefined}
              announce={state.phase === 'question'}
              size={88}
            />
            <div className="battle-stage-status">
              {state.phase === 'reveal' ? <RevealCountdown endsAt={state.phaseEndsAt} durationMs={phaseDuration ?? 3000} last={isLast} /> : timeUp ? <span className="muted text-sm">Closing question…</span> : <span className="muted text-sm">Answer before the ring runs out</span>}
            </div>
          </div>
          <QuestionCard
            ref={headingRef}
            question={state.question}
            questionCount={state.questionCount}
            phase={state.phase}
            feedback={feedback}
            pendingOption={pendingOption}
            reveal={state.reveal}
            myRecord={myRecord}
            opponentAnswer={opponentAnswer}
            locked={timeUp || disconnected}
            onAnswer={(i) => void answer(i)}
          />
        </div>
      )}

      {state.phase === 'finished' && result && <ResultPanel result={result} state={state} userId={userId} matchId={matchId} categoryId={state.category.id} />}

      {state.phase === 'finished' && !result && (
        <div className="card" data-testid="result-pending">
          <div className="card-body stack">
            <div className="row" role="status" aria-live="polite">
              <span className="spinner" aria-hidden="true" />
              <strong>{state.resultPending ? 'Result is taking longer than usual.' : 'Finalising the result…'}</strong>
            </div>
            <p className="muted text-sm">
              {state.resultPending
                ? 'The duel is over and your answers are safe. The server is still saving the result; it will appear here automatically, and in your match history once settled. You can leave this page.'
                : 'Scores are locked. XP and badges will appear in a moment.'}
            </p>
            {state.resultPending && (
              <div className="row">
                <Link to="/play" className="btn btn-outline btn-sm">
                  Back to the lobby
                </Link>
                <Link to="/history" className="btn btn-ghost btn-sm">
                  Match history
                </Link>
              </div>
            )}
          </div>
        </div>
      )}

      <Dialog
        open={confirmLeave}
        onClose={() => setConfirmLeave(false)}
        title="Forfeit this duel?"
        description="Leaving now counts as a loss. Your opponent takes the win and you keep participation XP only."
        locked={leaving}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmLeave(false)} disabled={leaving}>
              Keep playing
            </Button>
            <Button
              variant="danger"
              loading={leaving}
              onClick={async () => {
                await leave();
                setConfirmLeave(false);
              }}
              data-testid="button-confirm-forfeit"
            >
              Forfeit
            </Button>
          </>
        }
      >
        <p className="text-sm muted">If you only lost connection, there is no need to forfeit — reconnecting brings you straight back into the match.</p>
      </Dialog>
    </div>
  );
}
