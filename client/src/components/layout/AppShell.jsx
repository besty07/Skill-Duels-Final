import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { History, LayoutDashboard, LogOut, Menu, Moon, Shield, Sun, Swords, Trophy, Layers, User as UserIcon, X, FolderCog, ListChecks, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useSocket } from '@/context/SocketContext';
import { useTheme } from '@/context/ThemeContext';
import { Logo } from '@/components/Logo';
import { Avatar } from '@/components/ui/Primitives';
import { ConnectionStatus } from '@/components/layout/ConnectionStatus';
import { formatXp } from '@/lib/rank';
import { SIDEBAR_KEY, storage } from '@/lib/storage';

const playerNav = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/play', label: 'Duel', icon: Swords },
  { to: '/categories', label: 'Categories', icon: Layers },
  { to: '/leaderboard', label: 'Leaderboard', icon: Trophy },
  { to: '/history', label: 'Match history', icon: History },
  { to: '/profile', label: 'Profile', icon: UserIcon },
];

const DRAWER_QUERY = '(max-width: 1023px)';

const adminNav = [
  { to: '/admin', label: 'Overview', icon: Shield, end: true },
  { to: '/admin/categories', label: 'Categories', icon: FolderCog },
  { to: '/admin/questions', label: 'Questions', icon: ListChecks },
];

export function AppShell({ children }) {
  const { user, isAdmin, logout } = useAuth();
  const { activeMatchId } = useSocket();
  const { theme, toggleTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const [drawerMode, setDrawerMode] = useState(() => (typeof window !== 'undefined' && 'matchMedia' in window ? window.matchMedia(DRAWER_QUERY).matches : false));
  const location = useLocation();
  const navigate = useNavigate();
  const asideRef = useRef(null);
  const openButtonRef = useRef(null);
  const [collapsed, setCollapsed] = useState(() => storage.get(SIDEBAR_KEY) === 'collapsed');
  // The icon rail exists only on desktop; the drawer always shows full labels.
  const rail = collapsed && !drawerMode;
  const toggleCollapsed = () => {
    storage.set(SIDEBAR_KEY, collapsed ? 'expanded' : 'collapsed');
    setCollapsed(!collapsed);
  };

  // Below the desktop breakpoint the sidebar is an off-canvas drawer.
  useEffect(() => {
    if (!('matchMedia' in window)) return;
    const mq = window.matchMedia(DRAWER_QUERY);
    const onChange = (e) => setDrawerMode(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Rail tooltips are fixed-position, so each needs its control's current height on screen.
  // The browser does not track that by itself once the sidebar has been scrolled.
  const placeTooltips = () => {
    if (!rail) return;
    asideRef.current?.querySelectorAll('a, button').forEach((control) => {
      const { top, height } = control.getBoundingClientRect();
      control.style.setProperty('--tip-y', `${top + height / 2}px`);
    });
  };

  // Close the drawer on navigation and on Escape.
  useEffect(() => setOpen(false), [location.pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  // A closed drawer is removed from the tab order and the accessibility tree
  // (`inert`); opening it moves focus inside and closing restores it.
  useEffect(() => {
    const aside = asideRef.current;
    if (!aside) return;
    const hidden = drawerMode && !open;
    aside.inert = hidden;
    if (hidden) aside.setAttribute('aria-hidden', 'true');
    else aside.removeAttribute('aria-hidden');
  }, [drawerMode, open]);

  const wasOpen = useRef(false);
  useEffect(() => {
    if (!drawerMode) return;
    if (open) {
      wasOpen.current = true;
      const id = window.setTimeout(() => asideRef.current?.querySelector('a, button')?.focus(), 30);
      return () => window.clearTimeout(id);
    }
    if (wasOpen.current) {
      wasOpen.current = false;
      openButtonRef.current?.focus();
    }
  }, [drawerMode, open]);

  const inBattle = location.pathname.startsWith('/battle/');

  return (
    <div className={`shell ${rail ? 'is-collapsed' : ''}`}>
      <a className="skip-link" href="#main">
        Skip to main content
      </a>

      <div className={`sidebar-backdrop ${open ? 'is-open' : ''}`} onClick={() => setOpen(false)} aria-hidden="true" />

      <aside ref={asideRef} className={`sidebar ${open ? 'is-open' : ''}`} id="sidebar" aria-label="Sidebar" onPointerOver={placeTooltips} onFocus={placeTooltips} onScroll={placeTooltips}>
        <div className="row-between sidebar-head">
          <Link to="/dashboard" className="sidebar-brand" aria-label="SkillDuels home">
            <Logo size={26} decorative />
            <span className="brand-name">SkillDuels</span>
          </Link>
          <button type="button" className="btn btn-ghost btn-icon menu-toggle" onClick={() => setOpen(false)} aria-label="Close menu">
            <X size={18} aria-hidden="true" />
          </button>
          {!drawerMode && (
            <button type="button" className="btn btn-ghost btn-icon rail-toggle" onClick={toggleCollapsed} aria-label={rail ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!rail} aria-controls="sidebar" data-testid="button-collapse-sidebar">
              {rail ? <PanelLeftOpen size={18} aria-hidden="true" /> : <PanelLeftClose size={18} aria-hidden="true" />}
              {rail && (
                <span className="nav-label" aria-hidden="true">
                  Expand sidebar
                </span>
              )}
            </button>
          )}
        </div>

        <nav className="sidebar-nav" aria-label="Main">
          <div className="sidebar-section">
            {playerNav.map(({ to, label, icon: Icon }) => (
              <NavLink key={to} to={to} className="nav-link" data-testid={`nav-${label.toLowerCase().replace(/\s+/g, '-')}`}>
                <Icon size={18} aria-hidden="true" />
                <span className="nav-label">{label}</span>
                {to === '/play' && activeMatchId && !inBattle && (
                  <span className="tag tag-primary nav-count">
                    Live<span className="visually-hidden"> — duel in progress</span>
                  </span>
                )}
              </NavLink>
            ))}
          </div>
          {isAdmin && (
            <div className="sidebar-section">
              <div className="eyebrow sidebar-section-title">Admin</div>
              {adminNav.map(({ to, label, icon: Icon, end }) => (
                <NavLink key={to} to={to} end={end} className="nav-link" data-testid={`nav-admin-${label.toLowerCase()}`}>
                  <Icon size={18} aria-hidden="true" />
                  <span className="nav-label">{label}</span>
                </NavLink>
              ))}
            </div>
          )}
        </nav>

        <div className="sidebar-footer">
          {user && (
            <Link to="/profile" className="sidebar-user" aria-label={`Your profile: ${user.username}, ${user.rank.tier}, ${formatXp(user.xp)} XP`}>
              <Avatar name={user.username} tone="primary" />
              <div className="truncate sidebar-user-text" style={{ minWidth: 0 }}>
                <div className="name truncate" data-testid="text-username">
                  {user.username}
                </div>
                <div className="meta truncate">
                  {user.rank.tier} · {formatXp(user.xp)} XP
                </div>
              </div>
              {rail && (
                <span className="nav-label" aria-hidden="true">
                  {user.username}
                </span>
              )}
            </Link>
          )}
          <div className="row sidebar-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={toggleTheme} aria-label="Dark theme" aria-pressed={theme === 'dark'} data-testid="button-theme">
              {theme === 'dark' ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
              <span className="nav-label" aria-hidden="true">
                {theme === 'dark' ? 'Light' : 'Dark'}
              </span>
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                logout();
                navigate('/login');
              }}
              data-testid="button-logout"
            >
              <LogOut size={16} aria-hidden="true" />
              <span className="nav-label">Sign out</span>
            </button>
          </div>
        </div>
      </aside>

      <div className="shell-main">
        <header className="topbar">
          <div className="row">
            <button ref={openButtonRef} type="button" className="btn btn-ghost btn-icon menu-toggle" onClick={() => setOpen(true)} aria-label="Open menu" aria-controls="sidebar" aria-expanded={open}>
              <Menu size={20} aria-hidden="true" />
            </button>
            <Link to="/dashboard" className="sidebar-brand menu-toggle" aria-label="SkillDuels home" style={{ padding: 0 }}>
              <Logo size={22} decorative />
            </Link>
          </div>
          <div className="topbar-actions">
            {activeMatchId && !inBattle && (
              <Link to={`/battle/${activeMatchId}`} className="btn btn-primary btn-sm" data-testid="button-rejoin-match">
                <Swords size={16} aria-hidden="true" />
                Rejoin duel
              </Link>
            )}
            <ConnectionStatus />
          </div>
        </header>
        <main id="main" tabIndex={-1}>
          {children ?? <Outlet />}
        </main>
      </div>
    </div>
  );
}
