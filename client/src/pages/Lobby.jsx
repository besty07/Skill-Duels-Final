import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Check, Copy, KeyRound, Shuffle, Swords, Users, X } from 'lucide-react';
import { categoriesApi, errorMessage, qk } from '@/api';
import { useSocket } from '@/context/SocketContext';
import { useToast } from '@/context/ToastContext';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { isSocketError } from '@/lib/socket';
import { formatClock } from '@/lib/time';
import { Alert } from '@/components/ui/Alert';
import { ErrorState } from '@/components/ui/ErrorState';
import { Button } from '@/components/ui/Button';
import { InputField, SelectField } from '@/components/ui/Field';
import { Tag } from '@/components/ui/Primitives';

const ANY = '';

function socketMessage(err) {
  if (!isSocketError(err)) return 'Something went wrong. Try again.';
  switch (err.code) {
    case 'NO_QUESTIONS':
      return 'That category has no questions yet. Pick another one.';
    case 'ROOM_NOT_FOUND':
      return 'No open room with that code. Check it with your friend.';
    case 'ROOM_FULL':
      return 'That room already started.';
    case 'ROOM_OWN':
      return 'That is your own room — share the code with someone else.';
    case 'ALREADY_IN_MATCH':
      return 'You are already in a duel. Rejoin it to continue.';
    case 'ALREADY_QUEUED':
      return 'You are already in the queue.';
    case 'DISCONNECTED':
      return 'Connecting to the game server… try again in a moment.';
    default:
      return err.message || 'Something went wrong. Try again.';
  }
}

export function Lobby() {
  useDocumentTitle('Find a duel');
  const navigate = useNavigate();
  const params = useParams();
  const { status: connection, activeMatchId, queue, room, joinQueue, leaveQueue, createRoom, joinRoom, cancelRoom } = useSocket();
  const { notify } = useToast();

  const categories = useQuery({ queryKey: qk.categories, queryFn: categoriesApi.list });
  const [categoryId, setCategoryId] = useState(params.categoryId ?? ANY);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [joinCode, setJoinCode] = useState('');
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(Date.now());
  const initiated = useRef(false);
  const matchAtMount = useRef(activeMatchId);

  useEffect(() => {
    if (params.categoryId) setCategoryId(params.categoryId);
  }, [params.categoryId]);

  // Tick for the "waiting for" clock.
  useEffect(() => {
    if (!queue && !room) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [queue, room]);

  // Navigate to the battle as soon as the server pairs us.
  useEffect(() => {
    if (!activeMatchId) return;
    if (initiated.current || activeMatchId !== matchAtMount.current) {
      navigate(`/battle/${activeMatchId}`, { replace: true });
    }
  }, [activeMatchId, navigate]);

  // Explain room expiry/cancellation coming from the server.
  useEffect(() => {
    if (room?.status === 'expired') setError('Nobody joined in time — the room expired. Create a new one when your friend is ready.');
    if (room?.status === 'cancelled') setError(null);
  }, [room?.status]);

  const list = useMemo(() => categories.data?.categories ?? [], [categories.data]);
  const selected = useMemo(() => list.find((c) => c.id === categoryId) ?? null, [list, categoryId]);
  const selectedName = selected?.name ?? 'Any category';
  const waitingRoom = room && room.status === 'waiting' ? room : null;
  const connected = connection === 'connected';

  const act = async (kind, fn) => {
    setBusy(kind);
    setError(null);
    initiated.current = true;
    try {
      await fn();
    } catch (err) {
      setError(socketMessage(err));
      if (isSocketError(err) && err.code === 'ALREADY_IN_MATCH' && err.matchId) navigate(`/battle/${err.matchId}`, { replace: true });
    } finally {
      setBusy(null);
    }
  };

  const onJoinRoom = (e) => {
    e.preventDefault();
    const code = joinCode.trim().toUpperCase();
    if (code.length < 4) {
      setError('Enter the room code your friend shared.');
      return;
    }
    void act('join', () => joinRoom(code));
  };

  const copyCode = async () => {
    if (!waitingRoom) return;
    try {
      await navigator.clipboard.writeText(waitingRoom.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      notify({ kind: 'info', title: `Room code: ${waitingRoom.code}` });
    }
  };

  const categoryLabel = (id) => (id ? (list.find((c) => c.id === id)?.name ?? 'Category') : 'Any category');

  return (
    <div className="page page-narrow">
      <header className="page-header">
        <div>
          <p className="eyebrow">Matchmaking</p>
          <h1>Find a duel</h1>
          <p>Queue for the next available opponent, or open a private room and share the code.</p>
        </div>
      </header>

      {activeMatchId && activeMatchId === matchAtMount.current && (
        <Alert kind="warning" role="status">
          <div className="row-between" style={{ flexWrap: 'wrap' }}>
            <span>
              <strong>You already have a duel running.</strong> Finish it before starting another.
            </span>
            <Link to={`/battle/${activeMatchId}`} className="btn btn-primary btn-sm" data-testid="button-rejoin-match">
              Rejoin duel
            </Link>
          </div>
        </Alert>
      )}

      {!connected && (
        <Alert kind={connection === 'unauthorized' ? 'error' : 'info'} role="status">
          {connection === 'unauthorized' ? 'Your session expired. Sign in again to play.' : 'Connecting to the game server… matchmaking unlocks the moment the connection is live.'}
        </Alert>
      )}

      {error && <Alert kind="error">{error}</Alert>}

      {categories.isError && categories.data && <Alert kind="error">{errorMessage(categories.error)}</Alert>}
      {categories.isError && !categories.data && (
        <ErrorState title="Could not load categories" error={categories.error} onRetry={categories.refetch} retrying={categories.isFetching} />
      )}

      <section className="card lobby-card" aria-labelledby="quick-title">
        <div className="card-body stack">
          <div className="row-between">
            <h2 id="quick-title" className="row">
              <Swords size={18} aria-hidden="true" /> Quick match
            </h2>
            {queue && (
              <Tag tone="primary">
                <span className="dot dot-live" aria-hidden="true" /> In queue
              </Tag>
            )}
          </div>

          {queue ? (
            <div className="queue-wait">
              <div className="queue-pulse" aria-hidden="true">
                <Users size={28} />
              </div>
              <div className="stack stack-sm" style={{ flex: 1 }}>
                <strong role="status" aria-live="polite">
                  Looking for an opponent in {categoryLabel(queue.categoryId)}…
                </strong>
                <span className="muted text-sm">
                  <span aria-hidden="true">Waiting {formatClock(now - (queue.queuedAt ?? now))}. </span>
                  You will be paired with the next player who queues for this category or for “any”.
                </span>
              </div>
              <Button variant="outline" onClick={() => act('queue', leaveQueue)} loading={busy === 'queue'} icon={<X size={16} aria-hidden="true" />} data-testid="button-leave-queue">
                Leave queue
              </Button>
            </div>
          ) : (
            <>
              <SelectField id="lobby-category" label="Category" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} hint={categories.isPending ? 'Loading categories…' : selected ? selected.description || undefined : 'The server picks a category both players can play.'} disabled={categories.isPending || Boolean(waitingRoom)}>
                <option value={ANY}>Any category</option>
                {list.map((c) => (
                  <option key={c.id} value={c.id} disabled={c.questionCount === 0}>
                    {c.name}
                    {c.questionCount === 0 ? ' (no questions yet)' : ''}
                  </option>
                ))}
              </SelectField>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <Button variant="primary" size="lg" onClick={() => act('queue', () => joinQueue(categoryId || null))} loading={busy === 'queue'} disabled={!connected || Boolean(waitingRoom) || Boolean(activeMatchId)} icon={<Swords size={18} aria-hidden="true" />} data-testid="button-find-match">
                  Find match · {selectedName}
                </Button>
                {categoryId && (
                  <Button variant="ghost" onClick={() => setCategoryId(ANY)} icon={<Shuffle size={16} aria-hidden="true" />}>
                    Switch to any
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      </section>

      <div className="grid grid-2">
        <section className="card" aria-labelledby="room-title">
          <div className="card-body stack">
            <h2 id="room-title" className="row">
              <Users size={18} aria-hidden="true" /> Private room
            </h2>
            {waitingRoom ? (
              <div className="stack" role="status" aria-live="polite">
                <p className="muted text-sm">Share this code. The duel starts the moment your friend joins ({categoryLabel(waitingRoom.categoryId)}).</p>
                <div className="room-code">
                  <span className="mono" data-testid="text-room-code" aria-label={`Room code ${waitingRoom.code.split('').join(' ')}`}>
                    {waitingRoom.code}
                  </span>
                  <Button variant="outline" size="sm" onClick={copyCode} icon={copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />} aria-live="polite">
                    {copied ? 'Copied' : 'Copy'}
                  </Button>
                </div>
                <div className="row-between">
                  <span className="muted text-sm">
                    <span className="dot dot-live" aria-hidden="true" style={{ display: 'inline-block', marginRight: 6 }} />
                    Waiting for a challenger…
                  </span>
                  <Button variant="ghost" size="sm" onClick={() => act('room', cancelRoom)} loading={busy === 'room'} data-testid="button-cancel-room">
                    Cancel room
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <p className="muted text-sm">Create a room in {selectedName.toLowerCase() === 'any category' ? 'any category' : selectedName} and send the code to a friend.</p>
                <Button variant="secondary" onClick={() => act('room', () => createRoom(categoryId || null))} loading={busy === 'room'} disabled={!connected || Boolean(queue) || Boolean(activeMatchId)} data-testid="button-create-room">
                  Create room
                </Button>
              </>
            )}
          </div>
        </section>

        <section className="card" aria-labelledby="join-title">
          <form className="card-body stack" onSubmit={onJoinRoom}>
            <h2 id="join-title" className="row">
              <KeyRound size={18} aria-hidden="true" /> Join with a code
            </h2>
            <InputField
              id="room-code"
              label="Room code"
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8))}
              placeholder="A1B2C3"
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              className="mono"
              data-testid="input-room-code"
              disabled={!connected}
            />
            <Button type="submit" variant="outline" loading={busy === 'join'} disabled={!connected || Boolean(activeMatchId)} data-testid="button-join-room">
              Join room
            </Button>
          </form>
        </section>
      </div>
    </div>
  );
}
