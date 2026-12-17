'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy } from 'lucide-react';
import { clientLogger } from '@/lib/clientLogger';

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
      clientLogger.error('Failed to copy address:', err);
      setCopied(false);
      setCopyError(true);
      scheduleReset();
      // Fallback: select the full address so the user can copy it manually.
      const input = fallbackInputRef.current;
      if (input) {
        input.focus();
        input.select();
      }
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
