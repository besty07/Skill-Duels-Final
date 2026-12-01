/**
 * Tests for src/components/layout/ErrorBoundary.jsx — a crashed page shows a way out, not a blank screen.
 */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '@/components/layout/ErrorBoundary';

function Broken() {
  throw new Error('kaboom');
}

describe('ErrorBoundary', () => {
  beforeEach(() => {
    // React logs caught render errors; the crash here is deliberate.
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('renders its children when nothing goes wrong', () => {
    render(
      <ErrorBoundary resetKey="/a">
        <p>healthy page</p>
      </ErrorBoundary>,
    );
    expect(screen.getByText('healthy page')).toBeInTheDocument();
  });

  it('shows a fallback with Reload and a dashboard link when a child throws', () => {
    render(
      <ErrorBoundary resetKey="/a">
        <Broken />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to dashboard' })).toHaveAttribute('href', '/dashboard');
    expect(screen.queryByText('kaboom')).not.toBeInTheDocument();
  });

  it('recovers when the reset key changes', () => {
    const { rerender } = render(
      <ErrorBoundary resetKey="/a">
        <Broken />
      </ErrorBoundary>,
    );
    rerender(
      <ErrorBoundary resetKey="/b">
        <p>next page</p>
      </ErrorBoundary>,
    );
    expect(screen.getByText('next page')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Something went wrong' })).not.toBeInTheDocument();
  });
});
