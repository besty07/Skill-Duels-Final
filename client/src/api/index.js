import { http } from './http';

export * from './http';

/* Auth (§2.2) ------------------------------------------------------- */
export const authApi = {
  register: (body) =>
    http.post('/api/auth/register', body, { silent401: true }),
  login: (body) =>
    http.post('/api/auth/login', body, { silent401: true }),
  me: () => http.get('/api/auth/me'),
  logout: () => http.post('/api/auth/logout', undefined, { silent401: true }),
};

/* Categories (§2.3) ------------------------------------------------- */
export const categoriesApi = {
  list: () => http.get('/api/categories'),
  get: (id) => http.get(`/api/categories/${id}`),
};

/* Leaderboards (§2.4) ----------------------------------------------- */
export const leaderboardApi = {
  global: (params = {}) =>
    http.get('/api/leaderboard/global', { query: params }),
  weekly: (params = {}) =>
    http.get('/api/leaderboard/weekly', { query: params }),
};

/* Profile & history (§2.5) ------------------------------------------ */
export const profileApi = {
  me: () => http.get('/api/profile'),
  completeOnboarding: () => http.post('/api/profile/onboarding'),
  history: (params = {}) =>
    http.get('/api/profile/history', { query: params }),
  user: (userId) => http.get(`/api/profile/${userId}`),
};

export const matchesApi = {
  get: (matchId) => http.get(`/api/matches/${matchId}`),
};

/* Badges (§2.6) ----------------------------------------------------- */
export const badgesApi = {
  list: () => http.get('/api/badges'),
};

/* Admin (§2.7) ------------------------------------------------------ */
export const adminApi = {
  categories: {
    list: () => http.get('/api/admin/categories'),
    create: (body) =>
      http.post('/api/admin/categories', body),
    update: (id, body) =>
      http.put(`/api/admin/categories/${id}`, body),
    remove: (id) => http.delete(`/api/admin/categories/${id}`),
  },
  questions: {
    list: (params = {}) =>
      http.get('/api/admin/questions', {
        query: { ...params, isActive: params.isActive === '' ? undefined : params.isActive },
      }),
    get: (id) => http.get(`/api/admin/questions/${id}`),
    create: (body) => http.post('/api/admin/questions', body),
    bulk: (questions) =>
      http.post('/api/admin/questions/bulk', { questions }),
    update: (id, body) => http.put(`/api/admin/questions/${id}`, body),
    remove: (id) => http.delete(`/api/admin/questions/${id}`),
  },
  users: {
    list: (params = {}) =>
      http.get('/api/admin/users', { query: params }),
    setRole: (id, role) => http.patch(`/api/admin/users/${id}/role`, { role }),
  },
  stats: () => http.get('/api/admin/stats'),
};

/** Stable query keys so invalidation is predictable across pages. */
export const qk = {
  me: ['auth', 'me'],
  categories: ['categories'],
  category: (id) => ['categories', id],
  leaderboardGlobal: (page) => ['leaderboard', 'global', page],
  leaderboardWeekly: (page) => ['leaderboard', 'weekly', page],
  profile: ['profile'],
  history: (page) => ['profile', 'history', page],
  match: (id) => ['matches', id],
  badges: ['badges'],
  adminCategories: ['admin', 'categories'],
  adminQuestions: (params) => ['admin', 'questions', params],
  adminUsers: (params) => ['admin', 'users', params],
  adminStats: ['admin', 'stats'],
};
