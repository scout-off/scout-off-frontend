import { clientLogger } from './clientLogger';

export const CONTRACT_ERROR_KEYS = [
  'PlayerNotFound',
  'PlayerAlreadyExists',
  'InsufficientFee',
  'Unauthorized',
  'InvalidInput',
  'ContractPaused',
  'MilestoneNotFound',
  'MilestoneAlreadyCompleted',
  'MilestoneNotApproved',
  'InsufficientBalance',
  'TransferFailed',
  'InvalidState',
] as const;

export type ContractErrorKey = (typeof CONTRACT_ERROR_KEYS)[number];

export interface ParsedContractError {
  key: ContractErrorKey | 'unknown';
  raw: string;
}

/**
 * @deprecated Use `parseContractError` and translate the returned key via
 * `useContractErrorMessage()` instead of rendering English text directly.
 */
export const CONTRACT_ERROR_MESSAGES: Record<ContractErrorKey, string> = {
  PlayerNotFound: 'Player not found',
  PlayerAlreadyExists: 'Player already exists',
  InsufficientFee: 'Insufficient fee provided',
  Unauthorized: 'Unauthorized action',
  InvalidInput: 'Invalid input provided',
  ContractPaused: 'Contract is currently paused',
  MilestoneNotFound: 'Milestone not found',
  MilestoneAlreadyCompleted: 'Milestone already completed',
  MilestoneNotApproved: 'Milestone not approved',
  InsufficientBalance: 'Insufficient balance',
  TransferFailed: 'Transfer failed',
  InvalidState: 'Invalid contract state',
};

const ERROR_KEY_PATTERNS: Array<[ContractErrorKey, RegExp]> = [
  ['PlayerNotFound', /PlayerNotFound/i],
  ['PlayerAlreadyExists', /PlayerAlreadyExists/i],
  ['InsufficientFee', /InsufficientFee/i],
  ['Unauthorized', /Unauthorized/i],
  ['InvalidInput', /InvalidInput/i],
  ['ContractPaused', /ContractPaused/i],
  ['MilestoneNotFound', /MilestoneNotFound/i],
  ['MilestoneAlreadyCompleted', /MilestoneAlreadyCompleted/i],
  ['MilestoneNotApproved', /MilestoneNotApproved/i],
  ['InsufficientBalance', /InsufficientBalance/i],
  ['TransferFailed', /TransferFailed/i],
  ['InvalidState', /InvalidState/i],
];

export function extractContractErrorKey(error: unknown): ContractErrorKey | 'unknown' {
  const raw = typeof error === 'string' ? error : error instanceof Error ? error.message : String(error ?? '');
  for (const [key, pattern] of ERROR_KEY_PATTERNS) {
    if (pattern.test(raw)) {
      return key;
    }
  }
  return 'unknown';
}

export function parseContractError(error: unknown): ParsedContractError {
  const raw = typeof error === 'string' ? error : error instanceof Error ? error.message : String(error ?? '');
  const key = extractContractErrorKey(error);
  if (key === 'unknown') {
    clientLogger.error('Unrecognized contract error', { raw });
  }
  return { key, raw };
}
