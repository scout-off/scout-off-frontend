import type { Player, Milestone } from '@/types';
import type { PDFFont } from 'pdf-lib';
import QRCode from 'qrcode';
import { getProgressLabel } from '@/lib/progress';
import { fetchAcademyForWallet } from '@/lib/api';
import { buildCvContent, hashCvContent } from '@/lib/cvVerification';
import { fetchWithTimeout } from '@/lib/fetchWithRetry';
import { downloadBlob } from './download';

const PAGE_WIDTH = 595.28; // A4, points
const PAGE_HEIGHT = 841.89;
const MARGIN = 50;

/**
 * Unicode replacement character (U+FFFD). Substituted for any codepoint that
 * the embedded font cannot encode, so drawText never throws on exotic glyphs.
 * pdf-lib's standard (WinAnsi) fonts throw on non-Latin-1 input; the embedded
 * Noto Sans covers the full Latin, Latin-Extended, and IPA ranges but a
 * replacement glyph is still the safest fallback for truly unsupported input.
 */
const REPLACEMENT_CHAR = '\uFFFD';

/**
 * Above this milestone count, `generatePlayerCvPdf` is a large enough job
 * that a caller should warn the user before starting rather than let the
 * "Generating…" state run silently (issue #1011) — pagination itself
 * (`ensureSpace`) already handles any length correctly, so this is purely
 * about setting user expectations for how long the wait will be, not a
 * hard cap: nothing is dropped or truncated at this threshold.
 */
export const CV_EXPORT_LARGE_MILESTONE_WARNING_THRESHOLD = 150;

/**
 * How many milestones `generatePlayerCvPdf` draws before yielding a
 * macrotask back to the event loop. The synchronous `drawText` loop over a
 * long milestone list can otherwise block the main thread for one
 * unbroken stretch; yielding periodically lets the browser process input,
 * paint the "Generating…" state, etc. in between chunks instead of only
 * after the whole PDF is built.
 */
const PDF_GENERATION_YIELD_INTERVAL = 40;

export interface CvVerification {
  token: string;
  url: string;
  contentHash: string;
}

/**
 * Translator shape accepted by the CV builder. Matches next-intl's
 * `useTranslations('cv')` return value closely enough to be passed directly,
 * while keeping this module free of a next-intl runtime dependency.
 */
export type CvTranslator = (
  key: string,
  values?: Record<string, string | number>,
) => string;

export interface CvExportOptions {
  /** Active app locale (from `useLocale()`), used for date formatting. */
  locale?: string;
  /** Translator scoped to the `cv` namespace (from `useTranslations('cv')`). */
  t?: CvTranslator;
}

const DEFAULT_LOCALE = 'en';

/** English fallbacks used when no translator is supplied (e.g. unit tests). */
const CV_FALLBACK_STRINGS: Record<string, string> = {
  title: 'ScoutOff — Player CV',
  meta: '{position} · {region} · Age {age} · {nationality}',
  progress_level: 'Progress Level',
  progress_value: '{label} (Level {level} of 3)',
  stats: 'Stats',
  goals: 'Goals: {count}',
  assists: 'Assists: {count}',
  appearances: 'Appearances: {count}',
  clean_sheets: 'Clean Sheets: {count}',
  milestone_history: 'Milestone History',
  no_milestones: 'No milestones recorded yet.',
  validated_by: 'Validated by {validator} · {date}',
  verify_this_cv: 'Verify this CV',
  token: 'Token: {token}…',
  generated: 'Generated {date} · scoutoff.app',
};

function interpolate(
  template: string,
  values?: Record<string, string | number>,
): string {
  if (!values) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

function makeTranslator(t?: CvTranslator): CvTranslator {
  return (key, values) => {
    if (t) {
      try {
        const translated = t(key, values);
        if (translated && translated !== key) return translated;
      } catch {
        // fall through to the English fallback
      }
    }
    return interpolate(CV_FALLBACK_STRINGS[key] ?? key, values);
  };
}

function formatCvDate(timestampSeconds: number, locale: string): string {
  try {
    return new Date(timestampSeconds * 1000).toLocaleDateString(locale);
  } catch {
    return new Date(timestampSeconds * 1000).toLocaleDateString(DEFAULT_LOCALE);
  }
}

/** Requests a server signature bound to the currently displayed chain data. */
export async function requestCvVerification(
  player: Player,
  milestones: Milestone[],
  locale: string = DEFAULT_LOCALE,
): Promise<CvVerification> {
  const contentHash = await hashCvContent(buildCvContent(player, milestones));
  const response = await fetchWithTimeout('/api/cv/sign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ playerId: player.id, contentHash }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(body?.error ?? 'Unable to sign CV data');
  }

  const result = (await response.json()) as {
    token: string;
    contentHash: string;
  };
  if (result.contentHash !== contentHash) {
    throw new Error(
      'The signed CV content does not match the exported content',
    );
  }

  return {
    ...result,
    url: `${window.location.origin}/${locale}/verify/${result.token}`,
  };
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function truncateAddress(address: string): string {
  if (address.length <= 12) return address;
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

/** Builds a `playername-scoutoff-cv.pdf`-style filename, safe for all filesystems. */
export function buildCvFilename(playerName: string): string {
  const slug = playerName
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || 'player'}-scoutoff-cv.pdf`;
}

/**
 * Caps how many `fetchAcademyForWallet` lookups run concurrently in
 * `resolveValidatorNames` (issue #1011). A handful — the common case of a
 * few distinct validators per player — completes in one batch either way;
 * this only bounds the fan-out for a player with an unusually long,
 * many-validator milestone history. No existing concurrency-limit
 * convention exists elsewhere in this codebase to mirror, so 5 is picked
 * directly: high enough that the common case (a handful of validators)
 * never waits on an extra batch round trip, low enough to not fire
 * hundreds of simultaneous requests at the backend for an outlier player.
 */
const VALIDATOR_LOOKUP_CONCURRENCY = 5;

/**
 * Resolves each unique validator wallet on the milestone list to a
 * human-readable name via the academy lookup (same source ValidatorChip
 * uses), falling back to a truncated address when a validator isn't
 * registered under an academy. Runs in bounded-concurrency batches rather
 * than firing every lookup at once — see `VALIDATOR_LOOKUP_CONCURRENCY`.
 */
async function resolveValidatorNames(
  milestones: Milestone[],
): Promise<Record<string, string>> {
  const uniqueAddresses = Array.from(
    new Set(milestones.map((m) => m.validator)),
  );
  const entries: (readonly [string, string])[] = [];
  for (
    let i = 0;
    i < uniqueAddresses.length;
    i += VALIDATOR_LOOKUP_CONCURRENCY
  ) {
    const batch = uniqueAddresses.slice(i, i + VALIDATOR_LOOKUP_CONCURRENCY);
    const batchEntries = await Promise.all(
      batch.map(async (address) => {
        const academy = await fetchAcademyForWallet(address);
        return [address, academy?.name ?? truncateAddress(address)] as const;
      }),
    );
    entries.push(...batchEntries);
  }
  return Object.fromEntries(entries);
}

/**
 * Fetches one of the Noto Sans TTF files from public/fonts/ lazily (only
 * during CV export, never in a route's initial JS). Falls back to a
 * relative path when window.location is not available (e.g. unit tests that
 * mock fetch).
 */
async function fetchFontBytes(filename: string): Promise<Uint8Array> {
  const base =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
  const response = await fetch(`${base}/fonts/${filename}`);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch font ${filename}: ${response.status} ${response.statusText}`,
    );
  }
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Sanitises a string so that every codepoint is representable by the given
 * embedded font. Any glyph the font cannot encode is replaced with
 * REPLACEMENT_CHAR (U+FFFD) rather than letting pdf-lib throw. This matters
 * for the small number of glyphs outside Noto Sans's Latin + Latin-Extended
 * coverage (e.g. emoji, CJK).
 *
 * pdf-lib's `PDFFont.encodeText` will throw on an unsupported codepoint, so
 * we test each character individually and substitute.
 */
function safeText(text: string, font: PDFFont): string {
  return Array.from(text)
    .map((ch) => {
      try {
        font.encodeText(ch);
        return ch;
      } catch {
        return REPLACEMENT_CHAR;
      }
    })
    .join('');
}

/**
 * Generates a one-or-more-page CV PDF for a player: vitals, progress level,
 * stats, and a chronological milestone list with resolved validator names.
 * Runs entirely client-side via a dynamically-imported pdf-lib so the
 * library stays out of the main bundle.
 *
 * Uses embedded Noto Sans (OFL-licensed, subsetted) instead of pdf-lib's
 * built-in Helvetica so that player names and places containing Yoruba,
 * Hausa, Akan, Ewe, and other Latin-Extended glyphs render correctly
 * instead of throwing a WinAnsi encoding error.
 */
export async function generatePlayerCvPdf(
  player: Player,
  milestones: Milestone[],
  verification?: CvVerification,
  options: CvExportOptions = {},
): Promise<Uint8Array> {
  const locale = options.locale || DEFAULT_LOCALE;
  const t = makeTranslator(options.t);
  // Dynamic imports keep pdf-lib and fontkit out of every route's initial JS.
  const [{ PDFDocument, rgb }, fontkit] = await Promise.all([
    import('pdf-lib'),
    import('@pdf-lib/fontkit'),
  ]);

  const validatorNames = await resolveValidatorNames(milestones);

  const doc = await PDFDocument.create();
  // Register fontkit so embedFont(..., { subset: true }) is available.
  doc.registerFontkit(fontkit.default ?? fontkit);

  if (verification) {
    doc.setSubject(`ScoutOff verification token: ${verification.token}`);
    doc.setKeywords([verification.token, verification.contentHash]);
  }

  // Fetch both font weights in parallel — lazy, same-origin, cached by the
  // browser after the first export. subset:true instructs fontkit to include
  // only the codepoints actually used in this document, keeping PDF size small.
  const [regularBytes, boldBytes] = await Promise.all([
    fetchFontBytes('NotoSans-Regular.ttf'),
    fetchFontBytes('NotoSans-Bold.ttf'),
  ]);

  const font = await doc.embedFont(regularBytes, { subset: true });
  const boldFont = await doc.embedFont(boldBytes, { subset: true });

  const INK = rgb(0.07, 0.09, 0.15);
  const MUTED = rgb(0.42, 0.45, 0.5);
  const GREEN = rgb(0, 0.78, 0.33);

  let page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  let y = PAGE_HEIGHT - MARGIN;

  function ensureSpace(height: number) {
    if (y - height < MARGIN) {
      page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
      y = PAGE_HEIGHT - MARGIN;
    }
  }

  function drawText(
    text: string,
    opts: {
      size?: number;
      font?: PDFFont;
      color?: ReturnType<typeof rgb>;
      gapAfter?: number;
    } = {},
  ) {
    const activeFont = opts.font ?? font;
    const size = opts.size ?? 11;
    const gapAfter = opts.gapAfter ?? 4;
    ensureSpace(size + gapAfter);
    // Sanitise through safeText so unsupported glyphs become U+FFFD rather
    // than throwing. This is the last line of defence: Noto Sans covers all
    // expected input, but safeText ensures any truly unrepresentable glyph
    // (e.g. emoji entered in a milestone description) degrades gracefully.
    const safe = safeText(text, activeFont);
    page.drawText(safe, {
      x: MARGIN,
      y,
      size,
      font: activeFont,
      color: opts.color ?? INK,
    });
    y -= size + gapAfter;
  }

  drawText(t('title'), {
    size: 11,
    font: boldFont,
    color: GREEN,
    gapAfter: 18,
  });

  drawText(player.vitals.name, { size: 24, font: boldFont, gapAfter: 4 });
  drawText(
    t('meta', {
      position: player.vitals.position,
      region: player.vitals.region,
      age: player.vitals.age,
      nationality: player.vitals.nationality,
    }),
    { size: 11, color: MUTED, gapAfter: 20 },
  );

  drawText(t('progress_level'), { size: 13, font: boldFont, gapAfter: 6 });
  drawText(
    t('progress_value', {
      label: getProgressLabel(player.progressLevel),
      level: player.progressLevel,
    }),
    { size: 11, gapAfter: 20 },
  );

  if (player.stats) {
    drawText(t('stats'), { size: 13, font: boldFont, gapAfter: 6 });
    const statLines = [
      t('goals', { count: player.stats.goals }),
      t('assists', { count: player.stats.assists }),
      t('appearances', { count: player.stats.appearances }),
    ];
    if (player.vitals.position === 'GK') {
      statLines.push(t('clean_sheets', { count: player.stats.clean_sheets ?? 0 }));
    }
    drawText(statLines.join('   ·   '), { size: 11, gapAfter: 20 });
  }

  drawText(t('milestone_history'), { size: 13, font: boldFont, gapAfter: 8 });

  if (milestones.length === 0) {
    drawText(t('no_milestones'), { size: 11, color: MUTED });
  } else {
    const chronological = [...milestones].sort(
      (a, b) => a.timestamp - b.timestamp,
    );
    for (let i = 0; i < chronological.length; i++) {
      const milestone = chronological[i];
      ensureSpace(36);
      drawText(milestone.description, { size: 11, gapAfter: 2 });
      const date = new Date(milestone.timestamp * 1000).toLocaleDateString();
      const validatorName =
        validatorNames[milestone.validator] ??
        truncateAddress(milestone.validator);
      drawText(`Validated by ${validatorName} · ${date}`, {
        size: 9,
        color: MUTED,
        gapAfter: 14,
      });

      if (
        i > 0 &&
        i % PDF_GENERATION_YIELD_INTERVAL === 0 &&
        i < chronological.length - 1
      ) {
        await yieldToEventLoop();
      }
    }
  }

  ensureSpace(65);
  if (verification) {
    const qrDataUrl = await QRCode.toDataURL(verification.url, {
      width: 52,
      margin: 1,
    });
    const qrImage = await doc.embedPng(qrDataUrl);
    page.drawImage(qrImage, { x: MARGIN, y: y - 52, width: 52, height: 52 });
    // Verification section uses direct page.drawText (not the drawText helper)
    // because it positions elements absolutely relative to `y` rather than
    // flowing down the page. safeText is applied explicitly here too.
    page.drawText(safeText('Verify this CV', boldFont), {
      x: MARGIN + 62,
      y: y - 14,
      size: 9,
      font: boldFont,
      color: INK,
    });
    page.drawText(safeText(verification.url, font), {
      x: MARGIN + 62,
      y: y - 30,
      size: 7,
      font,
      color: MUTED,
      maxWidth: PAGE_WIDTH - MARGIN * 2 - 62,
    });
    page.drawText(
      safeText(`Token: ${verification.token.slice(0, 24)}…`, font),
      {
        x: MARGIN + 62,
        y: y - 44,
        size: 7,
        font,
        color: MUTED,
        maxWidth: PAGE_WIDTH - MARGIN * 2 - 62,
      },
    );
    y -= 60;
  }
  drawText(`Generated ${new Date().toLocaleDateString()} · scoutoff.app`, {
    size: 8,
    color: MUTED,
  });

  return doc.save();
}

/** Triggers a browser download of the generated PDF bytes. */
export function downloadPlayerCvPdf(
  bytes: Uint8Array,
  playerName: string,
): void {
  const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' });
  downloadBlob(blob, buildCvFilename(playerName));
}
