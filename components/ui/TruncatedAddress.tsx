'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { logger } from '@/lib/clientLogger';

interface TruncatedAddressProps {
  address: string;
  className?: string;
}

export default function TruncatedAddress({
  address,
  className = '',
}: TruncatedAddressProps) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fallbackInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimer.current) clearTimeout(resetTimer.current);
    };
  }, []);

  const scheduleReset = useCallback(() => {
    if (resetTimer.current) clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => {
      setCopied(false);
      setCopyError(false);
    }, 2000);
  }, []);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopyError(false);
      setCopied(true);
      scheduleReset();
    } catch (err) {
      logger.error('Failed to copy address', { error: String(err) });
    }
  }, [address, scheduleReset]);

  const truncated =
    address.length > 12
      ? `${address.slice(0, 6)}...${address.slice(-6)}`
      : address;

  const label = copyError
    ? t('address_copy_failed')
    : copied
      ? t('address_copied')
      : t('click_to_copy_address');

  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        onClick={handleCopy}
        title={label}
        aria-label={`${label} ${address}`}
        className={`inline-flex items-center gap-1 font-mono text-sm ${className}`}
      >
        <span>{truncated}</span>
        {copied ? (
          <Check className="h-4 w-4 text-green-500" aria-hidden="true" />
        ) : (
          <Copy className="h-4 w-4" aria-hidden="true" />
        )}
      </button>
      <span role="status" aria-live="polite" className="sr-only">
        {copyError ? t('address_copy_failed') : copied ? t('address_copied') : ''}
      </span>
      {copyError && (
        <input
          ref={fallbackInputRef}
          type="text"
          readOnly
          value={address}
          aria-label={t('address_copy_failed')}
          className="sr-only"
        />
      )}
    </span>
  );
}
