/** @jest-environment node */
/**
 * Unit tests for middleware.ts locale routing
 *
 * Tests the locale configuration used by middleware.ts. Since middleware runs
 * in the Next.js Edge runtime with special APIs not available in Jest, we test
 * the underlying locale configuration rather than the middleware function itself.
 *
 * Full routing behavior is verified by E2E tests.
 *
 * Issue #530
 */

import { NextRequest } from 'next/server';
import {
  locales,
  defaultLocale,
  LOCALE_COOKIE,
  LOCALE_COOKIE_MAX_AGE,
} from '@/lib/locales';
import { middleware } from '@/middleware';

jest.mock('@/lib/rateLimit', () => ({
  checkRateLimit: jest.fn(),
  getClientIp: jest.fn(),
}));

describe('middleware.ts locale configuration', () => {
  describe('locale configuration', () => {
    it('supported locales are defined', () => {
      expect(locales).toBeDefined();
      expect(Array.isArray(locales)).toBe(true);
      expect(locales.length).toBeGreaterThan(0);
    });

    it('default locale is defined', () => {
      expect(defaultLocale).toBeDefined();
      expect(typeof defaultLocale).toBe('string');
      expect(defaultLocale.length).toBeGreaterThan(0);
    });

    it('default locale is in supported locales', () => {
      expect(locales).toContain(defaultLocale);
    });

    it('supported locales include en, fr, sw, ha', () => {
      for (const l of ['en', 'fr', 'sw', 'ha']) expect(locales).toContain(l);
    });

    it('default locale is English', () => {
      expect(defaultLocale).toBe('en');
    });

    it('every configured locale has a messages file and routing entry', () => {
      // Derived from config (issue #1812) instead of hard-coding a count, so
      // adding a locale is a checklist, not a test rewrite.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { routing } = require('@/i18n/routing');
      expect([...routing.locales].sort()).toEqual([...locales].sort());
      expect(new Set(locales).size).toBe(locales.length);
      for (const l of locales) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        expect(() => require(`../messages/${l}.json`)).not.toThrow();
      }
    });
  });

  describe('middleware file structure', () => {
    it('middleware.ts file exists in project', () => {
      // Verify the middleware file exists by checking if the module path resolves
      // We don't import it because it requires Next.js Edge runtime APIs
      const fs = require('fs');
      const path = require('path');
      const middlewarePath = path.join(process.cwd(), 'middleware.ts');

      expect(fs.existsSync(middlewarePath)).toBe(true);
    });
  });

  describe('regression protection', () => {
    it('locale list never becomes empty', () => {
      expect(locales.length).toBeGreaterThan(0);
    });

    it('default locale always exists', () => {
      expect(defaultLocale).toBeTruthy();
      expect(defaultLocale.length).toBeGreaterThanOrEqual(2);
    });

    it('default locale is always a supported locale', () => {
      expect(locales).toContain(defaultLocale);
    });

    it('all locales are valid ISO 639-1 codes', () => {
      // en, fr, sw are all valid 2-letter ISO 639-1 language codes
      locales.forEach((locale) => {
        expect(typeof locale).toBe('string');
        expect(locale.length).toBe(2);
        expect(locale).toMatch(/^[a-z]{2}$/);
      });
    });
  });
});

describe('middleware.ts locale cookie (issue #1367)', () => {
  it('sets the locale cookie with path, one-year max-age and sameSite=lax', async () => {
    const response = await middleware(
      new NextRequest('http://localhost/players'),
    );
    const setCookie = response.headers.get('set-cookie') ?? '';

    expect(setCookie).toContain(`${LOCALE_COOKIE}=${defaultLocale}`);
    expect(setCookie).toMatch(/Path=\//i);
    expect(setCookie).toContain(`Max-Age=${LOCALE_COOKIE_MAX_AGE}`);
    expect(setCookie).toMatch(/SameSite=lax/i);
  });
});

describe('middleware locale redirect', () => {
  async function redirectFor(
    url: string,
    headers: Record<string, string> = {},
  ): Promise<string | null> {
    const res = await middleware(new NextRequest(url, { headers }));
    return res.headers.get('location');
  }

  it('keeps a ?ref= referral code (#1324)', async () => {
    expect(await redirectFor('https://scoutoff.app/scout?ref=TEST')).toBe(
      'https://scoutoff.app/en/scout?ref=TEST',
    );
  });

  it('keeps multiple query params', async () => {
    expect(
      await redirectFor(
        'https://scoutoff.app/compare?ids=1,2&utm_source=x&utm_medium=y',
      ),
    ).toBe('https://scoutoff.app/en/compare?ids=1,2&utm_source=x&utm_medium=y');
  });

  it('keeps encoded values intact', async () => {
    expect(
      await redirectFor('https://scoutoff.app/search?q=caf%C3%A9%20%26%20co'),
    ).toBe('https://scoutoff.app/en/search?q=caf%C3%A9%20%26%20co');
  });

  it('redirects without a query string unchanged', async () => {
    expect(await redirectFor('https://scoutoff.app/scout')).toBe(
      'https://scoutoff.app/en/scout',
    );
  });

  it('negotiates the locale from accept-language q-values (#1325)', async () => {
    expect(
      await redirectFor('https://scoutoff.app/scout', {
        'accept-language': 'de-DE,de;q=0.9,fr;q=0.8,en;q=0.7',
      }),
    ).toBe('https://scoutoff.app/fr/scout');
  });

  it('prefers the NEXT_LOCALE cookie over accept-language', async () => {
    expect(
      await redirectFor('https://scoutoff.app/scout', {
        'accept-language': 'fr',
        cookie: 'NEXT_LOCALE=sw',
      }),
    ).toBe('https://scoutoff.app/sw/scout');
  });
});

describe('middleware unsupported locale prefixes (issue #1687)', () => {
  async function redirectFor(
    url: string,
    headers: Record<string, string> = {},
  ): Promise<{ location: string | null; status: number }> {
    const res = await middleware(new NextRequest(url, { headers }));
    return { location: res.headers.get('location'), status: res.status };
  }

  it('strips an unsupported locale prefix instead of nesting it', async () => {
    expect(await redirectFor('https://scoutoff.app/de/scout')).toEqual({
      location: 'https://scoutoff.app/en/scout',
      status: 307,
    });
  });

  it('strips the removed /pt locale prefix', async () => {
    expect(await redirectFor('https://scoutoff.app/pt/player/123')).toEqual({
      location: 'https://scoutoff.app/en/player/123',
      status: 307,
    });
  });

  it('uses the negotiated locale when stripping an unsupported prefix', async () => {
    expect(
      await redirectFor('https://scoutoff.app/de/scout', {
        'accept-language': 'fr',
      }),
    ).toEqual({ location: 'https://scoutoff.app/fr/scout', status: 307 });
  });

  it('normalises casing to the canonical lowercase locale', async () => {
    expect(await redirectFor('https://scoutoff.app/EN/scout')).toEqual({
      location: 'https://scoutoff.app/en/scout',
      status: 301,
    });
  });

  it('normalises region tags to their base locale', async () => {
    expect(await redirectFor('https://scoutoff.app/fr-FR/scout')).toEqual({
      location: 'https://scoutoff.app/fr/scout',
      status: 301,
    });
  });

  it('preserves the query string when stripping an unsupported prefix', async () => {
    expect(await redirectFor('https://scoutoff.app/de/scout?ref=TEST')).toEqual(
      {
        location: 'https://scoutoff.app/en/scout?ref=TEST',
        status: 307,
      },
    );
  });

  it('preserves the query string when normalising casing', async () => {
    expect(await redirectFor('https://scoutoff.app/EN/scout?ref=TEST')).toEqual(
      {
        location: 'https://scoutoff.app/en/scout?ref=TEST',
        status: 301,
      },
    );
  });
});

describe('admin API pass-through (issue #1836)', () => {
  const { checkRateLimit, getClientIp } = jest.requireMock('@/lib/rateLimit') as {
    checkRateLimit: jest.Mock;
    getClientIp: jest.Mock;
  };

  beforeEach(() => {
    checkRateLimit.mockReset();
    getClientIp.mockReset();
    getClientIp.mockReturnValue('203.0.113.7');
    checkRateLimit.mockResolvedValue({ limited: false });
  });

  it('passes /api/admin/health through without a locale redirect', async () => {
    const res = await middleware(
      new NextRequest('https://x/api/admin/health'),
    );

    expect(res.headers.get('location')).toBeNull();
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('content-security-policy')).toBeNull();
  });

  it('passes the bare /api/admin path through as well', async () => {
    const res = await middleware(new NextRequest('https://x/api/admin'));

    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('returns 429 application/problem+json with Retry-After when limited', async () => {
    checkRateLimit.mockResolvedValue({ limited: true, retryAfterSec: 42 });

    const res = await middleware(
      new NextRequest('https://x/api/admin/health'),
    );

    expect(res.status).toBe(429);
    expect(res.headers.get('content-type')).toContain(
      'application/problem+json',
    );
    expect(res.headers.get('retry-after')).toBe('42');
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('normalises dynamic admin segments to [id] in the rate-limit bucket', async () => {
    await middleware(new NextRequest('https://x/api/admin/academies/42/members'));

    expect(checkRateLimit).toHaveBeenCalledWith(
      'admin-api:/api/admin/academies/[id]/members:203.0.113.7',
      expect.objectContaining({ limit: expect.any(Number) }),
    );
  });
});

describe('top-level route guard (issue #1687)', () => {
  it('has no two-letter top-level route under app/[locale]', () => {
    const fs = require('fs');
    const path = require('path');
    const localeDir = path.join(process.cwd(), 'app', '[locale]');

    if (!fs.existsSync(localeDir)) {
      return;
    }

    const twoLetter = fs
      .readdirSync(localeDir, { withFileTypes: true })
      .filter((entry: { isDirectory: () => boolean }) => entry.isDirectory())
      .map((entry: { name: string }) => entry.name)
      .filter((name: string) => /^[a-z]{2}(-[a-z]{2,4})?$/i.test(name));

    expect(twoLetter).toEqual([]);
  });
});
