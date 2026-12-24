/**
 * Supported locales for the application.
 *
 * This is the single source of truth for locale routing and SEO alternates:
 *
 * - `middleware.ts` uses it to detect whether a request path already has a
 *   locale prefix and to pick a locale for unprefixed requests.
 * - `app/[locale]/layout.tsx` uses it for `generateStaticParams`.
 * - `lib/seo.ts` uses it to build `hreflang` alternates for every locale.
 *
 * Deliberately kept in its own dependency-free module (rather than living in
 * `lib/seo.ts`, which imports `next/headers`) so `middleware.ts` — which
 * runs in the Edge runtime — doesn't need to pull in unrelated server APIs
 * just to read this list.
 *
 * Note (issue #1009): a fully-translated Portuguese file previously existed
 * at `messages/pt.json` but was never wired in here or in `i18n/routing.ts`.
 * It was a dead file with no path to ever being used, so it was removed
 * rather than left unreachable and unexplained — shipping `pt` is a
 * deliberate future product decision, not something to silently half-build.
 * If Portuguese support is picked back up, re-add the translations here,
 * `i18n/routing.ts`'s `locales` array, and verify nested key parity against
 * `messages/en.json` before shipping (a stale translation could silently
 * fall back to English on missing nested keys).
 *
 * Note (issue #1668): `ar` (the first right-to-left locale) is NOT enabled
 * yet: `messages/ar.json` was never added, and routing to a locale without a
 * messages file crashes every `/ar` page. Add the translations first, then
 * add `ar` here, in `i18n/routing.ts`, `lib/playerSitemapPaths.js` and
 * `next-sitemap.config.js` (`lib/localeFormat.ts` already maps it). The component
 * tree uses logical Tailwind utilities (`ms-*`/`me-*`, `ps-*`/`pe-*`,
 * `start-*`/`end-*`, `text-start`/`text-end`, `rounded-s-*`/`rounded-e-*`)
 * so `dir="rtl"` renders correctly without per-component overrides.
 */
// `ha` (Hausa) added in issue #1812 — see docs/development/adding-a-locale.md
// for the checklist every new locale goes through.
const SUPPORTED_LOCALES = ['en', 'fr', 'sw', 'ha'] as const;

export type Locale = (typeof SUPPORTED_LOCALES)[number];

/**
 * Exported as `readonly string[]` (rather than the narrower literal tuple)
 * so callers can check arbitrary runtime strings (e.g. a cookie value or an
 * `accept-language` header) against it with `locales.includes(someString)`
 * without a type error.
 */
export const locales: readonly string[] = SUPPORTED_LOCALES;

/**
 * The locale `x-default` (and the bare-domain / unrecognized-locale
 * fallback) should point to.
 */
export const defaultLocale: Locale = 'en';

/** Name of the cookie that remembers the user's chosen/detected locale. */
export const LOCALE_COOKIE = 'NEXT_LOCALE';

/** One year, in seconds. Shared by middleware and the Navbar switcher. */
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/**
 * Matches a locale-like first path segment: a two-letter language code with
 * an optional region/script subtag (e.g. `en`, `EN`, `fr-FR`, `pt-BR`).
 *
 * Used by `middleware.ts` to distinguish an unsupported locale prefix (which
 * should be replaced) from a real route segment (which should be prefixed).
 * Kept dependency-free so it stays Edge-safe.
 */
export const LOCALE_LIKE_SEGMENT = /^[a-z]{2}(-[a-z]{2,4})?$/i;

/**
 * Resolve a locale-like segment to a supported locale, or `null` if it is
 * not supported.
 *
 * Matching is case-insensitive and falls back to the base language for
 * region tags (`fr-FR` → `fr`). Returns the canonical lowercase locale from
 * `locales` so callers can redirect to a normalised path.
 */
export function resolveSupportedLocale(segment: string): Locale | null {
  const lower = segment.toLowerCase();
  const base = lower.split('-')[0];
  const match = locales.find((l) => l === lower || l === base);
  return (match as Locale | undefined) ?? null;
}
