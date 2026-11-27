import { Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from '@/components/layout/AppShell';
import { RedirectIfAuthed, RequireAdmin, RequireAuth } from '@/components/layout/Guards';
import { RouteAnnouncer } from '@/components/layout/RouteAnnouncer';
import { Landing } from '@/pages/Landing';
import { Login } from '@/pages/auth/Login';
import { Register } from '@/pages/auth/Register';
import { Dashboard } from '@/pages/Dashboard';
import { Categories } from '@/pages/Categories';
import { Lobby } from '@/pages/Lobby';
import { Battle } from '@/pages/Battle';
import { Leaderboard } from '@/pages/Leaderboard';
import { HistoryPage } from '@/pages/History';
import { MatchReview } from '@/pages/MatchReview';
import { Profile } from '@/pages/Profile';
import { AdminOverview } from '@/pages/admin/AdminOverview';
import { AdminCategories } from '@/pages/admin/AdminCategories';
import { AdminQuestions } from '@/pages/admin/AdminQuestions';
import { NotFound } from '@/pages/NotFound';

export function App() {
  return (
    <>
      <RouteAnnouncer />
      <Routes>
        <Route element={<RedirectIfAuthed />}>
          <Route path="/" element={<Landing />} />
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
        </Route>

        <Route element={<RequireAuth />}>
          <Route element={<AppShell />}>
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="/play" element={<Lobby />} />
            <Route path="/play/:categoryId" element={<Lobby />} />
            <Route path="/categories" element={<Categories />} />
            <Route path="/battle/:matchId" element={<Battle />} />
            <Route path="/leaderboard" element={<Leaderboard />} />
            <Route path="/history" element={<HistoryPage />} />
            <Route path="/matches/:matchId" element={<MatchReview />} />
            <Route path="/profile" element={<Profile />} />
            <Route path="/players/:userId" element={<Profile />} />
            <Route element={<RequireAdmin />}>
              <Route path="/admin" element={<AdminOverview />} />
              <Route path="/admin/categories" element={<AdminCategories />} />
              <Route path="/admin/questions" element={<AdminQuestions />} />
            </Route>
          </Route>
        </Route>

        <Route path="/home" element={<Navigate to="/dashboard" replace />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </>
  );
}
