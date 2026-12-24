'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

interface ReportBlockControlsProps {
  userId: string;
  onReport?: (reason: string) => void;
  onBlock?: () => void;
}

export function ReportBlockControls({
  userId,
  onReport,
  onBlock,
}: ReportBlockControlsProps) {
  const t = useTranslations('messaging.moderation');
  const [reason, setReason] = useState('');
  const [open, setOpen] = useState(false);

  const handleSubmit = () => {
    if (!reason.trim()) return;
    onReport?.(reason.trim());
    setReason('');
    setOpen(false);
  };

  return (
    <div className="flex items-center gap-2">
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button variant="ghost" size="sm" aria-label={t('report')}>
            {t('report')}
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('report')}</DialogTitle>
            <DialogDescription>{t('report_description')}</DialogDescription>
          </DialogHeader>
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={t('report_placeholder')}
            aria-label={t('report_placeholder')}
          />
          <DialogFooter>
            <Button onClick={handleSubmit} disabled={!reason.trim()}>
              {t('submit_report')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Button
        variant="ghost"
        size="sm"
        onClick={onBlock}
        aria-label={t('block_user', { userId })}
      >
        {t('block')}
      </Button>
    </div>
  );
}
