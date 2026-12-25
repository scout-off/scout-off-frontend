/**
 * @jest-environment node
 */

import fs from 'fs';
import path from 'path';
import {
  buildAndroidIntentUrl,
  getInstalledRelatedApps,
  isInManifestScope,
  isPlayerProfilePath,
  manifestSupportsDeepLinks,
  shouldOfferOpenInApp,
  type DeepLinkManifestFields,
} from '@/lib/pwaDeepLink';

const manifestPath = path.join(process.cwd(), 'public', 'manifest.json');
const assetLinksPath = path.join(
  process.cwd(),
  'public',
  '.well-known',
  'assetlinks.json',
);

function readManifest(): DeepLinkManifestFields & {
  icons?: { src: string; sizes: string; purpose?: string }[];
  shortcuts?: { url: string }[];
} {
  return JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
}

describe('manifest.json deep-link configuration (issue #631)', () => {
  it('declares an explicit id, scope and start_url rooted at the origin', () => {
    const manifest = readManifest();
    expect(manifest.id).toBe('/');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
  });

  it('keeps standalone display with a browser fallback', () => {
    const manifest = readManifest();
    expect(manifest.display).toBe('standalone');
    expect(manifest.display_override).toEqual([
      'standalone',
      'minimal-ui',
      'browser',
    ]);
  });

  it('routes in-scope navigations into the existing app window', () => {
    const manifest = readManifest();
    expect(manifest.handle_links).toBe('preferred');
    expect(manifest.launch_handler?.client_mode).toEqual([
      'navigate-existing',
      'auto',
    ]);
    expect(manifestSupportsDeepLinks(manifest)).toBe(true);
  });

  it('does not prefer a native related application over the PWA', () => {
    expect(readManifest().prefer_related_applications).toBe(false);
  });

  it('keeps every icon and shortcut URL resolvable', () => {
    const manifest = readManifest();
    for (const icon of manifest.icons ?? []) {
      expect(fs.existsSync(path.join(process.cwd(), 'public', icon.src))).toBe(
        true,
      );
    }
    for (const shortcut of manifest.shortcuts ?? []) {
      expect(shortcut.url.startsWith('/')).toBe(true);
    }
  });

  it('treats a shared player-profile link as in scope', () => {
    const manifest = readManifest();
    expect(
      isInManifestScope(
        'https://scoutoff.app/en/player/42',
        manifest.scope,
        manifest.start_url,
        'https://scoutoff.app',
      ),
    ).toBe(true);
  });
});

describe('assetlinks.json (Android App Links)', () => {
  it('exists under public/.well-known/', () => {
    expect(fs.existsSync(assetLinksPath)).toBe(true);
  });

  it('is a valid statement list delegating URL handling to the web origin', () => {
    const statements = JSON.parse(fs.readFileSync(assetLinksPath, 'utf-8'));
    expect(Array.isArray(statements)).toBe(true);
    expect(statements.length).toBeGreaterThan(0);

    const webStatement = statements.find(
      (s: { target?: { namespace?: string } }) =>
        s.target?.namespace === 'web',
    );
    expect(webStatement).toBeDefined();
    expect(webStatement.relation).toContain(
      'delegate_permission/common.handle_all_urls',
    );
    expect(webStatement.target.site).toMatch(/^https:\/\//);
  });
});

describe('isPlayerProfilePath', () => {
  it.each([
    '/en/player/42',
    '/fr/player/GABC123',
    '/player/42',
    '/en/player/42/',
  ])('matches %s', (pathname) => {
    expect(isPlayerProfilePath(pathname)).toBe(true);
  });

  it.each(['/en/player', '/en/scout/42', '/en/player/42/milestones', '/'])(
    'does not match %s',
    (pathname) => {
      expect(isPlayerProfilePath(pathname)).toBe(false);
    },
  );
});

describe('shouldOfferOpenInApp', () => {
  const installed = [{ platform: 'webapp', url: 'https://scoutoff.app/' }];

  it('offers the hint for a player link in a browser tab when the app is installed', () => {
    expect(
      shouldOfferOpenInApp({
        pathname: '/en/player/42',
        standalone: false,
        installedApps: installed,
      }),
    ).toBe(true);
  });

  it('stays silent when already running inside the installed app', () => {
    expect(
      shouldOfferOpenInApp({
        pathname: '/en/player/42',
        standalone: true,
        installedApps: installed,
      }),
    ).toBe(false);
  });

  it('stays silent on platforms that report no installed app', () => {
    expect(
      shouldOfferOpenInApp({
        pathname: '/en/player/42',
        standalone: false,
        installedApps: [],
      }),
    ).toBe(false);
  });

  it('stays silent for non-player routes', () => {
    expect(
      shouldOfferOpenInApp({
        pathname: '/en/scout',
        standalone: false,
        installedApps: installed,
      }),
    ).toBe(false);
  });
});

describe('getInstalledRelatedApps', () => {
  it('resolves to an empty list when the API is unavailable', async () => {
    await expect(
      getInstalledRelatedApps({} as Partial<Navigator>),
    ).resolves.toEqual([]);
  });

  it('returns the reported apps when the API is available', async () => {
    const apps = [{ platform: 'webapp', url: 'https://scoutoff.app/' }];
    const nav = {
      getInstalledRelatedApps: () => Promise.resolve(apps),
    } as unknown as Partial<Navigator>;
    await expect(getInstalledRelatedApps(nav)).resolves.toEqual(apps);
  });

  it('swallows rejections so the browser fallback still works', async () => {
    const nav = {
      getInstalledRelatedApps: () => Promise.reject(new Error('nope')),
    } as unknown as Partial<Navigator>;
    await expect(getInstalledRelatedApps(nav)).resolves.toEqual([]);
  });
});

describe('isStandaloneDisplay', () => {
  const media = (matches: string[]) =>
    ((query: string) => ({
      matches: matches.includes(query),
    })) as unknown as Window['matchMedia'];

  it('is false in a plain browser tab', () => {
    expect(
      isStandaloneDisplay({
        matchMedia: media([]),
        navigator: {} as Navigator,
      }),
    ).toBe(false);
  });

  it('is true when the display-mode media query matches', () => {
    expect(
      isStandaloneDisplay({
        matchMedia: media(['(display-mode: standalone)']),
        navigator: {} as Navigator,
      }),
    ).toBe(true);
  });

  it('is true for iOS standalone navigator flag', () => {
    expect(
      isStandaloneDisplay({
        matchMedia: media([]),
        navigator: { standalone: true } as unknown as Navigator,
      }),
    ).toBe(true);
  });

  it('is false when there is no window at all', () => {
    expect(isStandaloneDisplay(undefined)).toBe(false);
  });
});

describe('buildAndroidIntentUrl', () => {
  it('builds an intent URL with a browser fallback', () => {
    const intent = buildAndroidIntentUrl(
      'https://scoutoff.app/en/player/42?ref=abc',
      'app.scoutoff.twa',
    );
    expect(intent).toBe(
      'intent://scoutoff.app/en/player/42?ref=abc#Intent;scheme=https;' +
        'package=app.scoutoff.twa;' +
        'S.browser_fallback_url=https%3A%2F%2Fscoutoff.app%2Fen%2Fplayer%2F42%3Fref%3Dabc;end',
    );
  });

  it('returns null without a package name so the https link is used', () => {
    expect(
      buildAndroidIntentUrl('https://scoutoff.app/en/player/42', undefined),
    ).toBeNull();
  });

  it('returns null for non-https URLs', () => {
    expect(
      buildAndroidIntentUrl('http://scoutoff.app/en/player/42', 'app.scoutoff'),
    ).toBeNull();
  });
});
