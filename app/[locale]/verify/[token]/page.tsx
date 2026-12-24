import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { getMilestoneHistory, getPlayer } from '@/lib/contract';
import { buildCvContent, canonicalizeCvContent } from '@/lib/cvVerification';
import { hashCanonicalCvContent, verifyCvToken } from '@/lib/cvSigning';
import type { Milestone, Player } from '@/types';
import VerifyCredentialForm from '@/components/player/VerifyCredentialForm';

interface VerifyPageProps {
  params: Promise<{ locale: string; token: string }>;
}

export const runtime = 'nodejs';

export const metadata: Metadata = {
  title: 'Verify Player CV | ScoutOff',
  robots: { index: false, follow: false },
};

function Result({
  title,
  message,
  tone,
  label,
}: {
  title: string;
  message: string;
  tone: 'valid' | 'outdated' | 'invalid';
  label: string;
}) {
  const colors = {
    valid: 'border-green-500/40 bg-green-500/10 text-green-300',
    outdated: 'border-yellow-500/40 bg-yellow-500/10 text-yellow-300',
    invalid: 'border-red-500/40 bg-red-500/10 text-red-300',
  };

  return (
    <main className="mx-auto mt-20 max-w-xl px-6">
      <p className="mb-3 text-sm text-gray-400">{label}</p>
      <section className={`rounded-xl border p-6 ${colors[tone]}`}>
        <h1 className="text-2xl font-semibold">{title}</h1>
        <p className="mt-3 text-sm leading-6">{message}</p>
      </section>
      <VerifyCredentialForm />
    </main>
  );
}

export default async function VerifyPage(props: VerifyPageProps) {
  const params = await props.params;
  const t = await getTranslations({
    locale: params.locale,
    namespace: 'verify_cv',
  });
  const label = t('label');
  const signed = verifyCvToken(params.token);
  if (!signed) {
    return (
      <Result
        tone="invalid"
        label={label}
        title={t('invalid_title')}
        message={t('invalid_token_message')}
      />
    );
  }

  try {
    const player = (await getPlayer(signed.playerId)) as Player;
    const milestones =
      ((await getMilestoneHistory(signed.playerId)) as Milestone[]) ?? [];
    const currentHash = hashCanonicalCvContent(
      canonicalizeCvContent(buildCvContent(player, milestones)),
    );

    if (currentHash === signed.contentHash) {
      return (
        <Result
          tone="valid"
          label={label}
          title={t('matches_chain_title')}
          message={t('matches_chain_message', {
            name: player.vitals.name,
          })}
        />
      );
    }

    const signedIds = new Set(
      signed.ledger.map((reference) => reference.milestoneId),
    );
    const currentIds = new Set(milestones.map((milestone) => milestone.id));
    const hasOnlyNewMilestones =
      signedIds.size < currentIds.size &&
      Array.from(signedIds).every((id) => currentIds.has(id));

    if (hasOnlyNewMilestones) {
      return (
        <Result
          tone="outdated"
          label={label}
          title={t('outdated_title')}
          message={t('outdated_message', { name: player.vitals.name })}
        />
      );
    }
  } catch {
    return (
      <Result
        tone="invalid"
        label={label}
        title={t('unable_to_verify_title')}
        message={t('unable_to_verify_message')}
      />
    );
  }

  return (
    <Result
      tone="invalid"
      label={label}
      title={t('invalid_title')}
      message={t('invalid_record_message')}
    />
  );
}
