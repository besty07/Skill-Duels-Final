import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useSocket } from '@/context/SocketContext';
import { emitWithAck, getSocket, isSocketError } from '@/lib/socket';
import { splitPlayers } from '@/lib/results';
import type { AnswerAck, MatchFinishedEvent, MatchPlayer, MatchPresenceEvent, MatchResult, MatchScoreEvent, MatchState } from '@/types';

export type MatchLoadStatus = 'joining' | 'ready' | 'not_found' | 'forbidden' | 'error';

export interface AnswerFeedback extends AnswerAck {
  optionIndex: number;
}

export interface UseMatchResult {
  state: MatchState | null;
  loadStatus: MatchLoadStatus;
  loadError: string | null;
  me: MatchPlayer | undefined;
  opponent: MatchPlayer | undefined;
  result: MatchResult | null;
  /** Option index selected locally and awaiting the server's ack. */
  pendingOption: number | null;
  /** Last accepted (or rejected) answer for the current question. */
  feedback: AnswerFeedback | null;
  /** Transient notice such as "Too late — the question closed." */
  notice: string | null;
  answer: (optionIndex: number) => Promise<void>;
  leave: () => Promise<void>;
  rejoin: () => void;
  leaving: boolean;
}

export function useMatch(matchId: string | undefined): UseMatchResult {
  const { user } = useAuth();
  const { status: connection } = useSocket();
  const [state, setState] = useState<MatchState | null>(null);
  const [loadStatus, setLoadStatus] = useState<MatchLoadStatus>('joining');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [result, setResult] = useState<MatchResult | null>(null);
  const [pendingOption, setPendingOption] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<AnswerFeedback | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const noticeTimer = useRef<number | null>(null);
  const userId = user?.id;

  const showNotice = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 3500);
  }, []);

  const applyState = useCallback((next: MatchState) => {
    setState(next);
    if (next.result) setResult(next.result);
    // Reflect server knowledge of our answer (survives reloads).
    if (next.myAnswer) {
      setFeedback({ accepted: true, optionIndex: next.myAnswer.optionIndex, correct: next.myAnswer.correct, points: next.myAnswer.points, timeMs: next.myAnswer.timeMs });
    }
  }, []);

  const join = useCallback(() => {
    if (!matchId) return;
    setLoadStatus((s) => (s === 'ready' ? s : 'joining'));
    emitWithAck('match:join', { matchId })
      .then(({ state: s }) => {
        applyState(s);
        setLoadStatus('ready');
        setLoadError(null);
      })
      .catch((err) => {
        if (isSocketError(err)) {
          if (err.code === 'MATCH_NOT_FOUND') setLoadStatus('not_found');
          else if (err.code === 'NOT_PARTICIPANT') setLoadStatus('forbidden');
          else if (err.code === 'DISCONNECTED') setLoadStatus('joining');
          else {
            setLoadStatus('error');
            setLoadError(err.message);
          }
        } else {
          setLoadStatus('error');
          setLoadError('Could not join the match.');
        }
      });
  }, [matchId, applyState]);

  // (Re)join whenever the socket (re)connects for this match.
  useEffect(() => {
    if (!matchId) return;
    if (connection === 'connected') join();
  }, [matchId, connection, join]);

  // Live events.
  useEffect(() => {
    if (!matchId) return;
    const socket = getSocket();

    const onState = (next: MatchState) => {
      if (next.matchId !== matchId) return;
      applyState(next);
      setLoadStatus('ready');
    };
    const onScore = (ev: MatchScoreEvent) => {
      if (ev.matchId !== matchId) return;
      setState((prev) => {
        if (!prev) return prev;
        const players = prev.players.map((p) => {
          const update = ev.players.find((u) => u.userId === p.userId);
          return update ? { ...p, score: update.score, correctCount: update.correctCount, answeredCurrent: update.answeredCurrent } : p;
        });
        return { ...prev, players };
      });
    };
    const onPresence = (ev: MatchPresenceEvent) => {
      if (ev.matchId !== matchId) return;
      setState((prev) =>
        prev ? { ...prev, players: prev.players.map((p) => (p.userId === ev.userId ? { ...p, connected: ev.connected } : p)) } : prev,
      );
    };
    const onFinished = (ev: MatchFinishedEvent) => {
      if (ev.matchId !== matchId) return;
      // `result` may be null while the server is still settling the match (CONTRACT §3.4);
      // the state's `resultPending` flag drives the waiting UI until a real result arrives.
      if (ev.result) setResult(ev.result);
      setState((prev) =>
        prev ? { ...prev, status: 'finished', phase: 'finished', result: ev.result ?? prev.result, resultPending: !ev.result && !prev.result, phaseEndsAt: null } : prev,
      );
    };

    socket.on('match:state', onState);
    socket.on('match:score', onScore);
    socket.on('match:presence', onPresence);
    socket.on('match:finished', onFinished);
    return () => {
      socket.off('match:state', onState);
      socket.off('match:score', onScore);
      socket.off('match:presence', onPresence);
      socket.off('match:finished', onFinished);
    };
  }, [matchId, applyState]);

  // Reset per-question local state when the question changes.
  const questionIndex = state?.questionIndex ?? -1;
  const phase = state?.phase;
  useEffect(() => {
    setPendingOption(null);
    if (phase === 'question') {
      setFeedback((prev) => (prev && state?.myAnswer ? prev : null));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [questionIndex]);

  useEffect(() => () => {
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
  }, []);

  const answer = useCallback(
    async (optionIndex: number) => {
      if (!matchId || !state || state.phase !== 'question' || pendingOption !== null || feedback) return;
      const qIndex = state.questionIndex;
      setPendingOption(optionIndex);
      try {
        const ack = await emitWithAck('match:answer', { matchId, questionIndex: qIndex, optionIndex });
        setFeedback({ ...ack, optionIndex: ack.duplicate ? (state.myAnswer?.optionIndex ?? optionIndex) : optionIndex });
        if (ack.duplicate) showNotice('You already answered this question.');
        // Optimistically update our own score; the server's match:score will confirm.
        if (ack.accepted && typeof ack.score === 'number') {
          setState((prev) =>
            prev
              ? {
                  ...prev,
                  players: prev.players.map((p) =>
                    p.userId === userId ? { ...p, score: ack.score as number, answeredCurrent: true, correctCount: p.correctCount + (ack.correct ? 1 : 0) } : p,
                  ),
                  myAnswer: { optionIndex, correct: ack.correct, points: ack.points, timeMs: ack.timeMs ?? 0 },
                }
              : prev,
          );
        }
      } catch (err) {
        if (isSocketError(err)) {
          if (err.code === 'QUESTION_CLOSED') showNotice('Too late — that question just closed.');
          else if (err.code === 'ALREADY_ANSWERED') showNotice('You already answered this question.');
          else if (err.code === 'WRONG_QUESTION') showNotice('The match moved on to the next question.');
          else if (err.code === 'DISCONNECTED' || err.code === 'TIMEOUT') showNotice('Connection hiccup — your answer may not have been received.');
          else showNotice(err.message);
        } else {
          showNotice('Could not send your answer.');
        }
      } finally {
        setPendingOption(null);
      }
    },
    [matchId, state, pendingOption, feedback, showNotice, userId],
  );

  const leave = useCallback(async () => {
    if (!matchId) return;
    setLeaving(true);
    try {
      await emitWithAck('match:leave', { matchId });
    } catch (err) {
      if (!(isSocketError(err) && err.code === 'MATCH_NOT_ACTIVE')) {
        showNotice(isSocketError(err) ? err.message : 'Could not leave the match.');
      }
    } finally {
      setLeaving(false);
    }
  }, [matchId, showNotice]);

  const { me, opponent } = useMemo(() => splitPlayers(state?.players ?? [], userId ?? ''), [state?.players, userId]);

  return { state, loadStatus, loadError, me, opponent, result, pendingOption, feedback, notice, answer, leave, rejoin: join, leaving };
}
