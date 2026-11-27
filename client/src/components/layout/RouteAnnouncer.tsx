import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * After each client-side navigation: move focus to the page <h1> (so keyboard
 * and screen-reader users land on the new content) and announce the title.
 * The initial page load is left alone so the browser's own focus handling applies.
 */
export function RouteAnnouncer() {
  const location = useLocation();
  const [message, setMessage] = useState('');
  const lastPath = useRef<string | null>(null);

  useEffect(() => {
    if (lastPath.current === null) {
      lastPath.current = location.pathname;
      return;
    }
    if (lastPath.current === location.pathname) return;
    lastPath.current = location.pathname;
    const id = window.setTimeout(() => {
      const heading = document.querySelector<HTMLElement>('main h1');
      if (heading) {
        if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
        heading.focus({ preventScroll: false });
      }
      setMessage(`Navigated to ${heading?.textContent?.trim() || document.title}`);
    }, 60);
    return () => window.clearTimeout(id);
  }, [location.pathname]);

  return (
    <div className="visually-hidden" aria-live="polite" aria-atomic="true">
      {message}
    </div>
  );
}
