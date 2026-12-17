import type { ReactNode } from 'react';

/**
 * Lightweight, on-brand SVG illustrations for the shared `EmptyState`
 * component (Issue #644).
 *
 * Design notes:
 * - Every illustration is a small inline SVG (no raster assets, no network
 *   requests) so it adds a few hundred bytes of markup instead of a new
 *   image download.
 * - Colors are driven by `currentColor` plus Tailwind's `text-*` utilities
 *   with `dark:` variants, so the artwork follows the app's theme instead of
 *   hard-coding hex values. The app defaults to dark and switches to light
 *   via the `.light` class on <html> (see app/globals.css), so the `dark:`
 *   variants are the default look and the base classes are the light look.
 * - All illustrations are decorative: they are rendered with
 *   `aria-hidden="true"` and `focusable="false"` so screen readers announce
 *   the EmptyState title/description instead of the artwork.
 */

const ILLUSTRATION_CLASS = 'w-32 h-32 mx-auto';

interface IllustrationProps {
  className?: string;
}

function Svg({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 128 128"
      className={className ?? ILLUSTRATION_CLASS}
      fill="none"
      aria-hidden="true"
      focusable="false"
      data-testid="empty-state-illustration"
    >
      {children}
    </svg>
  );
}

/**
 * Scout dashboard "no players found": a magnifying glass over an empty
 * player card, with a couple of muted placeholder rows.
 */
export function NoPlayersIllustration({ className }: IllustrationProps) {
  return (
    <Svg className={className}>
      <circle
        cx="64"
        cy="64"
        r="52"
        className="text-gray-100 dark:text-gray-800"
        fill="currentColor"
      />
      <rect
        x="30"
        y="34"
        width="52"
        height="60"
        rx="8"
        className="text-gray-300 dark:text-gray-600"
        stroke="currentColor"
        strokeWidth="3"
      />
      <circle
        cx="56"
        cy="56"
        r="9"
        className="text-gray-300 dark:text-gray-600"
        stroke="currentColor"
        strokeWidth="3"
      />
      <path
        d="M42 78c3-6 8-9 14-9s11 3 14 9"
        className="text-gray-300 dark:text-gray-600"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <circle
        cx="82"
        cy="82"
        r="16"
        className="text-brand-green"
        stroke="currentColor"
        strokeWidth="4"
      />
      <path
        d="M94 94l14 14"
        className="text-brand-green"
        stroke="currentColor"
        strokeWidth="4"
        strokeLinecap="round"
      />
    </Svg>
  );
}

/**
 * Wallet search "not found": a wallet outline with a magnifying glass and a
 * small "no match" cross.
 */
export function WalletNotFoundIllustration({ className }: IllustrationProps) {
  return (
    <Svg className={className}>
      <circle
        cx="64"
        cy="64"
        r="52"
        className="text-gray-100 dark:text-gray-800"
        fill="currentColor"
      />
      <rect
        x="26"
        y="42"
        width="60"
        height="44"
        rx="8"
        className="text-gray-300 dark:text-gray-600"
        stroke="currentColor"
        strokeWidth="3"
      />
      <path
        d="M26 54h60"
        className="text-gray-300 dark:text-gray-600"
        stroke="currentColor"
        strokeWidth="3"
      />
      <circle
        cx="72"
        cy="64"
        r="4"
        className="text-gray-300 dark:text-gray-600"
        fill="currentColor"
      />
      <circle
        cx="86"
        cy="86"
        r="15"
        className="text-brand-green"
        stroke="currentColor"
        strokeWidth="4"
      />
      <path
        d="M97 97l13 13"
        className="text-brand-green"
        stroke="currentColor"
        strokeWidth="4"
        strokeLinecap="round"
      />
      <path
        d="M80 80l12 12M92 80l-12 12"
        className="text-brand-green"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </Svg>
  );
}

/**
 * Generic "nothing here yet" illustration: an empty tray with a dashed
 * placeholder card. Used as the default artwork for empty states that do not
 * pass their own illustration.
 */
export function EmptyTrayIllustration({ className }: IllustrationProps) {
  return (
    <Svg className={className}>
      <circle
        cx="64"
        cy="64"
        r="52"
        className="text-gray-100 dark:text-gray-800"
        fill="currentColor"
      />
      <rect
        x="34"
        y="40"
        width="60"
        height="48"
        rx="8"
        className="text-gray-300 dark:text-gray-600"
        stroke="currentColor"
        strokeWidth="3"
        strokeDasharray="7 6"
      />
      <path
        d="M46 62h36M46 74h22"
        className="text-gray-300 dark:text-gray-600"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </Svg>
  );
}
