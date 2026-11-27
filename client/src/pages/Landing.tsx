import { Link } from 'react-router-dom';
import { ArrowRight, Moon, Sun } from 'lucide-react';
import { Logo } from '@/components/Logo';
import { useTheme } from '@/context/ThemeContext';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { TIERS } from '@/lib/rank';

const steps = [
  { n: '01', title: 'Pick a category', body: 'Technical, aptitude, logical reasoning — or let the queue choose for you.' },
  { n: '02', title: 'Get paired', body: 'Join the queue or send a six-character room code to a friend. Both of you receive the exact same questions.' },
  { n: '03', title: 'Beat the clock', body: 'Fifteen seconds a question. A correct answer is worth 100 points, plus up to 50 for speed. Scores update live on both screens.' },
  { n: '04', title: 'Bank the XP', body: 'Wins, correct answers, perfect games and daily streaks all pay out. Rank up from Bronze to Master.' },
];

export function Landing() {
  useDocumentTitle(null);
  const { theme, toggleTheme } = useTheme();

  return (
    <div className="landing">
      <a className="skip-link" href="#main">
        Skip to main content
      </a>
      <header className="landing-header">
        <Link to="/" className="row" aria-label="SkillDuels home">
          <Logo size={28} decorative />
          <span className="brand-name">SkillDuels</span>
        </Link>
        <nav aria-label="Account" className="row">
          <button type="button" className="btn btn-ghost btn-icon" onClick={toggleTheme} aria-label="Dark theme" aria-pressed={theme === 'dark'}>
            {theme === 'dark' ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
          </button>
          <Link to="/login" className="btn btn-ghost btn-sm" data-testid="link-login">
            Sign in
          </Link>
          <Link to="/register" className="btn btn-primary btn-sm" data-testid="link-register">
            Create account
          </Link>
        </nav>
      </header>

      <main id="main" tabIndex={-1}>
        <section className="landing-hero">
          <div className="landing-hero-copy">
            <p className="eyebrow">Competitive learning, one duel at a time</p>
            <h1>
              Seven questions. One opponent. <em>No second chances.</em>
            </h1>
            <p className="lede">
              SkillDuels pairs you with another student for a timed, head-to-head quiz. Every answer is scored on the server the moment it lands — so when the clock runs out, there is nothing to argue about.
            </p>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <Link to="/register" className="btn btn-primary btn-lg">
                Start duelling
                <ArrowRight size={18} aria-hidden="true" />
              </Link>
              <Link to="/login" className="btn btn-outline btn-lg">
                I have an account
              </Link>
            </div>
          </div>

          <div className="landing-board" aria-hidden="true">
            <div className="landing-board-head">
              <span className="tag tag-primary">Technical</span>
              <span className="mono">Q 4 / 7</span>
            </div>
            <div className="landing-board-q">Which HTTP status code means “Too Many Requests”?</div>
            <div className="landing-board-opts">
              <span>408</span>
              <span className="is-picked">429</span>
              <span>425</span>
              <span>451</span>
            </div>
            <div className="landing-board-scores">
              <div>
                <span className="label">ada</span>
                <span className="score me">486</span>
              </div>
              <div className="landing-board-timer">
                <span className="mono">07.3</span>
              </div>
              <div className="right">
                <span className="label">linus</span>
                <span className="score them">412</span>
              </div>
            </div>
          </div>
        </section>

        <section className="landing-steps" aria-labelledby="how-title">
          <div className="landing-steps-intro">
            <h2 id="how-title">How a duel works</h2>
            <p className="muted">From queue to result in under three minutes.</p>
          </div>
          <ol className="steps">
            {steps.map((s) => (
              <li key={s.n}>
                <span className="step-n mono">{s.n}</span>
                <div>
                  <h3>{s.title}</h3>
                  <p>{s.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section className="landing-tiers" aria-labelledby="tiers-title">
          <div>
            <h2 id="tiers-title">Six tiers. One ladder.</h2>
            <p className="muted">Lifetime XP decides your tier. The weekly board resets every Monday, so newcomers can top it too.</p>
          </div>
          <ol className="tier-ladder">
            {TIERS.map((t, i) => (
              <li key={t.tier} className={`tier-${t.tier.toLowerCase()}`}>
                <span className="tier-name">{t.tier}</span>
                <span className="tier-xp mono">{i === 0 ? '0' : t.minXp.toLocaleString()} XP</span>
              </li>
            ))}
          </ol>
        </section>

        <section className="landing-cta">
          <h2>Ready when you are.</h2>
          <Link to="/register" className="btn btn-primary btn-lg">
            Create a free account
          </Link>
        </section>
      </main>

      <footer className="landing-footer">
        <span className="muted text-sm">SkillDuels — peer-driven quiz duels for students.</span>
      </footer>
    </div>
  );
}
