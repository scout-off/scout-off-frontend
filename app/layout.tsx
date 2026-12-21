import type { Metadata } from 'next';
import './globals.css';
import Navbar from '@/components/Navbar';
import { ToastProvider } from '@/components/ui/Toast';
import { WalletProvider } from '@/context/WalletContext';
import { DataSaverProvider } from '@/context/DataSaverContext';
import ContractPausedBanner from '@/components/ContractPausedBanner';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages } from 'next-intl/server';
import { headers } from 'next/headers';

export const metadata: Metadata = {
  title: 'ScoutOff — Decentralized Football Scouting',
  description:
    'Tamper-proof player profiles, verifiable milestones, and direct scout-to-player connections — powered by Stellar Soroban smart contracts.',
  openGraph: {
    title: 'ScoutOff — Decentralized Football Scouting',
    description:
      'Tamper-proof player profiles, verifiable milestones, and direct scout-to-player connections — powered by Stellar Soroban smart contracts.',
    url: 'https://scoutoff.app',
    siteName: 'ScoutOff',
    type: 'website',
    images: [
      {
        url: 'https://scoutoff.app/og-image.svg',
        width: 1200,
        height: 630,
        alt: 'ScoutOff — Decentralized Football Scouting on Stellar',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'ScoutOff — Decentralized Football Scouting',
    description:
      'Tamper-proof player profiles, verifiable milestones, and direct scout-to-player connections — powered by Stellar Soroban smart contracts.',
    images: ['https://scoutoff.app/og-image.svg'],
  },
};

export default async function RootLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params?: { locale?: string };
}) {
  const locale = params?.locale ?? 'en';
  const messages = await getMessages();

  // Read the Save-Data request header to set an SSR default for DataSaverProvider.
  // Browsers on metered connections send "Save-Data: on"; we pass that as the
  // initial state so the first render already reflects the user's preference
  // before client-side hydration runs.
  const headersList = await headers();
  const saveDataHeader = headersList.get('Save-Data');
  const initialSaver = saveDataHeader === 'on';

  return (
    <html lang={locale}>
      <head>
        <link
          rel="icon"
          type="image/png"
          sizes="32x32"
          href="/icons/icon-32x32.png"
        />
        <link
          rel="icon"
          type="image/png"
          sizes="16x16"
          href="/icons/icon-16x16.png"
        />
        <link rel="manifest" href="/manifest.json" />
        <meta name="theme-color" content="#0f172a" />
        <link rel="apple-touch-icon" href="/icons/icon-192x192.png" />
      </head>
      <body>
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:top-4 focus:left-4 focus:z-50 focus:bg-brand-green focus:text-black focus:px-6 focus:py-3 focus:rounded-lg focus:font-semibold"
        >
          Skip to main content
        </a>
        <NextIntlClientProvider locale={locale} messages={messages}>
          <DataSaverProvider initialSaver={initialSaver}>
            <WalletProvider>
              <ToastProvider>
                <Navbar />
                <ContractPausedBanner />
                <main id="main-content" className="max-w-6xl mx-auto px-4 py-8">
                  {children}
                </main>
              </ToastProvider>
            </WalletProvider>
          </DataSaverProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
