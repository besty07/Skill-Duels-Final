# Collapsible sidebar and motion: design

Date: 2026-12-01 · Status: approved in conversation

## Intent

Let signed-in users collapse the left sidebar, and add restrained motion across the site to improve the experience. "Don't overdo it."

## Goals

1. On desktop, a button collapses the sidebar to an icon rail and expands it again. The choice is remembered in that browser.
2. Navigation, lists, controls, progress bars and the welcome steps move smoothly.

## Non-goals and anti-goals

- No new animation on the live duel screen; nothing may distract from or delay answering.
- The tablet and phone drawer (below 1024 px) keeps working as it does today.
- No animation library or other new dependency.
- Motion must never hide content, block a click, or ignore the reduced-motion setting.

## Approaches

| Decision | Options | Choice |
|---|---|---|
| Collapsed look | A) icon rail; B) fully hidden | **A**, chosen by the owner: pages stay one click away. |
| Animation | Plain CSS with the existing timing tokens; an animation library | **CSS**, chosen by the owner, "as long it looks good". A library adds download size for effects not needed here. |

## Design

### Sidebar

- Desktop only (1024 px and wider). A button in the sidebar header toggles between full width and a narrow rail.
- Rail: logo, icons, avatar, theme and sign-out icons. Each name appears beside its icon on hover or keyboard focus, and stays available to screen readers.
- The "Admin" heading becomes a divider; a running duel shows as a dot on the Duel icon.
- The width glides and labels fade. Nothing animates on first load.

### Motion

- Page content eases upward on navigation.
- Cards and list rows appear in a short sequence, finished within about half a second.
- Buttons respond to press; cards and rows respond to hover.
- Progress bars fill from empty.
- Welcome steps slide forward or back.
- Durations and easing come from the existing tokens.

## Testing

Component tests for the toggle, persistence and drawer behaviour; all existing tests, lint and build; a browser check of the rail, tooltips, reduced motion and screenshots.

## Left to the builder

Exact distances, delays and rail width.
