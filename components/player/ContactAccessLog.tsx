'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { fetchContactAccessLogPage } from '@/lib/contactAccessLog';
import type { ContactAccessLogEvent } from '@/lib/contactAccessLog';
import ReportBlockControls from '@/components/messaging/ReportBlockControls';
import TruncatedAddress from '@/components/ui/TruncatedAddress';

export default function ContactAccessLog({ playerId }: { playerId: string }) {
  const t = useTranslations('player_dashboard.contact_access');
  const locale = useLocale();
  const [events, setEvents] = useState<ContactAccessLogEvent[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const loadPage = useCallback(
    async (before?: number, append = false) => {
      setLoading(true);
      setError(false);
      try {
        const page = await fetchContactAccessLogPage(playerId, before);
        setEvents((current) =>
          append ? [...current, ...page.events] : page.events,
        );
        setNextCursor(page.nextCursor);
      } catch {
        setError(true);
      } finally {
        setLoading(false);
      }
    },
    [playerId],
  );

  useEffect(() => {
    void loadPage();
  }, [loadPage]);

  return (
    <section
      className="rounded-lg border border-gray-200 bg-white p-4"
      aria-labelledby="contact-access-heading"
    >
      <h2 id="contact-access-heading" className="text-lg font-semibold">
        {t('title')}
      </h2>
      {loading && events.length === 0 ? (
        <p role="status" className="mt-3 text-sm text-gray-500">
          {t('loading')}
        </p>
      ) : error && events.length === 0 ? (
        <div className="mt-3">
          <p role="alert" className="text-sm text-red-700">
            {t('error')}
          </p>
          <button
            type="button"
            className="mt-2 text-sm underline"
            onClick={() => void loadPage()}
          >
            {t('retry')}
          </button>
        </div>
      ) : events.length === 0 ? (
        <p className="mt-3 text-sm text-gray-500">{t('empty')}</p>
      ) : (
        <>
          <ul className="mt-3 divide-y divide-gray-200">
            {events.map((event) => (
              <li key={event.id} className="py-3">
                <p className="font-medium text-gray-900">
                  {event.scoutName ?? t('unknown_scout')}
                </p>
                {event.organisation && (
                  <p className="text-sm text-gray-600">{event.organisation}</p>
                )}
                <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-gray-500">
                  <TruncatedAddress address={event.scoutWallet} />
                  <span aria-hidden="true">·</span>
                  <time
                    dateTime={new Date(event.timestamp * 1000).toISOString()}
                  >
                    {new Date(event.timestamp * 1000).toLocaleString(locale)}
                  </time>
                  <span aria-hidden="true">·</span>
                  <a
                    href={event.explorerUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline"
                  >
                    {t('view_transaction')}
                  </a>
                </p>
                <ReportBlockControls
                  threadId={
                    event.threadId ??
                    `contact-access:${event.scoutWallet}:${event.ledger}`
                  }
                  counterpartId={event.scoutWallet}
                />
              </li>
            ))}
          </ul>
          {error && (
            <p role="alert" className="text-sm text-red-700">
              {t('error')}
            </p>
          )}
          {nextCursor !== null && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadPage(nextCursor, true)}
              className="mt-3 text-sm font-medium underline disabled:opacity-50"
            >
              {loading ? t('loading') : t('load_more')}
            </button>
          )}
        </>
      )}
    </section>
  );
}
