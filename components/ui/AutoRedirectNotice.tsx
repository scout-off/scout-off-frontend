'use client';

import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import Button from '@/components/ui/Button';

export interface AutoRedirectNoticeProps {
  /** Seconds remaining until redirect. */
  remaining: number;
  /** Whether the countdown was cancelled. */
  cancelled: boolean;
  /** Cancel the countdown. */
  onCancel: () => void;
  /** Redirect immediately. */
  onGoNow: () => void;
  /** Optional extra content rendered above the controls. */
  children?: React.ReactNode;
}

/**
 * Announces a pending auto-redirect once (polite, no per-second spam) and
 * offers "Go now" / "Stay here" controls. Any interaction cancels the redirect.
 */
export default function AutoRedirectNotice({
  remaining,
  cancelled,
  onCancel,
  onGoNow,
  children,
}: AutoRedirectNoticeProps) {
  const t = useTranslations('common.autoRedirect');
  const announcedRef = useRef(false);

  useEffect(() => {
    if (cancelled || announcedRef.current) return;
    announcedRef.current = true;
  }, [cancelled]);

  return (
    <div
      role="status"
      aria-live="polite"
      className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-100"
      onPointerDown={cancelled ? undefined : onCancel}
      onKeyDown={cancelled ? undefined : onCancel}
    >
      <div className="flex flex-col gap-3">
        {children}
        <p className="font-semibold text-white">
          {cancelled
            ? t('cancelled')
            : t('countdown', { seconds: remaining > 0 ? remaining : 0 })}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" onClick={onGoNow}>
            {t('goNow')}
          </Button>
          {!cancelled && (
            <Button type="button" variant="secondary" onClick={onCancel}>
              {t('stayHere')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
