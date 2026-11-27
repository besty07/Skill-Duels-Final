/**
 * Tests for src/components/ui/* — form fields, buttons, alerts, tabs, pagination, progress.
 * Focus: accessibility contract (NFR-07) and visible feedback (NFR-05).
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { Alert } from '@/components/ui/Alert';
import { Button, LinkButton } from '@/components/ui/Button';
import { InputField, SelectField, TextareaField } from '@/components/ui/Field';
import { Avatar, EmptyState, Loading, Pagination, Progress, Skeleton, Stat, Tabs, Tag } from '@/components/ui/Primitives';
import { Logo } from '@/components/Logo';

describe('InputField', () => {
  it('associates label and input and has no error state by default', () => {
    render(<InputField label="Email" name="email" />);
    const input = screen.getByLabelText('Email');
    expect(input).toBeInTheDocument();
    expect(input).not.toHaveAttribute('aria-invalid');
    expect(input).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('exposes validation errors via role=alert, aria-invalid and aria-describedby', () => {
    render(<InputField id="email" label="Email" error="Enter your email." />);
    const input = screen.getByLabelText('Email');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Enter your email.');
    expect(alert).toHaveAttribute('id', 'email-error');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-describedby', 'email-error');
  });

  it('shows the hint when there is no error and hides it when an error appears', () => {
    const { rerender } = render(<InputField id="pw" label="Password" hint="At least 8 characters" />);
    expect(screen.getByText('At least 8 characters')).toHaveAttribute('id', 'pw-hint');
    expect(screen.getByLabelText('Password')).toHaveAttribute('aria-describedby', 'pw-hint');

    rerender(<InputField id="pw" label="Password" hint="At least 8 characters" error="Use at least 8 characters." />);
    expect(screen.queryByText('At least 8 characters')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Password').getAttribute('aria-describedby')).toContain('pw-error');
  });

  /**
   * Regression guard (formerly F1 in coordination/frontend-tests.md, fixed):
   * with hint + error set, the hint element is not rendered, so aria-describedby
   * must reference only ids that exist in the DOM (i.e. just the error).
   */
  it('every id in aria-describedby resolves to a rendered element when hint and error coexist', () => {
    render(<InputField id="pw" label="Password" hint="At least 8 characters" error="Use at least 8 characters." />);
    const input = screen.getByLabelText('Password');
    const ids = (input.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      expect(document.getElementById(id)).not.toBeNull();
    }
    expect(input).toHaveAccessibleDescription('Use at least 8 characters.');
  });

  it('marks optional fields in the label', () => {
    render(<InputField label="Nickname" optional />);
    expect(screen.getByText('(optional)')).toBeInTheDocument();
  });

  it('renders a trailing action next to the input', () => {
    render(<InputField label="Password" type="password" trailing={<button type="button">Show</button>} />);
    expect(screen.getByRole('button', { name: 'Show' })).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
  });

  it('generates unique ids when none is supplied', () => {
    render(
      <>
        <InputField label="A" />
        <InputField label="B" />
      </>,
    );
    const a = screen.getByLabelText('A');
    const b = screen.getByLabelText('B');
    expect(a.id).toBeTruthy();
    expect(a.id).not.toBe(b.id);
  });

  it('forwards native props and refs', async () => {
    const onChange = vi.fn();
    const ref = { current: null as HTMLInputElement | null };
    render(<InputField ref={ref} label="Search" placeholder="Find…" onChange={onChange} />);
    const input = screen.getByPlaceholderText('Find…');
    expect(ref.current).toBe(input);
    await userEvent.type(input, 'ab');
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});

describe('TextareaField / SelectField', () => {
  it('textarea exposes errors the same way', () => {
    render(<TextareaField id="desc" label="Description" error="Too long" />);
    expect(screen.getByLabelText('Description')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Too long');
  });

  it('select renders options and errors', () => {
    render(
      <SelectField id="cat" label="Category" error="Pick a category.">
        <option value="">Choose</option>
        <option value="a">Logic</option>
      </SelectField>,
    );
    const select = screen.getByLabelText('Category');
    expect(select.tagName).toBe('SELECT');
    expect(screen.getAllByRole('option')).toHaveLength(2);
    expect(select).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('Button', () => {
  it('defaults to type=button (never submits a form accidentally)', () => {
    render(<Button>Go</Button>);
    expect(screen.getByRole('button', { name: 'Go' })).toHaveAttribute('type', 'button');
  });

  it('respects type=submit when requested', () => {
    render(<Button type="submit">Save</Button>);
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('type', 'submit');
  });

  it('is aria-disabled and aria-busy while loading, and stops firing onClick', async () => {
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick}>
        Saving
      </Button>,
    );
    const btn = screen.getByRole('button', { name: 'Saving' });
    // Stays focusable (not natively disabled) so focus does not drop to <body>.
    expect(btn).not.toBeDisabled();
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    expect(btn).toHaveAttribute('aria-busy', 'true');
    await userEvent.click(btn);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('fires onClick when enabled', async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Tap</Button>);
    await userEvent.click(screen.getByRole('button', { name: 'Tap' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('applies variant/size/block classes', () => {
    render(
      <Button variant="primary" size="lg" block className="extra">
        X
      </Button>,
    );
    const btn = screen.getByRole('button', { name: 'X' });
    expect(btn).toHaveClass('btn', 'btn-primary', 'btn-lg', 'btn-block', 'extra');
  });

  it('renders an icon slot that is replaced by a spinner while loading', () => {
    const { rerender } = render(
      <Button icon={<span data-testid="icon" />}>Go</Button>,
    );
    expect(screen.getByTestId('icon')).toBeInTheDocument();
    rerender(
      <Button icon={<span data-testid="icon" />} loading>
        Go
      </Button>,
    );
    expect(screen.queryByTestId('icon')).not.toBeInTheDocument();
    expect(document.querySelector('.spinner')).toBeInTheDocument();
  });

  it('is keyboard reachable (NFR-07)', async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Key</Button>);
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Key' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe('LinkButton', () => {
  it('renders a router link styled as a button with aria-label support', () => {
    render(
      <MemoryRouter>
        <LinkButton to="/play" variant="primary" aria-label="Start a duel">
          Play
        </LinkButton>
      </MemoryRouter>,
    );
    const link = screen.getByRole('link', { name: 'Start a duel' });
    expect(link).toHaveAttribute('href', '/play');
    expect(link).toHaveClass('btn', 'btn-primary');
  });
});

describe('Alert', () => {
  it('uses role=alert for errors and role=status otherwise', () => {
    const { rerender } = render(<Alert kind="error">Bad</Alert>);
    expect(screen.getByRole('alert')).toHaveTextContent('Bad');
    rerender(<Alert kind="success">Good</Alert>);
    expect(screen.getByRole('status')).toHaveTextContent('Good');
    rerender(<Alert>Neutral</Alert>);
    expect(screen.getByRole('status')).toHaveClass('alert-info');
  });

  it('allows the role to be overridden', () => {
    render(
      <Alert kind="error" role="status">
        Soft
      </Alert>,
    );
    expect(screen.getByRole('status')).toBeInTheDocument();
  });
});

describe('Progress', () => {
  it('exposes a labelled progressbar with a 0–100 value', () => {
    render(<Progress value={0.25} label="XP to next tier" />);
    const bar = screen.getByRole('progressbar', { name: 'XP to next tier' });
    expect(bar).toHaveAttribute('aria-valuemin', '0');
    expect(bar).toHaveAttribute('aria-valuemax', '100');
    expect(bar).toHaveAttribute('aria-valuenow', '25');
  });

  it('clamps out-of-range values and supports a custom max', () => {
    const { rerender } = render(<Progress value={5} max={4} label="p" />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
    rerender(<Progress value={-1} label="p" />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
    rerender(<Progress value={1} max={0} label="p" />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
  });
});

describe('Tabs', () => {
  const options = [
    { value: 'global', label: 'Global' },
    { value: 'weekly', label: 'Weekly' },
  ] as const;

  it('renders a labelled tablist with the selected tab focusable', () => {
    render(<Tabs value="global" onChange={() => {}} options={[...options]} label="Leaderboard period" />);
    expect(screen.getByRole('tablist', { name: 'Leaderboard period' })).toBeInTheDocument();
    const global = screen.getByRole('tab', { name: 'Global' });
    const weekly = screen.getByRole('tab', { name: 'Weekly' });
    expect(global).toHaveAttribute('aria-selected', 'true');
    expect(global).toHaveAttribute('tabindex', '0');
    expect(weekly).toHaveAttribute('aria-selected', 'false');
    expect(weekly).toHaveAttribute('tabindex', '-1');
  });

  it('calls onChange on click', async () => {
    const onChange = vi.fn();
    render(<Tabs value="global" onChange={onChange} options={[...options]} label="L" />);
    await userEvent.click(screen.getByRole('tab', { name: 'Weekly' }));
    expect(onChange).toHaveBeenCalledWith('weekly');
  });

  it('supports ArrowRight / ArrowLeft with wrap-around (NFR-07)', async () => {
    const onChange = vi.fn();
    function Harness() {
      const [value, setValue] = useState<'global' | 'weekly'>('global');
      return (
        <Tabs
          value={value}
          onChange={(v) => {
            onChange(v);
            setValue(v);
          }}
          options={[...options]}
          label="L"
        />
      );
    }
    render(<Harness />);
    const global = screen.getByRole('tab', { name: 'Global' });
    const weekly = screen.getByRole('tab', { name: 'Weekly' });
    global.focus();

    await userEvent.keyboard('{ArrowRight}');
    expect(onChange).toHaveBeenLastCalledWith('weekly');
    expect(weekly).toHaveFocus();
    expect(weekly).toHaveAttribute('aria-selected', 'true');

    await userEvent.keyboard('{ArrowLeft}');
    expect(onChange).toHaveBeenLastCalledWith('global');
    expect(global).toHaveFocus();

    // Wrap from first to last.
    await userEvent.keyboard('{ArrowLeft}');
    expect(onChange).toHaveBeenLastCalledWith('weekly');
    expect(weekly).toHaveFocus();

    // And from last back to first.
    await userEvent.keyboard('{ArrowRight}');
    expect(onChange).toHaveBeenLastCalledWith('global');
  });

  it('ignores unrelated keys', async () => {
    const onChange = vi.fn();
    render(<Tabs value="global" onChange={onChange} options={[...options]} label="L" />);
    screen.getByRole('tab', { name: 'Global' }).focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('Pagination', () => {
  it('renders nothing when everything fits on one page', () => {
    const { container } = render(<Pagination page={1} limit={25} total={25} onChange={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows page X of Y and disables the edge buttons', () => {
    const { rerender } = render(<Pagination page={1} limit={10} total={35} onChange={() => {}} />);
    expect(screen.getByRole('navigation', { name: 'Pagination' })).toHaveTextContent('Page 1 of 4');
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();

    rerender(<Pagination page={4} limit={10} total={35} onChange={() => {}} />);
    expect(screen.getByRole('button', { name: 'Previous' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
  });

  it('calls onChange with the adjacent page', async () => {
    const onChange = vi.fn();
    render(<Pagination page={2} limit={10} total={35} onChange={onChange} />);
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(onChange).toHaveBeenCalledWith(3);
    await userEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(onChange).toHaveBeenCalledWith(1);
  });
});

describe('small primitives', () => {
  it('Avatar is decorative and shows initials', () => {
    render(<Avatar name="Ada Lovelace" />);
    const el = screen.getByText('AL');
    expect(el).toHaveAttribute('aria-hidden', 'true');
  });

  it('Tag applies tone classes', () => {
    render(<Tag tone="gold">Master</Tag>);
    expect(screen.getByText('Master')).toHaveClass('tag', 'tag-gold');
  });

  it('Stat renders label, value, meta and test id', () => {
    render(<Stat label="XP" value="1,200" meta="Silver" testId="xp-stat" />);
    expect(screen.getByText('XP')).toBeInTheDocument();
    expect(screen.getByTestId('xp-stat')).toHaveTextContent('1,200');
    expect(screen.getByText('Silver')).toBeInTheDocument();
  });

  it('Skeleton is hidden from assistive tech', () => {
    const { container } = render(<Skeleton lines={2} />);
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true');
    expect(container.querySelectorAll('.skeleton-text')).toHaveLength(2);
  });

  it('EmptyState renders title, description and action', () => {
    render(<EmptyState title="No duels yet" description="Play to appear here" action={<button type="button">Find a match</button>} />);
    expect(screen.getByRole('heading', { name: 'No duels yet' })).toBeInTheDocument();
    expect(screen.getByText('Play to appear here')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Find a match' })).toBeInTheDocument();
  });

  it('Loading is a status region with a label', () => {
    render(<Loading label="Fetching leaderboard…" />);
    expect(screen.getByRole('status')).toHaveTextContent('Fetching leaderboard…');
  });

  it('Logo is an img with an accessible name unless decorative', () => {
    const { rerender } = render(<Logo />);
    expect(screen.getByRole('img', { name: 'SkillDuels' })).toBeInTheDocument();
    rerender(<Logo decorative />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});
