import { useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Swords } from 'lucide-react';
import { categoriesApi, qk } from '@/api';
import { useAuth } from '@/context/AuthContext';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { Logo } from '@/components/Logo';
import { Button } from '@/components/ui/Button';
import { ErrorState } from '@/components/ui/ErrorState';
import { SelectField } from '@/components/ui/Field';

const ANY = '';

const STEPS = [
  { title: 'How a duel works', text: 'Two players answer the same timed questions. Each correct answer earns 100 points, plus up to 50 for speed.' },
  { title: 'How you progress', text: 'A win earns 50 XP, a draw 30 and a loss 15, plus 10 for every correct answer. XP moves you up the rank tiers, and achievements unlock badges.' },
  { title: 'Pick your ground', text: 'Choose a category for your first duel, or let the server pick one.' },
];

/** First-time introduction for new players, ending in their first duel. */
export function Welcome() {
  useDocumentTitle('Welcome');
  const { user, completeOnboarding } = useAuth();
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  // Which way the step content slides in.
  const [direction, setDirection] = useState('forward');
  const [categoryId, setCategoryId] = useState(ANY);
  const headingRef = useRef(null);
  // Finishing clears the pending flag; this keeps the redirect below from overriding the destination.
  const leaving = useRef(false);

  const isLast = step === STEPS.length - 1;
  const categories = useQuery({ queryKey: qk.categories, queryFn: categoriesApi.list });
  const list = categories.data?.categories ?? [];

  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  if (!user?.onboardingPending && !leaving.current) return <Navigate to="/dashboard" replace />;

  const finish = (to) => {
    leaving.current = true;
    void completeOnboarding();
    navigate(to, { replace: true, state: { welcome: true } });
  };

  const { title, text } = STEPS[step];
  const goTo = (next) => {
    setDirection(next > step ? 'forward' : 'back');
    setStep(next);
  };

  return (
    <main id="main" className="status-screen" tabIndex={-1}>
      <div className="card welcome-card">
        <div className="card-body stack">
          <div className="row-between">
            <Logo size={32} decorative />
            <span className="eyebrow">
              Step {step + 1} of {STEPS.length}
            </span>
          </div>
          {/* Keyed by step so each one animates in. */}
          <div key={step} className={`stack step-panel step-${direction}`}>
            <h1 ref={headingRef} tabIndex={-1}>
              {title}
            </h1>
            <p className="muted">{text}</p>

            {isLast && (
              <>
                <SelectField id="welcome-category" label="Category" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} hint={categories.isPending ? 'Loading categories…' : undefined}>
                  <option value={ANY}>Any category</option>
                  {list.map((c) => (
                    <option key={c.id} value={c.id} disabled={c.questionCount === 0}>
                      {c.name}
                      {c.questionCount === 0 ? ' (no questions yet)' : ''}
                    </option>
                  ))}
                </SelectField>
                {categories.isError && !categories.data && (
                  <ErrorState title="Could not load categories" error={categories.error} onRetry={categories.refetch} retrying={categories.isFetching} />
                )}
              </>
            )}
          </div>

          <div className="row-between welcome-actions">
            <Button variant="ghost" onClick={() => finish('/dashboard')}>
              Skip
            </Button>
            <div className="row">
              {step > 0 && (
                <Button variant="outline" onClick={() => goTo(step - 1)}>
                  Back
                </Button>
              )}
              {isLast ? (
                <Button key="finish" variant="primary" onClick={() => finish(categoryId ? `/play/${categoryId}` : '/play')} icon={<Swords size={16} aria-hidden="true" />}>
                  Find my first duel
                </Button>
              ) : (
                <Button key="next" variant="primary" onClick={() => goTo(step + 1)}>
                  Next
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
