'use client';

import { useTranslations } from 'next-intl';

interface ErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function LeaderboardError({ error, reset }: ErrorProps) {
  const t = useTranslations('validator_leaderboard');
  const tCommon = useTranslations('common');

  return (
    <div className="bg-brand-card border border-gray-800 rounded-xl p-6">
      <p className="text-red-400 text-sm">
        {t('error_loading')}
      </p>
      <button
        onClick={reset}
        className="mt-4 text-sm text-blue-400 hover:text-blue-300 transition"
      >
        {tCommon('try_again')}
      </button>
    </div>
  );
}
