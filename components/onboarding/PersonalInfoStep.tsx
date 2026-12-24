import React from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { REGIONS } from '@/lib/regions';
import { POSITIONS } from '@/lib/positions';
import { AGE_MIN, AGE_MAX } from '@/lib/inputValidation';

export interface PersonalInfoData {
  fullName: string;
  age: string;
  region: string;
  position: string;
}

interface PersonalInfoStepProps {
  data: PersonalInfoData;
  onChange: (data: Partial<PersonalInfoData>) => void;
  errors?: Partial<Record<keyof PersonalInfoData, string>>;
}

export function PersonalInfoStep({ data, onChange, errors = {} }: PersonalInfoStepProps) {
  const { t } = useTranslation();

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold">{t('onboarding.personalInfo.title')}</h2>
        <p className="text-muted-foreground">{t('onboarding.personalInfo.description')}</p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="fullName">{t('onboarding.personalInfo.fullNameLabel')}</Label>
        <Input
          id="fullName"
          value={data.fullName}
          onChange={(e) => onChange({ fullName: e.target.value })}
          placeholder={t('onboarding.personalInfo.fullNamePlaceholder')}
          aria-invalid={!!errors.fullName}
          aria-describedby={errors.fullName ? 'fullName-error' : undefined}
        />
        {errors.fullName && (
          <p id="fullName-error" className="text-sm text-destructive">
            {t(errors.fullName)}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="age">{t('onboarding.personalInfo.ageLabel')}</Label>
        <Input
          id="age"
          type="number"
          value={data.age}
          onChange={(e) => onChange({ age: e.target.value })}
          placeholder={t('onboarding.personalInfo.agePlaceholder', { min: AGE_MIN, max: AGE_MAX })}
          aria-invalid={!!errors.age}
          aria-describedby={errors.age ? 'age-error' : undefined}
        />
        {errors.age && (
          <p id="age-error" className="text-sm text-destructive">
            {t(errors.age, { min: AGE_MIN, max: AGE_MAX })}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="region">{t('onboarding.personalInfo.regionLabel')}</Label>
        <Select value={data.region} onValueChange={(value) => onChange({ region: value })}>
          <SelectTrigger id="region" aria-invalid={!!errors.region}>
            <SelectValue placeholder={t('onboarding.personalInfo.regionPlaceholder')} />
          </SelectTrigger>
          <SelectContent>
            {REGIONS.map((region) => (
              <SelectItem key={region.value} value={region.value}>
                {t(region.labelKey)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {errors.region && (
          <p id="region-error" className="text-sm text-destructive">
            {t(errors.region)}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="position">{t('onboarding.personalInfo.positionLabel')}</Label>
        <Select value={data.position} onValueChange={(value) => onChange({ position: value })}>
          <SelectTrigger id="position" aria-invalid={!!errors.position}>
            <SelectValue placeholder={t('onboarding.personalInfo.positionPlaceholder')} />
          </SelectTrigger>
          <SelectContent>
            {POSITIONS.map((position) => (
              <SelectItem key={position.value} value={position.value}>
                {t(position.labelKey)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {errors.position && (
          <p id="position-error" className="text-sm text-destructive">
            {t(errors.position)}
          </p>
        )}
      </div>
    </div>
  );
}
