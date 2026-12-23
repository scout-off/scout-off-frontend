'use client';

import { useTranslations } from 'next-intl';
import { X } from 'lucide-react';

interface RedirectReasonBannerProps {
  reason: string;
  onDismiss?: () => void;
}

export default function RedirectReasonBanner({
  reason,
  onDismiss,
}: RedirectReasonBannerProps) {
  const t = useTranslations('common');

  return (
    <div
      role="status"
      className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
    >
      <p className="flex-1">{reason}</p>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={t('dismiss')}
          title={t('dismiss')}
          className="rounded p-1 text-amber-700 transition-colors hover:bg-amber-100 hover:text-amber-900"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
