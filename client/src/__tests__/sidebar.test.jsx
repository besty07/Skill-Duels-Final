/**
 * The desktop sidebar collapses to an icon rail; the tablet/phone drawer is unaffected.
 */
import { act, fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from '@/components/layout/AppShell';
import { SIDEBAR_KEY } from '@/lib/storage';
import { authedAs, makeAdmin, makeUser, renderWithProviders } from './test-utils';

const originalMatchMedia = window.matchMedia;
let drawer;
const listeners = new Set();

/** Simulate the viewport: `true` is narrower than 1024px. */
function setDrawer(value) {
  drawer = value;
  listeners.forEach((fn) => fn({ matches: value }));
}

beforeEach(() => {
  drawer = false;
  listeners.clear();
  window.matchMedia = (query) => {
    const isDrawerQuery = query.includes('max-width: 1023px');
    return {
      get matches() {
        return isDrawerQuery && drawer;
      },
      media: query,
      addEventListener: (_event, fn) => isDrawerQuery && listeners.add(fn),
      removeEventListener: (_event, fn) => listeners.delete(fn),
    };
  };
});
afterEach(() => {
  window.matchMedia = originalMatchMedia;
});

const mount = (user = makeUser()) => renderWithProviders(<AppShell>page</AppShell>, { auth: authedAs(user) });
const shell = () => document.querySelector('.shell');
const toggle = () => screen.getByTestId('button-collapse-sidebar');

describe('collapsible sidebar on desktop', () => {
  it('starts expanded, collapses and expands, and remembers the choice', async () => {
    mount();
    expect(toggle()).toHaveAccessibleName('Collapse sidebar');
    expect(toggle()).toHaveAttribute('aria-expanded', 'true');
    expect(toggle()).toHaveAttribute('aria-controls', 'sidebar');
    expect(shell()).not.toHaveClass('is-collapsed');

    await userEvent.click(toggle());
    expect(shell()).toHaveClass('is-collapsed');
    expect(toggle()).toHaveAccessibleName('Expand sidebar');
    expect(toggle()).toHaveAttribute('aria-expanded', 'false');
    expect(window.localStorage.getItem(SIDEBAR_KEY)).toBe('collapsed');
    expect(toggle()).toHaveFocus();

    await userEvent.click(toggle());
    expect(shell()).not.toHaveClass('is-collapsed');
    expect(toggle()).toHaveAccessibleName('Collapse sidebar');
    expect(window.localStorage.getItem(SIDEBAR_KEY)).toBe('expanded');
  });

  it.each([
    ['collapsed', true],
    ['expanded', false],
    ['banana', false],
  ])('restores a stored value of %s', (stored, collapsed) => {
    window.localStorage.setItem(SIDEBAR_KEY, stored);
    mount();
    expect(shell().classList.contains('is-collapsed')).toBe(collapsed);
  });

  it('keeps every control reachable by name when collapsed', () => {
    window.localStorage.setItem(SIDEBAR_KEY, 'collapsed');
    mount();
    expect(screen.getByRole('link', { name: 'Dashboard' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Leaderboard' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dark theme' })).toBeInTheDocument();
  });

  it('wraps each label so the rail can show it as a tooltip', () => {
    mount(makeAdmin());
    for (const id of ['nav-dashboard', 'nav-admin-questions', 'button-logout', 'button-theme']) {
      expect(screen.getByTestId(id).querySelector('.nav-label')).not.toBeNull();
    }
  });

  it('keeps the admin links when collapsed', () => {
    window.localStorage.setItem(SIDEBAR_KEY, 'collapsed');
    mount(makeAdmin());
    for (const id of ['nav-admin-overview', 'nav-admin-categories', 'nav-admin-questions']) {
      expect(screen.getByTestId(id)).toBeInTheDocument();
    }
  });
});

describe('drawer widths', () => {
  it('has no collapse button and ignores a stored collapsed choice', () => {
    drawer = true;
    window.localStorage.setItem(SIDEBAR_KEY, 'collapsed');
    mount();
    expect(screen.queryByTestId('button-collapse-sidebar')).not.toBeInTheDocument();
    expect(shell()).not.toHaveClass('is-collapsed');
  });

  it('drops the rail when a collapsed desktop window narrows, and restores it when widened', () => {
    window.localStorage.setItem(SIDEBAR_KEY, 'collapsed');
    mount();
    expect(shell()).toHaveClass('is-collapsed');
    act(() => setDrawer(true));
    expect(shell()).not.toHaveClass('is-collapsed');
    act(() => setDrawer(false));
    expect(shell()).toHaveClass('is-collapsed');
  });
});

describe('storage unavailable', () => {
  it('starts expanded and still toggles', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    mount();
    expect(shell()).not.toHaveClass('is-collapsed');
    await userEvent.click(toggle());
    expect(shell()).toHaveClass('is-collapsed');
  });
});

describe('rail tooltips', () => {
  const rect = (top) => () => ({ top, height: 40, bottom: top + 40, left: 0, right: 40, width: 40, x: 0, y: top });

  it('places each name level with its control, and again when the rail scrolls', () => {
    window.localStorage.setItem(SIDEBAR_KEY, 'collapsed');
    mount();
    const link = screen.getByTestId('nav-leaderboard');
    link.getBoundingClientRect = rect(100);
    fireEvent.pointerOver(link);
    expect(link.style.getPropertyValue('--tip-y')).toBe('120px');

    link.getBoundingClientRect = rect(40);
    fireEvent.scroll(document.getElementById('sidebar'));
    expect(link.style.getPropertyValue('--tip-y')).toBe('60px');
  });

  it('places the name on keyboard focus too', () => {
    window.localStorage.setItem(SIDEBAR_KEY, 'collapsed');
    mount();
    const button = screen.getByTestId('button-logout');
    button.getBoundingClientRect = rect(300);
    fireEvent.focus(button);
    expect(button.style.getPropertyValue('--tip-y')).toBe('320px');
  });

  it('shows the username beside the avatar in the rail only', async () => {
    mount();
    const profile = () => screen.getByRole('link', { name: /Your profile: ada/ });
    expect(profile().querySelector('.nav-label')).toBeNull();
    await userEvent.click(toggle());
    expect(profile().querySelector('.nav-label')).toHaveTextContent('ada');
  });
});
