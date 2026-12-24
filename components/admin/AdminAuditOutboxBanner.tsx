'use client';
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { scheduleDrain, subscribeOutbox } from '@/lib/adminAuditOutbox';

/**
 * Non-dismissable notice shown while audit confirmations are still queued
 * for retry (issue #1813). Disappears on its own once the outbox drains.
 */
export default function AdminAuditOutboxBanner() {
  const t = useTranslations('admin');
  const [pending, setPending] = useState(0);

  useEffect(() => {
    const unsubscribe = subscribeOutbox(setPending);
    scheduleDrain();
    return unsubscribe;
  }, []);

  if (pending === 0) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="mb-4 rounded-lg border border-amber-500/50 bg-amber-500/10 px-4 py-3 text-sm text-amber-200"
    >
      {t('audit_outbox_pending', { count: pending })}
    </div>
  );
}
