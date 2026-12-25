/**
 * Deep-link handling for shared player-profile links opened from outside the
 * browser (issue #631).
 *
 * When ScoutOff is installed as a PWA and a user taps a shared
 * `https://scoutoff.app/<locale>/player/<id>` link in a messaging app, the
 * platform may open a brand-new browser tab instead of the installed app
 * window. The fix is layered, because support differs wildly per platform:
 *
 *  1. `public/manifest.json` declares `id`, `scope: "/"`, `start_url: "/"`,
 *     `launch_handler.client_mode: ["navigate-existing", "auto"]` and
 *     `handle_links: "preferred"`. Together these tell a Chromium-based
 *     browser that in-scope navigations belong to the installed app and
 *     should be routed into the *existing* app window rather than a new tab.
 *  2. `public/.well-known/assetlinks.json` publishes the Android App Links
 *     statement for the web origin, which is what lets Android hand a
 *     `scoutoff.app` URL to the installed WebAPK instead of Chrome.
 *  3. This module covers the platforms that do none of the above (notably
 *     iOS Safari, which has no `handle_links` support): when a link is opened
 *     in a plain browser tab on a device where the app *is* installed, we
 *     detect that and offer to reopen the same path inside the installed app.
 *
 * Everything here is progressive enhancement — if none of it applies, the
 * link simply renders as a normal browser tab, which is the required
 * graceful fallback.
 */

/** Manifest fields that drive in-app deep-link routing. */
export interface DeepLinkManifestFields {
  id?: string;
  start_url?: string;
  scope?: string;
  display?: string;
  launch_handler?: { client_mode?: string | string[] };
  handle_links?: string;
}

/** The subset of the `getInstalledRelatedApps()` result we care about. */
export interface InstalledRelatedApp {
  platform?: string;
  id?: string;
  url?: string;
}

/**
 * True when the current document is running inside an installed app window
 * (standalone display mode) rather than a regular browser tab.
 *
 * `navigator.standalone` is the iOS Safari-only equivalent of the
 * `display-mode: standalone` media query.
 */
export function isStandaloneDisplay(
  win?: { matchMedia?: Window['matchMedia']; navigator?: Navigator },
): boolean {
  const target =
    win ?? (typeof window === 'undefined' ? undefined : window);
  if (!target) return false;

  const nav = target.navigator as
    | (Navigator & { standalone?: boolean })
    | undefined;
  if (nav?.standalone === true) return true;
  if (typeof target.matchMedia !== 'function') return false;

  return (
    target.matchMedia('(display-mode: standalone)').matches ||
    target.matchMedia('(display-mode: minimal-ui)').matches ||
    target.matchMedia('(display-mode: window-controls-overlay)').matches
  );
}

/**
 * True when the current URL is inside the manifest `scope`, i.e. a URL the
 * installed app is allowed to handle. Defaults to the whole origin when the
 * manifest omits `scope` (the spec default is the directory of `start_url`).
 */
export function isInManifestScope(
  href: string,
  scope: string | undefined,
  startUrl: string | undefined,
  origin: string,
): boolean {
  let scopeUrl: URL;
  try {
    scopeUrl = new URL(scope ?? startUrl ?? '/', origin);
  } catch {
    return false;
  }
  try {
    return new URL(href, origin).href.startsWith(scopeUrl.href);
  } catch {
    return false;
  }
}

/**
 * Whether the manifest is configured so that in-scope navigations are routed
 * into the installed app. Used by tests and by the in-app hint below.
 */
export function manifestSupportsDeepLinks(
  manifest: DeepLinkManifestFields,
): boolean {
  const clientMode = manifest.launch_handler?.client_mode;
  const modes = Array.isArray(clientMode)
    ? clientMode
    : clientMode
      ? [clientMode]
      : [];
  return (
    manifest.handle_links === 'preferred' &&
    modes.includes('navigate-existing') &&
    typeof manifest.scope === 'string' &&
    manifest.scope.length > 0
  );
}

/**
 * Asks the browser whether an installed app is registered for this origin.
 *
 * Only Chromium implements `getInstalledRelatedApps()`; everywhere else this
 * resolves to an empty list so callers fall through to the normal browser
 * experience.
 */
export async function getInstalledRelatedApps(
  nav?: Partial<Navigator>,
): Promise<InstalledRelatedApp[]> {
  const target =
    nav ?? (typeof navigator === 'undefined' ? undefined : navigator);
  if (!target) return [];

  const fn = (target as Navigator & {
    getInstalledRelatedApps?: () => Promise<InstalledRelatedApp[]>;
  }).getInstalledRelatedApps;
  if (typeof fn !== 'function') return [];

  try {
    const apps = await fn.call(target);
    return Array.isArray(apps) ? apps : [];
  } catch {
    return [];
  }
}

/**
 * Decides whether to offer the "open in the app" hint for the current page.
 *
 * We only offer it when *all* of these hold:
 *  - we are in a plain browser tab (not already the installed app),
 *  - the page is a shared player-profile link,
 *  - the platform reports an installed app for this origin.
 */
export function shouldOfferOpenInApp(options: {
  pathname: string;
  standalone: boolean;
  installedApps: InstalledRelatedApp[];
}): boolean {
  const { pathname, standalone, installedApps } = options;
  if (standalone) return false;
  if (installedApps.length === 0) return false;
  return isPlayerProfilePath(pathname);
}

/**
 * Matches `/<locale>/player/<id>` (and the un-prefixed `/player/<id>` form
 * used before the middleware locale redirect runs).
 */
export function isPlayerProfilePath(pathname: string): boolean {
  return /^\/(?:[a-z]{2}\/)?player\/[^/]+\/?$/.test(pathname);
}

/**
 * Builds the `intent://` URL that hands a path to the installed Android
 * WebAPK. Returns `null` when the platform cannot handle intents, so callers
 * keep the plain `https://` link as the fallback.
 */
export function buildAndroidIntentUrl(
  href: string,
  packageName: string | undefined,
): string | null {
  if (!packageName) return null;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const path = `${url.pathname}${url.search}`;
  return (
    `intent://${url.host}${path}` +
    `#Intent;scheme=https;package=${packageName};` +
    `S.browser_fallback_url=${encodeURIComponent(url.href)};end`
  );
}
