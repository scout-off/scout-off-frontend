/**
 * Helpers for the player-profile QR deep links.
 *
 * The QR-code *generation* side (see `components/ui/QRModal.tsx`) encodes the
 * absolute URL of a player profile, e.g.
 *   https://scout-off.example/en/player/GABC...XYZ
 * The *scanning* side must validate scanned content against that same shape
 * before navigating, so an unrelated QR code can never send a scout to an
 * arbitrary (possibly malicious) destination.
 */

/** Locales the app is served under (mirrors `lib/locales.ts`). */
const PROFILE_LOCALES = ['en', 'fr', 'sw'];

/**
 * A Stellar public key: 56 base32 characters starting with `G`.
 * Player ids in profile URLs are wallet addresses.
 */
const PLAYER_ID_PATTERN = /^G[A-Z2-7]{55}$/;

export interface ParsedProfileLink {
  /** Locale segment of the link, e.g. `en`. */
  locale: string;
  /** Player id (wallet address) from the link. */
  playerId: string;
  /** Normalised, same-origin path to navigate to, e.g. `/en/player/G...`. */
  path: string;
}

/**
 * Validate scanned QR content as a ScoutOff player-profile deep link.
 *
 * Returns the parsed link when the content is a valid player-profile URL for
 * the current origin, or `null` when it is not (unrelated QR code, a link to
 * another site, a non-player ScoutOff page, a malformed player id, …).
 *
 * @param raw   Decoded text from the QR code.
 * @param origin Expected origin (`window.location.origin`). Links pointing at
 *               any other origin are rejected.
 */
export function parsePlayerProfileQr(
  raw: string,
  origin: string,
): ParsedProfileLink | null {
  const value = raw.trim();
  if (!value) return null;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;

  // Reject links that point anywhere other than this deployment.
  let expectedOrigin: string;
  try {
    expectedOrigin = new URL(origin).origin;
  } catch {
    return null;
  }
  if (url.origin !== expectedOrigin) return null;

  // Expected shape: /<locale>/player/<playerId>
  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length !== 3) return null;

  const [locale, section, playerId] = segments;
  if (!PROFILE_LOCALES.includes(locale)) return null;
  if (section !== 'player') return null;
  if (!PLAYER_ID_PATTERN.test(playerId)) return null;

  return {
    locale,
    playerId,
    path: `/${locale}/player/${playerId}`,
  };
}

/** True when the current device/browser can scan QR codes from a camera. */
export function isQrScanningSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  const hasCamera =
    typeof navigator.mediaDevices?.getUserMedia === 'function';
  const hasDetector =
    typeof (window as unknown as { BarcodeDetector?: unknown })
      .BarcodeDetector === 'function';
  return hasCamera && hasDetector;
}
