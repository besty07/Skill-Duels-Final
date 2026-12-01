/**
 * Motion: welcome steps slide in the direction of travel; the stylesheet stays within its limits.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Welcome } from '@/pages/Welcome';
import { authedAs, makeUser, mockFetchRoutes, renderWithProviders } from './test-utils';

const css = (name) => readFileSync(resolve(process.cwd(), 'src/styles', name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

describe('welcome step transitions', () => {
  const panel = () => document.querySelector('.step-panel');
  const click = (name) => userEvent.click(screen.getByRole('button', { name }));

  it('slides forward on Next and back on Back, keeping focus on the new heading', async () => {
    mockFetchRoutes({ 'GET /api/categories': { categories: [] } });
    renderWithProviders(<Welcome />, { auth: authedAs(makeUser({ onboardingPending: true })) });
    expect(panel()).toHaveClass('step-forward');
    const first = panel();

    await click('Next');
    expect(panel()).toHaveClass('step-forward');
    // A new element, so the animation plays again.
    expect(panel()).not.toBe(first);

    await click('Back');
    expect(panel()).toHaveClass('step-back');
    expect(panel()).not.toHaveClass('step-forward');
    expect(screen.getByRole('heading', { level: 1, name: 'How a duel works' })).toHaveFocus();
  });
});

describe('motion stylesheet', () => {
  it('is part of the app stylesheet', () => {
    expect(css('index.css')).toContain("@import './motion.css';");
  });

  it('removes animation delays for reduced motion', () => {
    const reduced = css('base.css').split('@media (prefers-reduced-motion: reduce)')[1];
    expect(reduced).toContain('animation-delay: 0s !important;');
  });

  it('adds nothing to the live duel screen', () => {
    const withoutExclusions = css('motion.css').replace(/:not\((?:[^()]|\([^()]*\))*\)/g, '');
    expect(withoutExclusions).not.toContain('.battle');
  });

  it('never leaves a transform applied after an entrance, so hover effects keep working', () => {
    const animations = css('motion.css').match(/\banimation:[^;]+;/g) ?? [];
    expect(animations.length).toBeGreaterThan(0);
    for (const rule of animations) expect(rule).toMatch(/\bbackwards;$/);
  });

  it('finishes every staggered list within half a second', () => {
    const delays = [...css('motion.css').matchAll(/animation-delay:\s*(\d+)ms/g)].map((m) => Number(m[1]));
    expect(delays.length).toBeGreaterThan(0);
    // Longest delay (280ms) plus the 220ms item entrance is 500ms.
    expect(Math.max(...delays)).toBeLessThanOrEqual(280);
    const itemRules = (css('motion.css').match(/[^{}]*(?:match-list|leaderboard-table)[^{}]*\{[^}]*\banimation:[^;]+;/g) ?? []).join('\n');
    expect(itemRules).toContain('var(--duration-base)');
    expect(itemRules).not.toContain('var(--duration-slow)');
  });
});
