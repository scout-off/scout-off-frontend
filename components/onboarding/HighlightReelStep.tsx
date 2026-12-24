import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Video, Upload, X, AlertCircle, CheckCircle } from 'lucide-react';
import CaptionUploadField from '@/components/media/CaptionUploadField';
import type { CaptionTrack } from '@/lib/mediaCaptions';

interface HighlightReelStepProps {
  data: {
    highlightReelUrl?: string;
    highlightReelDescription?: string;
    /** Optional WebVTT caption tracks for the highlight (issue #1811). */
    highlightReelCaptions?: CaptionTrack[];
  };
  onUpdate: (data: Partial<HighlightReelStepProps['data']>) => void;
  onNext: () => void;
  onBack: () => void;
}

export function HighlightReelStep({ data, onUpdate, onNext, onBack }: HighlightReelStepProps) {
  const { t } = useTranslation();
  const [url, setUrl] = useState(data.highlightReelUrl || '');
  const [description, setDescription] = useState(data.highlightReelDescription || '');
  const [error, setError] = useState<string | null>(null);
  const [isValid, setIsValid] = useState(false);

  const validateUrl = (value: string): boolean => {
    if (!value.trim()) {
      return true; // Optional field
    }
    try {
      const parsed = new URL(value);
      return ['http:', 'https:'].includes(parsed.protocol);
    } catch {
      return false;
    }
  };

  const handleUrlChange = (value: string) => {
    setUrl(value);
    const valid = validateUrl(value);
    setIsValid(valid);
    setError(valid ? null : t('onboarding.highlightReel.invalidUrl'));
    onUpdate({ highlightReelUrl: value });
  };

  const handleDescriptionChange = (value: string) => {
    setDescription(value);
    onUpdate({ highlightReelDescription: value });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateUrl(url)) {
      setError(t('onboarding.highlightReel.invalidUrl'));
      return;
    }
    onNext();
  };

  const handleClear = () => {
    setUrl('');
    setDescription('');
    setIsValid(false);
    setError(null);
    onUpdate({ highlightReelUrl: '', highlightReelDescription: '' });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Video className="h-5 w-5" />
          {t('onboarding.highlightReel.title')}
        </CardTitle>
        <CardDescription>
          {t('onboarding.highlightReel.description')}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="space-y-6">
          <div className="space-y-2">
            <Label htmlFor="highlight-reel-url">
              {t('onboarding.highlightReel.urlLabel')}
            </Label>
            <div className="flex gap-2">
              <Input
                id="highlight-reel-url"
                type="url"
                placeholder={t('onboarding.highlightReel.urlPlaceholder')}
                value={url}
                onChange={(e) => handleUrlChange(e.target.value)}
                className={error ? 'border-red-500' : ''}
              />
              {url && (
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={handleClear}
                  aria-label={t('onboarding.highlightReel.clear')}
                >
                  <X className="h-4 w-4" />
                </Button>
              )}
            </div>
            {error && (
              <Alert variant="destructive" className="mt-2">
                <AlertCircle className="h-4 w-4" />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            {url && isValid && !error && (
              <div className="flex items-center gap-2 text-sm text-green-600">
                <CheckCircle className="h-4 w-4" />
                {t('onboarding.highlightReel.validUrl')}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="highlight-reel-description">
              {t('onboarding.highlightReel.descriptionLabel')}
            </Label>
            <Textarea
              id="highlight-reel-description"
              placeholder={t('onboarding.highlightReel.descriptionPlaceholder')}
              value={description}
              onChange={(e) => handleDescriptionChange(e.target.value)}
              rows={3}
            />
          </div>

          <CaptionUploadField
            defaultLang="en"
            onUploaded={(track) =>
              onUpdate({
                highlightReelCaptions: [
                  ...(data.highlightReelCaptions ?? []).filter(
                    (c) => c.lang !== track.lang,
                  ),
                  track,
                ],
              })
            }
          />

          <div className="flex justify-between">
            <Button type="button" variant="outline" onClick={onBack}>
              {t('onboarding.common.back')}
            </Button>
            <Button type="submit">
              {t('onboarding.common.continue')}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
