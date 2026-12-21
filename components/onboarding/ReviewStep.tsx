import React from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, AlertCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import type { PlayerOnboardingData } from '@/types/onboarding';

interface ReviewStepProps {
  data: PlayerOnboardingData;
  onBack: () => void;
  onSubmit: () => void;
  isSubmitting?: boolean;
}

export function ReviewStep({ data, onBack, onSubmit, isSubmitting = false }: ReviewStepProps) {
  const { t } = useTranslation();

  const sections = [
    {
      title: t('onboarding.review.personalInfo'),
      items: [
        { label: t('onboarding.fields.fullName'), value: data.fullName },
        { label: t('onboarding.fields.age'), value: data.age?.toString() },
        { label: t('onboarding.fields.region'), value: data.region },
        { label: t('onboarding.fields.position'), value: data.position },
      ],
    },
    {
      title: t('onboarding.review.highlightReel'),
      items: [
        { label: t('onboarding.fields.reelUrl'), value: data.highlightReelUrl },
        { label: t('onboarding.fields.reelDescription'), value: data.highlightReelDescription },
      ],
    },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold">{t('onboarding.review.title')}</h2>
        <p className="text-muted-foreground">{t('onboarding.review.description')}</p>
      </div>

      {sections.map((section) => (
        <Card key={section.title}>
          <CardHeader>
            <CardTitle className="text-lg">{section.title}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {section.items.map((item, index) => (
              <React.Fragment key={item.label}>
                <div className="flex justify-between gap-4">
                  <span className="text-muted-foreground">{item.label}</span>
                  <span className="font-medium text-right break-words">
                    {item.value || t('onboarding.review.notProvided')}
                  </span>
                </div>
                {index < section.items.length - 1 && <Separator />}
              </React.Fragment>
            ))}
          </CardContent>
        </Card>
      ))}

      <Card>
        <CardContent className="pt-6">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="h-5 w-5 text-green-600 mt-0.5" />
            <div className="space-y-1">
              <p className="font-medium">{t('onboarding.review.confirmTitle')}</p>
              <p className="text-sm text-muted-foreground">
                {t('onboarding.review.confirmDescription')}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-between">
        <Button variant="outline" onClick={onBack} disabled={isSubmitting}>
          {t('onboarding.actions.back')}
        </Button>
        <Button onClick={onSubmit} disabled={isSubmitting}>
          {isSubmitting ? t('onboarding.actions.submitting') : t('onboarding.actions.submit')}
        </Button>
      </div>
    </div>
  );
}
