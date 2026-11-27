/**
 * Tests for src/hooks/useMatch.ts — live match state (FR-03, FR-05, AC-02, AC-03, NFR-04).
 *
 * `@/lib/socket` is mocked with a controllable fake socket. We drive the
 * server→client events (match:state / match:score / match:presence /
 * match:finished) by hand and assert the hook's derived state.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/context/AuthContext';
import { SocketContext } from '@/context/SocketContext';
import { makeMatchResult, makeMatchState, makeSocketContext, makeUser } from './test-utils';

// vi.mock factories are hoisted above imports, so everything they reference
// must be created inside vi.hoisted().
const { fake, emitWithAck, SocketRequestError } = vi.hoisted(() => {
  type H = (...args: unknown[]) => void;
  const fake = {
    handlers: {} as Record<string, H[]>,
    on: vi.fn((event: string, h: H) => {
      (fake.handlers[event] ??= []).push(h);
    }),
    off: vi.fn((event: string, h: H) => {
      fake.handlers[event] = (fake.handlers[event] ?? []).filter((x) => x !== h);
    }),
    fire(event: string, payload: unknown) {
      (fake.handlers[event] ?? []).forEach((h) => h(payload));
    },
    reset() {
      fake.handlers = {};
      fake.on.mockClear();
      fake.off.mockClear();
    },
  };
  const emitWithAck = vi.fn();
  class SocketRequestError extends Error {
    code: string;
    matchId?: string;
    constructor(code: string, message = code, matchId?: string) {
      super(message);
      this.code = code;
      this.matchId = matchId;
    }
  }
  return { fake, emitWithAck, SocketRequestError };
});

vi.mock('@/lib/socket', () => ({
  getSocket: () => fake,
  connectSocket: () => fake,
  disconnectSocket: vi.fn(),
  resetSocket: vi.fn(),
  emitWithAck: (...args: unknown[]) => emitWithAck(...args),
  isSocketError: (e: unknown) => e instanceof SocketRequestError,
  SocketRequestError,
}));

import { useMatch } from '@/hooks/useMatch';

const me = makeUser({ id: 'user-1', username: 'ada' });

function wrapper(connection: 'connected' | 'connecting' | 'offline' = 'connected') {
  const socketValue = makeSocketContext({ status: connection });
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <AuthProvider initialState={{ status: 'authenticated', user: me, token: 't' }}>
        <SocketContext.Provider value={socketValue}>{children}</SocketContext.Provider>
      </AuthProvider>
    );
  };
}

beforeEach(() => {
  fake.reset();
  emitWithAck.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('joining', () => {
  it('emits match:join once connected and exposes the server state', async () => {
    const state = makeMatchState();
    emitWithAck.mockResolvedValueOnce({ state });
    const { result } = renderHook(() => useMatch('match-1'), { wrapper: wrapper() });

    expect(result.current.loadStatus).toBe('joining');
    await waitFor(() => expect(result.current.loadStatus).toBe('ready'));
    expect(emitWithAck).toHaveBeenCalledWith('match:join', { matchId: 'match-1' });
    expect(result.current.state?.matchId).toBe('match-1');
    expect(result.current.me?.userId).toBe('user-1');
    expect(result.current.opponent?.userId).toBe('user-2');
  });

  it('does not join while the socket is still connecting', () => {
    renderHook(() => useMatch('match-1'), { wrapper: wrapper('connecting') });
    expect(emitWithAck).not.toHaveBeenCalled();
  });

  it('does nothing without a matchId', () => {
    const { result } = renderHook(() => useMatch(undefined), { wrapper: wrapper() });
    expect(emitWithAck).not.toHaveBeenCalled();
    expect(result.current.state).toBeNull();
    expect(fake.on).not.toHaveBeenCalled();
  });

  it.each([
    ['MATCH_NOT_FOUND', 'not_found'],
    ['NOT_PARTICIPANT', 'forbidden'],
    ['DISCONNECTED', 'joining'],
  ])('maps %s to loadStatus=%s', async (code, expected) => {
    emitWithAck.mockRejectedValueOnce(new SocketRequestError(code));
    const { result } = renderHook(() => useMatch('match-1'), { wrapper: wrapper() });
    await waitFor(() => expect(emitWithAck).toHaveBeenCalled());
    await waitFor(() => expect(result.current.loadStatus).toBe(expected));
  });

  it('surfaces unknown socket errors with their message', async () => {
    emitWithAck.mockRejectedValueOnce(new SocketRequestError('RATE_LIMITED', 'Slow down'));
    const { result } = renderHook(() => useMatch('match-1'), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.loadStatus).toBe('error'));
    expect(result.current.loadError).toBe('Slow down');
  });

  it('surfaces non-socket errors generically', async () => {
    emitWithAck.mockRejectedValueOnce(new Error('kaboom'));
    const { result } = renderHook(() => useMatch('match-1'), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.loadStatus).toBe('error'));
    expect(result.current.loadError).toBe('Could not join the match.');
  });

  it('restores my earlier answer from server state after a reload (NFR-04)', async () => {
    const state = makeMatchState({ myAnswer: { optionIndex: 2, correct: true, points: 110, timeMs: 3_200 } });
    emitWithAck.mockResolvedValueOnce({ state });
    const { result } = renderHook(() => useMatch('match-1'), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.loadStatus).toBe('ready'));
    expect(result.current.feedback).toMatchObject({ accepted: true, optionIndex: 2, correct: true, points: 110 });
  });

  it('picks up a result embedded in the join state', async () => {
    const res = makeMatchResult();
    emitWithAck.mockResolvedValueOnce({ state: makeMatchState({ status: 'finished', phase: 'finished', result: res }) });
    const { result } = renderHook(() => useMatch('match-1'), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.result).toEqual(res));
  });
});

describe('live events', () => {
  async function ready() {
    emitWithAck.mockResolvedValueOnce({ state: makeMatchState() });
    const hook = renderHook(() => useMatch('match-1'), { wrapper: wrapper() });
    await waitFor(() => expect(hook.result.current.loadStatus).toBe('ready'));
    return hook;
  }

  it('subscribes to the four match events and unsubscribes on unmount', async () => {
    const { unmount } = await ready();
    expect(Object.keys(fake.handlers).sort()).toEqual(['match:finished', 'match:presence', 'match:score', 'match:state']);
    unmount();
    expect(Object.values(fake.handlers).every((list) => list.length === 0)).toBe(true);
  });

  it('match:score updates both players (AC-02 — opponent score reflected live)', async () => {
    const { result } = await ready();
    act(() => {
      fake.fire('match:score', {
        matchId: 'match-1',
        questionIndex: 0,
        serverTime: 1,
        allAnswered: false,
        players: [{ userId: 'user-2', score: 120, correctCount: 1, answeredCurrent: true }],
      });
    });
    expect(result.current.opponent).toMatchObject({ score: 120, correctCount: 1, answeredCurrent: true });
    expect(result.current.me).toMatchObject({ score: 0, answeredCurrent: false });
  });

  it('ignores events for a different match', async () => {
    const { result } = await ready();
    act(() => {
      fake.fire('match:score', { matchId: 'other', questionIndex: 0, serverTime: 1, allAnswered: false, players: [{ userId: 'user-2', score: 999, correctCount: 9, answeredCurrent: true }] });
      fake.fire('match:finished', { matchId: 'other', result: makeMatchResult() });
    });
    expect(result.current.opponent?.score).toBe(0);
    expect(result.current.result).toBeNull();
  });

  it('match:state replaces the state and resets per-question feedback on a new question (AC-03 advance)', async () => {
    const { result } = await ready();
    act(() => {
      fake.fire('match:state', makeMatchState({ questionIndex: 1, phase: 'question', question: { ...makeMatchState().question!, index: 1, text: 'Q2' } }));
    });
    expect(result.current.state?.questionIndex).toBe(1);
    expect(result.current.feedback).toBeNull();
    expect(result.current.pendingOption).toBeNull();
  });

  it('match:presence flips the connected flag', async () => {
    const { result } = await ready();
    act(() => {
      fake.fire('match:presence', { matchId: 'match-1', userId: 'user-2', connected: false, serverTime: 1 });
    });
    expect(result.current.opponent?.connected).toBe(false);
    expect(result.current.me?.connected).toBe(true);
  });

  it('match:finished stores the result and marks the match finished', async () => {
    const { result } = await ready();
    const res = makeMatchResult();
    act(() => {
      fake.fire('match:finished', { matchId: 'match-1', result: res });
    });
    expect(result.current.result).toEqual(res);
    expect(result.current.state?.status).toBe('finished');
    expect(result.current.state?.phase).toBe('finished');
    expect(result.current.state?.phaseEndsAt).toBeNull();
  });
});

describe('answering', () => {
  async function ready(stateOverrides = {}) {
    emitWithAck.mockResolvedValueOnce({ state: makeMatchState(stateOverrides) });
    const hook = renderHook(() => useMatch('match-1'), { wrapper: wrapper() });
    await waitFor(() => expect(hook.result.current.loadStatus).toBe('ready'));
    emitWithAck.mockReset();
    return hook;
  }

  it('emits match:answer with the current question index and applies the ack optimistically', async () => {
    const { result } = await ready();
    emitWithAck.mockResolvedValueOnce({ accepted: true, correct: true, points: 110, timeMs: 2_000, score: 110 });

    await act(async () => {
      await result.current.answer(2);
    });

    expect(emitWithAck).toHaveBeenCalledWith('match:answer', { matchId: 'match-1', questionIndex: 0, optionIndex: 2 });
    expect(result.current.feedback).toMatchObject({ accepted: true, correct: true, points: 110, optionIndex: 2 });
    expect(result.current.me).toMatchObject({ score: 110, correctCount: 1, answeredCurrent: true });
    expect(result.current.state?.myAnswer).toEqual({ optionIndex: 2, correct: true, points: 110, timeMs: 2_000 });
    expect(result.current.pendingOption).toBeNull();
  });

  it('tracks pendingOption while waiting for the ack', async () => {
    const { result } = await ready();
    let resolveAck: (v: unknown) => void = () => {};
    emitWithAck.mockReturnValueOnce(new Promise((r) => (resolveAck = r)));

    let p: Promise<void> | undefined;
    act(() => {
      p = result.current.answer(1);
    });
    expect(result.current.pendingOption).toBe(1);

    await act(async () => {
      resolveAck({ accepted: true, correct: false, points: 0, score: 0 });
      await p;
    });
    expect(result.current.pendingOption).toBeNull();
    expect(result.current.feedback?.correct).toBe(false);
  });

  it('refuses a second answer for the same question (one answer per question)', async () => {
    const { result } = await ready();
    emitWithAck.mockResolvedValueOnce({ accepted: true, correct: true, points: 100, score: 100 });
    await act(async () => {
      await result.current.answer(0);
    });
    await act(async () => {
      await result.current.answer(1);
    });
    expect(emitWithAck).toHaveBeenCalledTimes(1);
  });

  it('refuses to answer outside the question phase', async () => {
    const { result } = await ready({ phase: 'reveal' });
    await act(async () => {
      await result.current.answer(0);
    });
    expect(emitWithAck).not.toHaveBeenCalled();
  });

  it('shows a transient notice when the question already closed (AC-03) and clears it after 3.5s', async () => {
    const { result } = await ready();
    emitWithAck.mockRejectedValueOnce(new SocketRequestError('QUESTION_CLOSED'));
    await act(async () => {
      await result.current.answer(0);
    });
    expect(result.current.notice).toMatch(/too late/i);
    expect(result.current.feedback).toBeNull();
    expect(result.current.pendingOption).toBeNull();

    await waitFor(() => expect(result.current.notice).toBeNull(), { timeout: 5_000 });
  }, 7_000);

  it.each([
    ['ALREADY_ANSWERED', /already answered/i],
    ['WRONG_QUESTION', /moved on/i],
    ['DISCONNECTED', /connection hiccup/i],
    ['TIMEOUT', /connection hiccup/i],
    ['SOMETHING_ELSE', /custom server text/],
  ])('maps %s rejection to a user-facing notice', async (code, pattern) => {
    const { result } = await ready();
    emitWithAck.mockRejectedValueOnce(new SocketRequestError(code, 'custom server text'));
    await act(async () => {
      await result.current.answer(0);
    });
    expect(result.current.notice).toMatch(pattern);
  });

  it('handles a duplicate ack by keeping the server-known option and showing a notice', async () => {
    const { result } = await ready({ myAnswer: null });
    emitWithAck.mockResolvedValueOnce({ accepted: false, duplicate: true, correct: true, points: 90 });
    await act(async () => {
      await result.current.answer(3);
    });
    expect(result.current.feedback).toMatchObject({ duplicate: true, optionIndex: 3 });
    expect(result.current.notice).toMatch(/already answered/i);
    // Not accepted → no optimistic score bump.
    expect(result.current.me?.score).toBe(0);
  });
});

describe('leaving', () => {
  it('emits match:leave and toggles the leaving flag', async () => {
    emitWithAck.mockResolvedValueOnce({ state: makeMatchState() });
    const { result } = renderHook(() => useMatch('match-1'), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.loadStatus).toBe('ready'));
    emitWithAck.mockReset();
    emitWithAck.mockResolvedValueOnce({ left: true });

    await act(async () => {
      await result.current.leave();
    });
    expect(emitWithAck).toHaveBeenCalledWith('match:leave', { matchId: 'match-1' });
    expect(result.current.leaving).toBe(false);
    expect(result.current.notice).toBeNull();
  });

  it('silently ignores MATCH_NOT_ACTIVE but reports other failures', async () => {
    emitWithAck.mockResolvedValueOnce({ state: makeMatchState() });
    const { result } = renderHook(() => useMatch('match-1'), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.loadStatus).toBe('ready'));

    emitWithAck.mockReset();
    emitWithAck.mockRejectedValueOnce(new SocketRequestError('MATCH_NOT_ACTIVE'));
    await act(async () => {
      await result.current.leave();
    });
    expect(result.current.notice).toBeNull();

    emitWithAck.mockRejectedValueOnce(new SocketRequestError('FORBIDDEN', 'Not allowed'));
    await act(async () => {
      await result.current.leave();
    });
    expect(result.current.notice).toBe('Not allowed');
  });

  it('rejoin re-emits match:join', async () => {
    emitWithAck.mockResolvedValue({ state: makeMatchState() });
    const { result } = renderHook(() => useMatch('match-1'), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.loadStatus).toBe('ready'));
    const before = emitWithAck.mock.calls.length;
    act(() => {
      result.current.rejoin();
    });
    await waitFor(() => expect(emitWithAck.mock.calls.length).toBe(before + 1));
    expect(emitWithAck.mock.calls.at(-1)?.[0]).toBe('match:join');
  });
});
