'use client';
import { useState, type FormEvent } from 'react';
import { BellRing, CheckCircle, Mail, MapPin } from 'lucide-react';

type FormStatus = 'idle' | 'submitting' | 'success' | 'already' | 'error';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface WaitlistClientProps {
  /** Region the visitor is in, when we could detect one. */
  detectedRegion?: string;
}

/**
 * "Coming soon" waitlist signup (issue #640).
 *
 * Shown to players/scouts whose region is not in the actively-supported list.
 * Submissions go to the lightweight first-party endpoint `POST /api/waitlist`
 * (see app/api/waitlist/route.ts), which persists them in SQLite via
 * lib/regionWaitlistStore.ts — no third-party form service is involved.
 */
export default function WaitlistClient({ detectedRegion }: WaitlistClientProps) {
  const [email, setEmail] = useState('');
  const [region, setRegion] = useState(detectedRegion ?? '');
  const [status, setStatus] = useState<FormStatus>('idle');
  const [errorMessage, setErrorMessage] = useState('');

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !EMAIL_PATTERN.test(trimmedEmail)) {
      setStatus('error');
      setErrorMessage('Please enter a valid email address.');
      return;
    }

    const trimmedRegion = region.trim();
    if (!trimmedRegion) {
      setStatus('error');
      setErrorMessage('Please tell us which region you are in.');
      return;
    }

    setStatus('submitting');
    setErrorMessage('');

    try {
      const res = await fetch('/api/waitlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: trimmedEmail, region: trimmedRegion }),
      });

      const data = (await res.json().catch(() => null)) as
        | { message?: string; alreadyRegistered?: boolean; error?: string }
        | null;

      if (!res.ok) {
        setStatus('error');
        setErrorMessage(
          data?.error ?? 'Something went wrong. Please try again.',
        );
        return;
      }

      setStatus(data?.alreadyRegistered ? 'already' : 'success');
      setEmail('');
    } catch {
      setStatus('error');
      setErrorMessage(
        'Could not reach the server. Please check your connection and try again.',
      );
    }
  }

  const isDisabled = status === 'submitting';

  return (
    <div className="flex flex-col gap-12 pb-20">
      {/* ── Hero ─────────────────────────────────────────────────────────── */}
      <section
        className="relative flex flex-col items-center text-center gap-6 py-24 px-4 overflow-hidden rounded-2xl"
        style={{
          background:
            'radial-gradient(ellipse 80% 60% at 50% 0%, rgba(0,200,83,0.12) 0%, transparent 70%), linear-gradient(180deg, #0d1526 0%, #0A0F1E 100%)',
        }}
      >
        <span className="inline-flex items-center gap-2 text-xs font-semibold tracking-widest uppercase text-brand-green border border-brand-green/30 bg-brand-green/10 px-4 py-1.5 rounded-full">
          <MapPin size={12} aria-hidden="true" />
          Coming soon
        </span>

        <h1 className="text-3xl sm:text-4xl md:text-5xl font-bold text-white leading-tight max-w-3xl">
          ScoutOff isn&apos;t live in your region yet
        </h1>

        <p className="text-gray-400 max-w-xl text-base sm:text-lg leading-relaxed">
          We&apos;re rolling out region by region. Leave your email and
          we&apos;ll let you know the moment players and scouts in your region
          can sign up.
        </p>
      </section>

      {/* ── Waitlist form ────────────────────────────────────────────────── */}
      <section className="px-4 max-w-md mx-auto w-full">
        <div className="bg-brand-card border border-gray-800 rounded-2xl p-6 sm:p-8">
          <div className="flex items-center gap-2 mb-2">
            <BellRing size={16} className="text-brand-green" aria-hidden="true" />
            <h2 className="font-semibold text-white text-base">
              Join the waitlist
            </h2>
          </div>
          <p className="text-gray-400 text-sm mb-6">
            One email when we launch in your region. No spam, and you can opt
            out at any time.
          </p>

          {status === 'success' || status === 'already' ? (
            /* ── Success state ──────────────────────────────────────────── */
            <div
              className="flex flex-col items-center gap-4 py-6 text-center"
              role="status"
            >
              <CheckCircle
                size={40}
                className="text-brand-green"
                aria-hidden="true"
              />
              <p className="text-white font-semibold">
                {status === 'already'
                  ? "You're already on the list!"
                  : "You're on the list!"}
              </p>
              <p className="text-gray-400 text-sm">
                {status === 'already'
                  ? "We already have your email for this region — we'll be in touch when we launch."
                  : "Thanks for your interest. We'll email you as soon as ScoutOff launches in your region."}
              </p>
            </div>
          ) : (
            /* ── Form ───────────────────────────────────────────────────── */
            <form onSubmit={handleSubmit} className="flex flex-col gap-4">
              <div>
                <label
                  htmlFor="waitlist-email"
                  className="block text-sm text-gray-300 mb-1.5"
                >
                  Email address
                </label>
                <input
                  id="waitlist-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={isDisabled}
                  placeholder="you@example.com"
                  className="w-full bg-brand-dark border border-gray-700 rounded-xl px-4 py-2.5 text-white text-sm placeholder:text-gray-400 focus:border-brand-green focus:outline-none transition disabled:opacity-50"
                />
              </div>

              <div>
                <label
                  htmlFor="waitlist-region"
                  className="block text-sm text-gray-300 mb-1.5"
                >
                  Your region
                </label>
                <input
                  id="waitlist-region"
                  type="text"
                  required
                  maxLength={64}
                  value={region}
                  onChange={(e) => setRegion(e.target.value)}
                  disabled={isDisabled}
                  placeholder="e.g. Nigeria"
                  className="w-full bg-brand-dark border border-gray-700 rounded-xl px-4 py-2.5 text-white text-sm placeholder:text-gray-400 focus:border-brand-green focus:outline-none transition disabled:opacity-50"
                />
              </div>

              {status === 'error' && errorMessage && (
                <p role="alert" className="text-sm text-red-400">
                  {errorMessage}
                </p>
              )}

              <button
                type="submit"
                disabled={isDisabled}
                className="inline-flex items-center justify-center gap-2 bg-brand-green text-black font-semibold px-6 py-3 rounded-xl hover:opacity-90 active:scale-95 transition disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {status === 'submitting' ? (
                  <>
                    <div className="h-4 w-4 border-2 border-black/30 border-t-black rounded-full animate-spin" />
                    Submitting...
                  </>
                ) : (
                  <>
                    <Mail size={16} aria-hidden="true" />
                    Notify me
                  </>
                )}
              </button>
            </form>
          )}
        </div>
      </section>
    </div>
  );
}
