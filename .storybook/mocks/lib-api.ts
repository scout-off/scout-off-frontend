// Storybook 8 has no module mocking, so `.storybook/main.ts` aliases
// `@/lib/api` here. Everything re-exports the real module; stories can
// override the validator lookups ValidatorChip uses so it renders without
// hitting the indexer. Reset with `mockValidatorApi(null)`.
import * as actual from '../../lib/api';

export * from '../../lib/api';
export { default } from '../../lib/api';

type ValidatorApiMock = {
  milestoneCount: number | null;
  academy: Awaited<ReturnType<typeof actual.fetchAcademyForWallet>>;
};

let validatorApiMock: ValidatorApiMock | null = null;

export function mockValidatorApi(mock: ValidatorApiMock | null): void {
  validatorApiMock = mock;
}

export const fetchValidatorMilestoneCount: typeof actual.fetchValidatorMilestoneCount =
  (address, range) =>
    validatorApiMock
      ? Promise.resolve(validatorApiMock.milestoneCount)
      : actual.fetchValidatorMilestoneCount(address, range);

export const fetchAcademyForWallet: typeof actual.fetchAcademyForWallet = (
  wallet,
) =>
  validatorApiMock
    ? Promise.resolve(validatorApiMock.academy)
    : actual.fetchAcademyForWallet(wallet);

// ReferralPanel (components/scout/ReferralPanel.tsx) loads its codes/stats on
// mount and generates codes on click. Stories stub those three calls so the
// panel renders deterministically without hitting the indexer.
type ReferralApiMock = {
  stats: Awaited<ReturnType<typeof actual.getReferralStats>>;
  codes: Awaited<ReturnType<typeof actual.listReferralCodes>>;
  generate: () => Promise<Awaited<ReturnType<typeof actual.generateReferralCode>>>;
};

let referralApiMock: ReferralApiMock | null = null;

export function mockReferralApi(mock: ReferralApiMock | null): void {
  referralApiMock = mock;
}

export const getReferralStats: typeof actual.getReferralStats = (wallet) =>
  referralApiMock
    ? Promise.resolve(referralApiMock.stats)
    : actual.getReferralStats(wallet);

export const listReferralCodes: typeof actual.listReferralCodes = (wallet) =>
  referralApiMock
    ? Promise.resolve(referralApiMock.codes)
    : actual.listReferralCodes(wallet);

export const generateReferralCode: typeof actual.generateReferralCode = (
  wallet,
  token,
) =>
  referralApiMock
    ? referralApiMock.generate()
    : actual.generateReferralCode(wallet, token);
