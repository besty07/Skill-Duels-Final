/**
 * Shared entity and protocol types. Mirrors docs/CONTRACT.md v1.0 exactly —
 * if the contract changes, change it here first and let the compiler find the rest.
 */

export type Role = 'player' | 'admin';

export type Tier = 'Bronze' | 'Silver' | 'Gold' | 'Platinum' | 'Diamond' | 'Master';

export interface Rank {
  tier: Tier;
  position: number;
  nextTier: Tier | null;
  nextTierXp: number | null;
}

export interface Badge {
  key: string;
  name: string;
  description: string;
  icon: string;
  earnedAt?: number;
}

export interface UserStats {
  matchesPlayed: number;
  wins: number;
  losses: number;
  draws: number;
  correctAnswers: number;
  questionsAnswered: number;
  currentWinStreak: number;
  bestWinStreak: number;
  dailyStreak: number;
  lastPlayedAt: number | null;
}

export interface User {
  id: string;
  username: string;
  email?: string;
  role: Role;
  xp: number;
  rank: Rank;
  badges: Badge[];
  stats: UserStats;
  createdAt: number;
}

export interface Category {
  id: string;
  name: string;
  slug: string;
  description: string;
  icon: string;
  questionCount: number;
  isActive: boolean;
  createdAt: number;
  updatedAt: number;
}

export type Difficulty = 'easy' | 'medium' | 'hard';

export interface Question {
  id: string;
  categoryId: string;
  text: string;
  options: string[];
  correctIndex: number;
  difficulty: Difficulty;
  explanation?: string;
  timeLimitMs: number;
  isActive: boolean;
  createdAt: number;
  updatedAt: number;
}

export type QuestionInput = Omit<Question, 'id' | 'createdAt' | 'updatedAt'>;

export type MatchStatus = 'active' | 'finished' | 'abandoned';
export type EndReason = 'completed' | 'forfeit' | 'abandoned';

export interface MatchSummaryPlayer {
  userId: string;
  username: string;
  score: number;
  correctCount: number;
  xpEarned: number;
}

export interface MatchSummary {
  id: string;
  status: MatchStatus;
  category: { id: string; name: string };
  questionCount: number;
  players: MatchSummaryPlayer[];
  winnerId: string | null;
  draw: boolean;
  endReason: EndReason;
  startedAt: number;
  finishedAt: number | null;
}

export interface AnswerRecord {
  optionIndex: number;
  correct: boolean;
  points: number;
  timeMs: number;
}

export interface ReviewQuestion {
  index: number;
  text: string;
  options: string[];
  correctIndex: number;
  explanation?: string;
  answers: Record<string, AnswerRecord>;
}

export interface MatchDetail extends MatchSummary {
  review?: ReviewQuestion[];
}

export interface LeaderboardEntry {
  position: number;
  userId: string;
  username: string;
  xp: number;
  tier: Tier;
  wins: number;
  matchesPlayed: number;
}

export interface GlobalLeaderboard {
  entries: LeaderboardEntry[];
  page: number;
  limit: number;
  total: number;
  me: LeaderboardEntry | null;
}

export interface WeeklyEntry {
  position: number;
  userId: string;
  username: string;
  xpEarned: number;
  matchesPlayed: number;
  wins: number;
}

export interface WeeklyLeaderboard {
  weekKey: string;
  weekStart: number;
  weekEnd: number;
  entries: WeeklyEntry[];
  page: number;
  limit: number;
  total: number;
  me: (Partial<WeeklyEntry> & { position: number; xpEarned: number }) | null;
}

export interface WeeklySnapshot {
  weekKey: string;
  xpEarned: number;
  matchesPlayed: number;
  wins: number;
}

export interface ProfileResponse {
  user: User;
  weekly: WeeklySnapshot;
  recentMatches: MatchSummary[];
}

export interface HistoryResponse {
  matches: MatchSummary[];
  page: number;
  limit: number;
  total: number;
}

export interface AdminStats {
  users: number;
  categories: number;
  questions: number;
  matches: { active: number; finished: number };
  onlineUsers: number;
  queueSize: number;
}

/* ------------------------------------------------------------------ */
/* Socket protocol                                                     */
/* ------------------------------------------------------------------ */

export type MatchPhase = 'countdown' | 'question' | 'reveal' | 'finished';

export interface MatchPlayer {
  userId: string;
  username: string;
  xp: number;
  tier: Tier;
  score: number;
  correctCount: number;
  connected: boolean;
  answeredCurrent: boolean;
}

export interface LiveQuestion {
  index: number;
  text: string;
  options: string[];
  difficulty: Difficulty;
  timeLimitMs: number;
  startedAt: number;
  endsAt: number;
}

export interface Reveal {
  correctIndex: number;
  explanation?: string;
  answers: Record<string, AnswerRecord>;
}

export type Outcome = 'win' | 'loss' | 'draw';

export interface XpBreakdownItem {
  key: string;
  label: string;
  xp: number;
}

export interface MatchResultPlayer {
  userId: string;
  username: string;
  score: number;
  correctCount: number;
  /** null when the match was abandoned (nobody answered). */
  outcome: Outcome | null;
  xpEarned: number;
  xpBefore: number;
  xpAfter: number;
  tierBefore: Tier;
  tierAfter: Tier;
  xpBreakdown: XpBreakdownItem[];
  newBadges: Badge[];
}

export interface MatchResult {
  winnerId: string | null;
  draw: boolean;
  endReason: EndReason;
  finishedAt: number;
  players: MatchResultPlayer[];
}

export interface MatchState {
  matchId: string;
  status: MatchStatus;
  phase: MatchPhase;
  category: { id: string; name: string };
  questionCount: number;
  questionIndex: number;
  serverTime: number;
  phaseStartedAt: number;
  phaseEndsAt: number | null;
  players: MatchPlayer[];
  question?: LiveQuestion | null;
  myAnswer?: AnswerRecord | null;
  reveal?: Reveal | null;
  /** true when the match is finished but the durable result is still being settled. */
  resultPending?: boolean;
  result: MatchResult | null;
}

export interface SessionReady {
  userId: string;
  serverTime: number;
  activeMatchId: string | null;
  queue: { categoryId: string | null } | null;
  room: { code: string; categoryId: string | null } | null;
}

export interface QueueStatus {
  status: 'queued' | 'left' | 'matched';
  categoryId: string | null;
  queuedAt?: number;
  matchId?: string;
}

export interface RoomStatus {
  code: string;
  status: 'waiting' | 'started' | 'cancelled' | 'expired';
  categoryId: string | null;
  matchId?: string;
}

export interface MatchScoreEvent {
  matchId: string;
  questionIndex: number;
  serverTime: number;
  players: Array<{ userId: string; score: number; correctCount: number; answeredCurrent: boolean }>;
  allAnswered: boolean;
}

export interface MatchPresenceEvent {
  matchId: string;
  userId: string;
  connected: boolean;
  serverTime: number;
}

export interface MatchFinishedEvent {
  matchId: string;
  /** null only in the rare case the server could not settle the match yet. */
  result: MatchResult | null;
}

export interface SocketErrorPayload {
  code: string;
  message: string;
  matchId?: string;
}

export type Ack<T> = ({ ok: true } & T) | { ok: false; error: SocketErrorPayload };

export interface AnswerAck {
  accepted: boolean;
  duplicate?: boolean;
  correct: boolean;
  points: number;
  timeMs?: number;
  score?: number;
}
