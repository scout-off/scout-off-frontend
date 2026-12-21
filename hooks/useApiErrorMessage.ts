import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import { parseContractError, type ContractErrorKey } from '../lib/contractErrorMessage';

export function useApiErrorMessage() {
  const t = useTranslations('api_errors');
  return useCallback(
    (error: unknown) => {
      const { key } = parseContractError(error);
      return t(key as string);
    },
    [t],
  );
}

export function useContractErrorMessage() {
  const t = useTranslations('contract_errors');
  return useCallback(
    (error: unknown) => {
      const { key } = parseContractError(error);
      return t(key);
    },
    [t],
  );
}

export function useContractErrorKeyMessage() {
  const t = useTranslations('contract_errors');
  return useCallback(
    (key: ContractErrorKey | 'unknown') => t(key),
    [t],
  );
}
