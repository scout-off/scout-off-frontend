import type { Locale } from 'next-intl';
import { ImageResponse } from 'next/og';
import { getTranslations } from 'next-intl/server';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

// Raster (PNG) Open Graph image for every page under [locale] that doesn't
// define its own. Facebook, LinkedIn, X, WhatsApp and Slack don't render SVG
// OG images, so this replaces the old /og-image.svg reference.
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export async function generateImageMetadata({
  params,
}: {
  params: { locale: string };
}) {
  const t = await getTranslations({
    locale: params.locale as Locale,
    namespace: 'og',
  });

  return [
    {
      id: 'site',
      alt: `ScoutOff — ${t('site_tagline')}`,
      size,
      contentType,
    },
  ];
}

export default async function Image({
  params,
}: {
  params: { locale: string };
}) {
  const t = await getTranslations({
    locale: params.locale as Locale,
    namespace: 'og',
  });

  // Noto Sans covers Latin Extended and African-language glyphs that the
  // default system font misses. Reading from public/fonts/ keeps this
  // same-origin and avoids a network round-trip at render time.
  const [regularBytes, boldBytes] = await Promise.all([
    readFile(path.join(process.cwd(), 'public/fonts/NotoSans-Regular.ttf')),
    readFile(path.join(process.cwd(), 'public/fonts/NotoSans-Bold.ttf')),
  ]);

  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        padding: '80px',
        background: 'linear-gradient(135deg, #0f172a 0%, #0a0f1e 100%)',
        fontFamily: 'Noto Sans',
      }}
    >
      <div
        style={{
          display: 'flex',
          fontSize: 96,
          fontWeight: 800,
          color: '#22c55e',
        }}
      >
        ScoutOff
      </div>
      <div
        style={{
          display: 'flex',
          marginTop: 24,
          fontSize: 44,
          color: '#ffffff',
          lineHeight: 1.2,
        }}
      >
        {t('title').replace(/^ScoutOff — /, '')}
      </div>
    </div>,
    {
      ...size,
      fonts: [
        {
          name: 'Noto Sans',
          data: regularBytes.buffer as ArrayBuffer,
          weight: 400,
          style: 'normal',
        },
        {
          name: 'Noto Sans',
          data: boldBytes.buffer as ArrayBuffer,
          weight: 800,
          style: 'normal',
        },
      ],
    },
  );
}
