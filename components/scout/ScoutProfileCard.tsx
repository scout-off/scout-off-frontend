'use client';

import { useTranslations, useFormatter } from 'next-intl';
import Badge from '@/components/ui/Badge';
import { MapPin, Star, Calendar, Shield } from 'lucide-react';
import Link from 'next/link';

interface ScoutProfileCardProps {
  scout: {
    id: string;
    name: string;
    avatar?: string;
    region?: string;
    position?: string;
    subscriptionTier?: string;
    subscriptionExpiresAt?: string;
    isVerified?: boolean;
    rating?: number;
  };
}

export function ScoutProfileCard({ scout }: ScoutProfileCardProps) {
  const t = useTranslations('scout.profile_card');
  const format = useFormatter();

  const isSubscriptionActive = scout.subscriptionExpiresAt
    ? new Date(scout.subscriptionExpiresAt) > new Date()
    : false;

  return (
    <article className="w-full rounded-xl border border-gray-200 bg-white p-4">
      <header className="flex flex-row items-center gap-4">
        {scout.avatar ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={scout.avatar}
            alt={scout.name}
            className="h-16 w-16 rounded-full object-cover"
          />
        ) : (
          <span
            aria-label={scout.name}
            className="flex h-16 w-16 items-center justify-center rounded-full bg-gray-100 text-lg font-semibold"
          >
            {scout.name?.charAt(0) ?? '?'}
          </span>
        )}
        <div className="flex-1">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            {scout.name}
            {scout.isVerified && (
              <Shield
                className="h-4 w-4 text-blue-500"
                aria-label={t('verified')}
              />
            )}
          </h2>
          {scout.region && (
            <p className="flex items-center gap-1 text-sm text-muted-foreground">
              <MapPin className="h-3 w-3" />
              {scout.region}
            </p>
          )}
        </div>
      </header>
      <div className="mt-3 space-y-3">
        <div className="flex flex-wrap gap-2">
          {scout.position && (
            <Badge variant="position" label={scout.position} />
          )}
          {scout.rating !== undefined && (
            <Badge
              variant="academy"
              label={scout.rating.toFixed(1)}
              icon={<Star className="h-3 w-3" />}
            />
          )}
        </div>

        <div className="flex items-center gap-2 text-sm">
          <Calendar className="h-4 w-4 text-muted-foreground" />
          {isSubscriptionActive && scout.subscriptionExpiresAt ? (
            <span>
              {t('expires', {
                date: format.dateTime(new Date(scout.subscriptionExpiresAt), {
                  dateStyle: 'medium',
                }),
              })}
            </span>
          ) : (
            <span className="text-muted-foreground">
              {scout.subscriptionTier
                ? t('subscription_inactive')
                : t('no_subscription')}
            </span>
          )}
        </div>

        <Link
          href={`/scouts/${scout.id}`}
          className="flex w-full items-center justify-center rounded-lg bg-brand-green px-4 py-2 font-medium text-black"
        >
          {t('view_profile')}
        </Link>
      </div>
    </article>
  );
}

export default ScoutProfileCard;
