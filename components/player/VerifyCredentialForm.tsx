'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { fetchWithTimeout } from '@/lib/fetchWithRetry';

interface VerificationResult {
  signatureValid: boolean;
  onChainStatus: 'active' | 'revoked' | 'unavailable' | 'invalid';
}

export default function VerifyCredentialForm() {
  const t = useTranslations('vc_verify');
  const [value, setValue] = useState('');
  const [results, setResults] = useState<VerificationResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  async function verify() {
    setLoading(true);
    setError(false);
    setResults([]);
    try {
      const parsed: unknown = JSON.parse(value);
      const credentials = Array.isArray(parsed) ? parsed : [parsed];
      if (credentials.length === 0) throw new Error('Empty credential list');
      const verified = await Promise.all(
        credentials.map(async (credential) => {
          const response = await fetchWithTimeout('/api/cv/vc/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(credential),
          });
          const result = (await response.json()) as VerificationResult;
          if (!response.ok && response.status !== 503) {
            throw new Error('Credential verification failed');
          }
          return result;
        }),
      );
      setResults(verified);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="mt-8 rounded-xl border border-gray-700 bg-gray-900 p-6 text-gray-100">
      <h2 className="text-xl font-semibold">{t('title')}</h2>
      <label htmlFor="vc-paste" className="mt-3 block text-sm text-gray-300">
        {t('paste_label')}
      </label>
      <textarea
        id="vc-paste"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        rows={8}
        className="mt-2 w-full rounded-md border border-gray-600 bg-gray-950 p-3 font-mono text-xs"
        aria-describedby="vc-paste-help"
      />
      <p id="vc-paste-help" className="mt-1 text-xs text-gray-400">
        {t('paste_help')}
      </p>
      <button
        type="button"
        onClick={() => void verify()}
        disabled={!value.trim() || loading}
        className="mt-3 rounded-md bg-brand-green px-4 py-2 text-sm font-semibold text-black disabled:opacity-50"
      >
        {loading ? t('checking') : t('verify')}
      </button>
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-300">
          {t('error')}
        </p>
      )}
      {results.length > 0 && (
        <ul aria-live="polite" className="mt-3 space-y-2 text-sm">
          {results.map((result, index) => (
            <li
              key={index}
              className={
                result.signatureValid && result.onChainStatus === 'active'
                  ? 'text-green-300'
                  : 'text-yellow-200'
              }
            >
              {result.signatureValid
                ? t(`status.${result.onChainStatus}`)
                : t('status.invalid')}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
