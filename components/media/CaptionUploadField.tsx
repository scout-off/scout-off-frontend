'use client';
import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { isCaptionFileCandidate, validateWebVtt } from '@/lib/webvtt';
import type { CaptionTrack } from '@/lib/mediaCaptions';

interface CaptionUploadFieldProps {
  /** Default language for the new track (usually the UI locale). */
  defaultLang: string;
  onUploaded: (track: CaptionTrack) => void;
  /** Injected for tests; defaults to the existing /api/ipfs/upload path. */
  upload?: (file: File) => Promise<string>;
}

async function uploadToIpfs(file: File): Promise<string> {
  const form = new FormData();
  form.append('file', new File([file], file.name, { type: 'text/vtt' }));
  const res = await fetch('/api/ipfs/upload', { method: 'POST', body: form });
  if (!res.ok) throw new Error('upload_failed');
  const body = await res.json();
  return body.cid ?? body.IpfsHash;
}

/**
 * Optional "Add captions (.vtt)" input for a highlight video (issue #1811).
 * Validates type, size and WebVTT content client-side (the upload route
 * re-validates authoritatively) and returns the pinned track.
 */
export default function CaptionUploadField({
  defaultLang,
  onUploaded,
  upload = uploadToIpfs,
}: CaptionUploadFieldProps) {
  const t = useTranslations('captions');
  const id = useId();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lang, setLang] = useState(defaultLang);
  const [label, setLabel] = useState('');

  async function handleFile(file: File | undefined) {
    setError(null);
    if (!file) return;
    const pre = isCaptionFileCandidate(file);
    if (!pre.ok) {
      setError(t(pre.code === 'too_large' ? 'error_too_large' : 'error_type'));
      return;
    }
    const result = validateWebVtt(await file.text());
    if (!result.ok) {
      setError(
        t(
          result.code === 'disallowed_markup'
            ? 'error_markup'
            : 'error_invalid',
        ),
      );
      return;
    }
    setBusy(true);
    try {
      const cid = await upload(file);
      onUploaded({ cid, lang, label: label.trim() || lang });
    } catch {
      setError(t('error_upload'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <label htmlFor={`${id}-file`} className="block text-sm font-medium">
        {t('add_label')}
      </label>
      <div className="flex gap-2">
        <input
          aria-label={t('language_label')}
          value={lang}
          onChange={(e) => setLang(e.target.value)}
          className="w-20 rounded border px-2 py-1 text-sm"
        />
        <input
          aria-label={t('track_label')}
          value={label}
          placeholder={t('track_label')}
          onChange={(e) => setLabel(e.target.value)}
          className="flex-1 rounded border px-2 py-1 text-sm"
        />
      </div>
      <input
        id={`${id}-file`}
        type="file"
        accept=".vtt,text/vtt"
        disabled={busy}
        onChange={(e) => handleFile(e.target.files?.[0])}
      />
      {busy && <p className="text-sm">{t('uploading')}</p>}
      {error && (
        <p role="alert" className="text-sm text-red-500">
          {error}
        </p>
      )}
    </div>
  );
}
