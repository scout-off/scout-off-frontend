'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';

interface BlockedStateMessageProps {
  role?: 'scout' | 'player' | 'other';
  onContactSupport?: () => void;
}

export function BlockedStateMessage({
  role = 'other',
  onContactSupport,
}: BlockedStateMessageProps) {
  const t = useTranslations('messaging.moderation');

  return (
    <div className="flex flex-col items-center gap-3 p-6 text-center">
      <p className="text-sm font-medium">
        {t('blocked_user')}
      </p>
      <p className="text-sm text-muted-foreground">
        {t('blocked_role', { role })}
      </p>
      <p className="text-sm text-muted-foreground">
        {t('blocked_review_hint')}
      </p>
      <Button variant="outline" size="sm" onClick={onContactSupport}>
        {t('contact_support_review')}
      </Button>
    </div>
  );
}
