'use client';

import { useTranslations, useFormatter } from 'next-intl';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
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
    <Card className="w-full">
      <CardHeader className="flex flex-row items-center gap-4">
        <Avatar className="h-16 w-16">
          <AvatarImage src={scout.avatar} alt={scout.name} />
          <AvatarFallback>{scout.name?.charAt(0) ?? '?'}</AvatarFallback>
        </Avatar>
        <div className="flex-1">
          <CardTitle className="flex items-center gap-2">
            {scout.name}
            {scout.isVerified && (
              <Shield className="h-4 w-4 text-blue-500" aria-label={t('verified')} />
            )}
          </CardTitle>
          {scout.region && (
            <p className="flex items-center gap-1 text-sm text-muted-foreground">
              <MapPin className="h-3 w-3" />
              {scout.region}
            </p>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-2">
          {scout.position && <Badge variant="secondary">{scout.position}</Badge>}
          {scout.rating !== undefined && (
            <Badge variant="outline" className="flex items-center gap-1">
              <Star className="h-3 w-3" />
              {scout.rating.toFixed(1)}
            </Badge>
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

        <Button asChild className="w-full">
          <Link href={`/scouts/${scout.id}`}>{t('view_profile')}</Link>
        </Button>
      </CardContent>
    </Card>
  );
}
