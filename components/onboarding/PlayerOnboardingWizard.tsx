import React, { useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { PersonalInfoStep } from './PersonalInfoStep';
import { HighlightReelStep } from './HighlightReelStep';
import { ReviewStep } from './ReviewStep';
import { StepIndicator } from './StepIndicator';
import type { PlayerOnboardingData } from './types';

interface PlayerOnboardingWizardProps {
  onComplete?: (data: PlayerOnboardingData) => void;
  onCancel?: () => void;
}

const INITIAL_DATA: PlayerOnboardingData = {
  fullName: '',
  age: '',
  region: '',
  position: '',
  highlightReelUrl: '',
  bio: '',
};

export const PlayerOnboardingWizard: React.FC<PlayerOnboardingWizardProps> = ({
  onComplete,
  onCancel,
}) => {
  const { t } = useTranslation('onboarding');
  const [currentStep, setCurrentStep] = useState(0);
  const [data, setData] = useState<PlayerOnboardingData>(INITIAL_DATA);

  const steps = [
    t('wizard.steps.personalInfo'),
    t('wizard.steps.highlightReel'),
    t('wizard.steps.review'),
  ];

  const handleNext = useCallback(() => {
    setCurrentStep((step) => Math.min(step + 1, steps.length - 1));
  }, [steps.length]);

  const handleBack = useCallback(() => {
    setCurrentStep((step) => Math.max(step - 1, 0));
  }, []);

  const handleComplete = useCallback(() => {
    onComplete?.(data);
  }, [data, onComplete]);

  return (
    <div className="player-onboarding-wizard">
      <header className="wizard-header">
        <h1>{t('wizard.title')}</h1>
        <p>{t('wizard.subtitle')}</p>
      </header>

      <StepIndicator steps={steps} currentStep={currentStep} />

      <main className="wizard-content">
        {currentStep === 0 && (
          <PersonalInfoStep
            data={data}
            onChange={setData}
            onNext={handleNext}
          />
        )}
        {currentStep === 1 && (
          <HighlightReelStep
            data={data}
            onChange={setData}
            onNext={handleNext}
            onBack={handleBack}
          />
        )}
        {currentStep === 2 && (
          <ReviewStep
            data={data}
            onComplete={handleComplete}
            onBack={handleBack}
          />
        )}
      </main>

      {onCancel && (
        <footer className="wizard-footer">
          <button type="button" onClick={onCancel}>
            {t('wizard.cancel')}
          </button>
        </footer>
      )}
    </div>
  );
};

export default PlayerOnboardingWizard;
