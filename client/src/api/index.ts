import { http } from './http';
import type {
  AdminStats,
  Badge,
  Category,
  GlobalLeaderboard,
  HistoryResponse,
  MatchDetail,
  ProfileResponse,
  Question,
  QuestionInput,
  User,
  WeeklyLeaderboard,
} from '@/types';

export * from './http';

/* Auth (§2.2) ------------------------------------------------------- */
export const authApi = {
  register: (body: { username: string; email: string; password: string }) =>
    http.post<{ token: string; user: User }>('/api/auth/register', body, { silent401: true }),
  login: (body: { email: string; password: string }) =>
    http.post<{ token: string; user: User }>('/api/auth/login', body, { silent401: true }),
  me: () => http.get<{ user: User }>('/api/auth/me'),
};

/* Categories (§2.3) ------------------------------------------------- */
export const categoriesApi = {
  list: () => http.get<{ categories: Category[] }>('/api/categories'),
  get: (id: string) => http.get<{ category: Category }>(`/api/categories/${id}`),
};

/* Leaderboards (§2.4) ----------------------------------------------- */
export const leaderboardApi = {
  global: (params: { page?: number; limit?: number } = {}) =>
    http.get<GlobalLeaderboard>('/api/leaderboard/global', { query: params }),
  weekly: (params: { page?: number; limit?: number } = {}) =>
    http.get<WeeklyLeaderboard>('/api/leaderboard/weekly', { query: params }),
};

/* Profile & history (§2.5) ------------------------------------------ */
export const profileApi = {
  me: () => http.get<ProfileResponse>('/api/profile'),
  history: (params: { page?: number; limit?: number } = {}) =>
    http.get<HistoryResponse>('/api/profile/history', { query: params }),
  user: (userId: string) => http.get<ProfileResponse>(`/api/profile/${userId}`),
};

export const matchesApi = {
  get: (matchId: string) => http.get<{ match: MatchDetail }>(`/api/matches/${matchId}`),
};

/* Badges (§2.6) ----------------------------------------------------- */
export const badgesApi = {
  list: () => http.get<{ badges: Badge[] }>('/api/badges'),
};

/* Admin (§2.7) ------------------------------------------------------ */
export interface QuestionListParams {
  categoryId?: string;
  search?: string;
  difficulty?: string;
  isActive?: boolean | '';
  page?: number;
  limit?: number;
}

export const adminApi = {
  categories: {
    list: () => http.get<{ categories: Category[] }>('/api/admin/categories'),
    create: (body: Partial<Pick<Category, 'name' | 'description' | 'icon' | 'isActive'>>) =>
      http.post<{ category: Category }>('/api/admin/categories', body),
    update: (id: string, body: Partial<Pick<Category, 'name' | 'description' | 'icon' | 'isActive'>>) =>
      http.put<{ category: Category }>(`/api/admin/categories/${id}`, body),
    remove: (id: string) => http.delete<{ deleted: boolean; questionsDeleted: number }>(`/api/admin/categories/${id}`),
  },
  questions: {
    list: (params: QuestionListParams = {}) =>
      http.get<{ questions: Question[]; page: number; limit: number; total: number }>('/api/admin/questions', {
        query: { ...params, isActive: params.isActive === '' ? undefined : params.isActive },
      }),
    get: (id: string) => http.get<{ question: Question }>(`/api/admin/questions/${id}`),
    create: (body: Partial<QuestionInput>) => http.post<{ question: Question }>('/api/admin/questions', body),
    bulk: (questions: Partial<QuestionInput>[]) =>
      http.post<{ inserted: number; questions: Question[] }>('/api/admin/questions/bulk', { questions }),
    update: (id: string, body: Partial<QuestionInput>) => http.put<{ question: Question }>(`/api/admin/questions/${id}`, body),
    remove: (id: string) => http.delete<{ deleted: boolean }>(`/api/admin/questions/${id}`),
  },
  users: {
    list: (params: { search?: string; page?: number; limit?: number } = {}) =>
      http.get<{ users: User[]; page: number; limit: number; total: number }>('/api/admin/users', { query: params }),
    setRole: (id: string, role: 'player' | 'admin') => http.patch<{ user: User }>(`/api/admin/users/${id}/role`, { role }),
  },
  stats: () => http.get<AdminStats>('/api/admin/stats'),
};

/** Stable query keys so invalidation is predictable across pages. */
export const qk = {
  me: ['auth', 'me'] as const,
  categories: ['categories'] as const,
  category: (id: string) => ['categories', id] as const,
  leaderboardGlobal: (page: number) => ['leaderboard', 'global', page] as const,
  leaderboardWeekly: (page: number) => ['leaderboard', 'weekly', page] as const,
  profile: ['profile'] as const,
  history: (page: number) => ['profile', 'history', page] as const,
  match: (id: string) => ['matches', id] as const,
  badges: ['badges'] as const,
  adminCategories: ['admin', 'categories'] as const,
  adminQuestions: (params: QuestionListParams) => ['admin', 'questions', params] as const,
  adminUsers: (params: { search?: string; page?: number }) => ['admin', 'users', params] as const,
  adminStats: ['admin', 'stats'] as const,
};
