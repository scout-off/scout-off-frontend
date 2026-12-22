/**
 * Static, bundled copy for the root-level `app/error.tsx`,
 * `app/global-error.tsx` and `app/not-found.tsx` pages (issue #1858).
 *
 * Those pages render outside `app/[locale]`, so the next-intl provider is not
 * available — and `global-error.tsx` replaces the root layout entirely, so it
 * cannot rely on any provider or async data. The dictionary is therefore
 * inlined here (no `messages/*.json` import, which could throw) and the locale
 * is negotiated from the URL prefix, the `NEXT_LOCALE` cookie or
 * `Accept-Language`.
 *
 * Dependency-free and browser-safe so it can be imported from client
 * components without pulling in server-only modules.
 */
import { LOCALE_COOKIE, defaultLocale, locales } from './locales';
import { negotiateLocale } from './negotiateLocale';

export type RootCopyLocale = 'en' | 'fr' | 'sw' | 'ha';

export const ROOT_COPY = {
  en: {
    error: {
      title: 'Something went wrong',
      body: 'An unexpected error occurred. Please try again, or return to the home page if the problem persists.',
      retry: 'Try Again',
      home: 'Go Home',
    },
    globalError: {
      title: 'Something went wrong',
      body: 'ScoutOff hit an unexpected error. Please try again.',
      reference: 'Error reference',
      retry: 'Try again',
      home: 'Go home',
    },
    notFound: {
      title: 'Page Not Found – ScoutOff',
      description:
        'The page you are looking for does not exist or has been moved.',
      heading: 'Page Not Found',
      body: 'The page you are looking for does not exist or has been moved.',
      home: 'Go Home',
    },
  },
  fr: {
    error: {
      title: 'Une erreur est survenue',
      body: "Une erreur inattendue s'est produite. Veuillez réessayer, ou revenir à la page d'accueil si le problème persiste.",
      retry: 'Réessayer',
      home: "Retour à l'accueil",
    },
    globalError: {
      title: 'Une erreur est survenue',
      body: 'ScoutOff a rencontré une erreur inattendue. Veuillez réessayer.',
      reference: "Référence de l'erreur",
      retry: 'Réessayer',
      home: "Retour à l'accueil",
    },
    notFound: {
      title: 'Page introuvable — ScoutOff',
      description:
        "La page que vous recherchez n'existe pas ou a peut-être été déplacée.",
      heading: 'Page introuvable',
      body: "La page que vous recherchez n'existe pas ou a peut-être été déplacée.",
      home: "Retour à l'accueil",
    },
  },
  sw: {
    error: {
      title: 'Hitilafu imetokea',
      body: 'Hitilafu isiyotarajiwa imetokea. Tafadhali jaribu tena, au rudi kwenye ukurasa wa nyumbani ikiwa tatizo linaendelea.',
      retry: 'Jaribu tena',
      home: 'Rudi nyumbani',
    },
    globalError: {
      title: 'Hitilafu imetokea',
      body: 'ScoutOff imekumbana na hitilafu isiyotarajiwa. Tafadhali jaribu tena.',
      reference: 'Kumbukumbu ya hitilafu',
      retry: 'Jaribu tena',
      home: 'Rudi nyumbani',
    },
    notFound: {
      title: 'Ukurasa Haujapatikana — ScoutOff',
      description: 'Ukurasa unaoutafuta haupo au huenda umehamishwa.',
      heading: 'Ukurasa haujapatikana',
      body: 'Ukurasa unaoutafuta haupo au huenda umehamishwa.',
      home: 'Rudi kwenye ukurasa wa nyumbani',
    },
  },
  // Hausa (issue #1812). Pending native-speaker review — tracked in
  // i18n/review-status.json like the rest of messages/ha.json.
  ha: {
    error: {
      title: 'Wani abu ya faru ba daidai ba',
      body: 'Wani kuskure da ba a zata ba ya faru. Da fatan za a sake gwadawa, ko a koma shafin farko idan matsalar ta ci gaba.',
      retry: 'Sake gwadawa',
      home: 'Koma gida',
    },
    globalError: {
      title: 'Wani abu ya faru ba daidai ba',
      body: 'ScoutOff ta fuskanci kuskure da ba a zata ba. Da fatan za a sake gwadawa.',
      reference: 'Lambar kuskure',
      retry: 'Sake gwadawa',
      home: 'Koma gida',
    },
    notFound: {
      title: 'Ba a sami shafin ba — ScoutOff',
      description: 'Shafin da kuke nema ba ya nan ko kuma an ƙaura da shi.',
      heading: 'Ba a sami shafin ba',
      body: 'Shafin da kuke nema ba ya nan ko kuma an ƙaura da shi.',
      home: 'Koma shafin farko',
    },
  },
} as const;

function isRootCopyLocale(value: string | null | undefined): boolean {
  return !!value && (locales as readonly string[]).includes(value);
}

/** Reads the `NEXT_LOCALE` cookie from `document.cookie` (browser only). */
function cookieLocale(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${LOCALE_COOKIE}=`));
  if (!match) return null;
  const value = decodeURIComponent(match.slice(LOCALE_COOKIE.length + 1));
  return isRootCopyLocale(value) ? value : null;
}

/**
 * Negotiates the locale for a root-level page: URL prefix first, then the
 * `NEXT_LOCALE` cookie, then `Accept-Language`, then the default locale.
 *
 * Safe to call during SSR (no `window`/`document` access) and never throws.
 */
export function detectRootLocale(pathname?: string | null): RootCopyLocale {
  try {
    const path =
      pathname ??
      (typeof window !== 'undefined' ? window.location.pathname : null);
    const prefix = path?.split('/').filter(Boolean)[0]?.toLowerCase();
    if (prefix && isRootCopyLocale(prefix)) return prefix as RootCopyLocale;

    const fromCookie = cookieLocale();
    if (fromCookie) return fromCookie as RootCopyLocale;

    const header =
      typeof navigator !== 'undefined'
        ? (navigator.languages?.join(',') ?? navigator.language)
        : null;
    const negotiated = negotiateLocale(header, locales, defaultLocale);
    return (isRootCopyLocale(negotiated)
      ? negotiated
      : defaultLocale) as RootCopyLocale;
  } catch {
    return defaultLocale as RootCopyLocale;
  }
}
