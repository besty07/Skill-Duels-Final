/**
 * Unit tests for src/lib/socket.ts — Socket.IO singleton + emit-with-ack wrapper (FR-05, NFR-01).
 *
 * socket.io-client is fully mocked; no network is touched.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (...args: unknown[]) => void;

interface FakeSocket {
  connected: boolean;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  removeAllListeners: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  emit: ReturnType<typeof vi.fn>;
  handlers: Record<string, Handler[]>;
  /** Fire a server→client event into registered handlers. */
  fire: (event: string, payload: unknown) => void;
}

function makeFakeSocket(): FakeSocket {
  const handlers: Record<string, Handler[]> = {};
  const fake: FakeSocket = {
    connected: false,
    handlers,
    connect: vi.fn(() => {
      fake.connected = true;
    }),
    disconnect: vi.fn(() => {
      fake.connected = false;
    }),
    removeAllListeners: vi.fn(() => {
      for (const k of Object.keys(handlers)) delete handlers[k];
    }),
    on: vi.fn((event: string, handler: Handler) => {
      (handlers[event] ??= []).push(handler);
      return fake;
    }),
    emit: vi.fn(),
    fire: (event, payload) => (handlers[event] ?? []).forEach((h) => h(payload)),
  };
  return fake;
}

const ioMock = vi.fn();
vi.mock('socket.io-client', () => ({ io: (...args: unknown[]) => ioMock(...args) }));

let fake: FakeSocket;

async function loadSocketModule() {
  vi.resetModules();
  return import('@/lib/socket');
}

beforeEach(() => {
  window.localStorage.clear();
  fake = makeFakeSocket();
  ioMock.mockReset();
  ioMock.mockImplementation(() => fake);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('getSocket()', () => {
  it('lazily creates a single socket and reuses it', async () => {
    const mod = await loadSocketModule();
    expect(ioMock).not.toHaveBeenCalled();
    const a = mod.getSocket();
    const b = mod.getSocket();
    expect(a).toBe(b);
    expect(ioMock).toHaveBeenCalledTimes(1);
  });

  it('is created with autoConnect:false, reconnection on, and same-origin URL by default', async () => {
    const mod = await loadSocketModule();
    mod.getSocket();
    const [url, opts] = ioMock.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(url).toBeUndefined();
    expect(opts.autoConnect).toBe(false);
    expect(opts.reconnection).toBe(true);
    expect(opts.transports).toEqual(['websocket', 'polling']);
  });

  it('reads the JWT at handshake time via the auth callback (NFR-03: token not in query string)', async () => {
    const mod = await loadSocketModule();
    const { setToken } = await import('@/api/http');
    mod.getSocket();
    const opts = ioMock.mock.calls[0][1] as { auth: (cb: (d: { token: string }) => void) => void };
    expect(typeof opts.auth).toBe('function');

    const cb = vi.fn();
    opts.auth(cb);
    expect(cb).toHaveBeenCalledWith({ token: '' });

    setToken('jwt-abc');
    opts.auth(cb);
    expect(cb).toHaveBeenLastCalledWith({ token: 'jwt-abc' });
  });

  it('samples server time from session:ready, match:state, match:score and match:presence', async () => {
    const mod = await loadSocketModule();
    const time = await import('@/lib/time');
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    mod.getSocket();

    expect(Object.keys(fake.handlers).sort()).toEqual(['match:presence', 'match:score', 'match:state', 'session:ready']);

    fake.fire('session:ready', { serverTime: 1_004_000 });
    expect(time.getClockOffset()).toBe(4_000);
  });
});

describe('connect / disconnect / reset', () => {
  it('connectSocket connects only when not already connected', async () => {
    const mod = await loadSocketModule();
    mod.connectSocket();
    expect(fake.connect).toHaveBeenCalledTimes(1);
    mod.connectSocket();
    expect(fake.connect).toHaveBeenCalledTimes(1);
  });

  it('disconnectSocket is a no-op before the socket exists', async () => {
    const mod = await loadSocketModule();
    expect(() => mod.disconnectSocket()).not.toThrow();
    expect(ioMock).not.toHaveBeenCalled();
  });

  it('disconnectSocket disconnects an existing socket', async () => {
    const mod = await loadSocketModule();
    mod.connectSocket();
    mod.disconnectSocket();
    expect(fake.disconnect).toHaveBeenCalledTimes(1);
  });

  it('resetSocket tears down listeners and forces a fresh handshake next time (logout)', async () => {
    const mod = await loadSocketModule();
    mod.connectSocket();
    mod.resetSocket();
    expect(fake.removeAllListeners).toHaveBeenCalledTimes(1);
    expect(fake.disconnect).toHaveBeenCalledTimes(1);

    const second = makeFakeSocket();
    ioMock.mockImplementation(() => second);
    expect(mod.getSocket()).toBe(second);
    expect(ioMock).toHaveBeenCalledTimes(2);
  });
});

describe('emitWithAck()', () => {
  it('rejects immediately with DISCONNECTED when the socket is not connected', async () => {
    const mod = await loadSocketModule();
    const err = await mod.emitWithAck('ping:time', {}).catch((e) => e);
    expect(mod.isSocketError(err)).toBe(true);
    expect(err.code).toBe('DISCONNECTED');
    expect(fake.emit).not.toHaveBeenCalled();
  });

  it('resolves with the ok payload when the server acks ok:true', async () => {
    const mod = await loadSocketModule();
    mod.connectSocket();
    fake.emit.mockImplementation((_event: string, _payload: unknown, ack: Handler) => {
      ack({ ok: true, accepted: true, correct: true, points: 120, score: 320 });
    });

    const res = await mod.emitWithAck('match:answer', { matchId: 'm1', questionIndex: 2, optionIndex: 1 });
    expect(fake.emit).toHaveBeenCalledWith('match:answer', { matchId: 'm1', questionIndex: 2, optionIndex: 1 }, expect.any(Function));
    expect(res).toMatchObject({ accepted: true, correct: true, points: 120, score: 320 });
  });

  it('rejects with SocketRequestError carrying the server code when ok:false', async () => {
    const mod = await loadSocketModule();
    mod.connectSocket();
    fake.emit.mockImplementation((_e: string, _p: unknown, ack: Handler) => {
      ack({ ok: false, error: { code: 'ALREADY_ANSWERED', message: 'You already answered this question', matchId: 'm1' } });
    });

    const err = await mod.emitWithAck('match:answer', { matchId: 'm1', questionIndex: 0, optionIndex: 0 }).catch((e) => e);
    expect(err).toBeInstanceOf(mod.SocketRequestError);
    expect(err.name).toBe('SocketRequestError');
    expect(err.code).toBe('ALREADY_ANSWERED');
    expect(err.message).toBe('You already answered this question');
    expect(err.matchId).toBe('m1');
  });

  it('rejects with INTERNAL_ERROR for a malformed ack', async () => {
    const mod = await loadSocketModule();
    mod.connectSocket();
    fake.emit.mockImplementation((_e: string, _p: unknown, ack: Handler) => ack({ ok: false }));
    const err = await mod.emitWithAck('queue:leave', {}).catch((e) => e);
    expect(err.code).toBe('INTERNAL_ERROR');
  });

  it('rejects with TIMEOUT when the server never acks', async () => {
    vi.useFakeTimers();
    const mod = await loadSocketModule();
    mod.connectSocket();
    fake.emit.mockImplementation(() => {}); // never acks

    const p = mod.emitWithAck('queue:join', { categoryId: null }, 2_000);
    const assertion = expect(p).rejects.toMatchObject({ code: 'TIMEOUT' });
    await vi.advanceTimersByTimeAsync(2_001);
    await assertion;
  });

  it('clears the timeout once an ack arrives (no late rejection)', async () => {
    vi.useFakeTimers();
    const mod = await loadSocketModule();
    mod.connectSocket();
    fake.emit.mockImplementation((_e: string, _p: unknown, ack: Handler) => ack({ ok: true, serverTime: 1 }));
    const res = await mod.emitWithAck('ping:time', {}, 1_000);
    expect(res).toMatchObject({ serverTime: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('SocketRequestError falls back to the code when message is empty', async () => {
    const mod = await loadSocketModule();
    const err = new mod.SocketRequestError({ code: 'RATE_LIMITED', message: '' });
    expect(err.message).toBe('RATE_LIMITED');
    expect(mod.isSocketError(err)).toBe(true);
    expect(mod.isSocketError(new Error('x'))).toBe(false);
  });
});
