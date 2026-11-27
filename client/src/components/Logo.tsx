interface LogoProps {
  size?: number;
  className?: string;
  /** Decorative when a text label sits next to it; otherwise labelled. */
  decorative?: boolean;
}

/**
 * SkillDuels mark: two opposing chevrons meeting at a single scoring point.
 * Works at 20px (sidebar) and 160px (auth aside). Inherits currentColor; the
 * centre point picks up the ember accent.
 */
export function Logo({ size = 28, className, decorative = false }: LogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      className={className}
      role={decorative ? undefined : 'img'}
      aria-hidden={decorative ? 'true' : undefined}
      aria-label={decorative ? undefined : 'SkillDuels'}
    >
      <path d="M4 7 L13 16 L4 25" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M28 7 L19 16 L28 25" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="16" cy="16" r="3.2" fill="var(--color-primary)" />
    </svg>
  );
}
