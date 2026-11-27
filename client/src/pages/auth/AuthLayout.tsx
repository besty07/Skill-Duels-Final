import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Moon, Sun } from 'lucide-react';
import { Logo } from '@/components/Logo';
import { useTheme } from '@/context/ThemeContext';

export function AuthLayout({ title, subtitle, children, footer }: { title: string; subtitle?: ReactNode; children: ReactNode; footer: ReactNode }) {
  const { theme, toggleTheme } = useTheme();
  return (
    <div className="auth">
      <a className="skip-link" href="#main">
        Skip to main content
      </a>
      <aside className="auth-aside" aria-label="About SkillDuels">
        <Link to="/" className="row" aria-label="SkillDuels home">
          <Logo size={28} decorative />
          <span className="brand-name">SkillDuels</span>
        </Link>
        <div className="auth-aside-copy">
          <h2>
            Seven questions.
            <br />
            One opponent.
            <br />
            <em>No second chances.</em>
          </h2>
          <p>Head-to-head quiz duels across technical, aptitude and logical reasoning. Answer fast, score higher, earn XP, and climb the weekly board.</p>
          <div className="auth-scoreboard" aria-hidden="true">
            <div className="player left">
              <span className="label">You</span>
              <span className="score">620</span>
            </div>
            <span className="vs">VS</span>
            <div className="player right">
              <span className="label">Rival</span>
              <span className="score">585</span>
            </div>
          </div>
        </div>
        <dl className="auth-aside-foot">
          <div>
            <dt>Per question</dt>
            <dd>15 s</dd>
          </div>
          <div>
            <dt>Fast answer bonus</dt>
            <dd>+50</dd>
          </div>
          <div>
            <dt>Victory</dt>
            <dd>+50 XP</dd>
          </div>
        </dl>
      </aside>
      <main id="main" className="auth-main" tabIndex={-1}>
        <div className="auth-card">
          <div className="auth-top">
            <Link to="/" className="row" aria-label="SkillDuels home">
              <Logo size={24} decorative />
              <span className="strong">SkillDuels</span>
            </Link>
            <button type="button" className="btn btn-ghost btn-icon" onClick={toggleTheme} aria-label="Dark theme" aria-pressed={theme === 'dark'}>
              {theme === 'dark' ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
            </button>
          </div>
          <div className="stack stack-sm">
            <h1>{title}</h1>
            {subtitle && <p className="muted">{subtitle}</p>}
          </div>
          {children}
          <p className="switch">{footer}</p>
        </div>
      </main>
    </div>
  );
}
