import {
  TransactionBuilder,
  scValToNative,
  type xdr,
} from '@stellar/stellar-sdk';
import { NETWORK, rpc } from '@/lib/stellar';

const ARGUMENT_LABELS: Record<string, string[]> = {
  add_validator: ['Validator address'],
  remove_validator: ['Validator address'],
  withdraw_fees: ['Receiving admin wallet'],
  revoke_milestone: ['Player ID', 'Milestone ID'],
};

export interface DecodedContractArgument {
  label: string;
  value: string;
}

export interface TransactionPreviewDetails {
  method: string;
  arguments: DecodedContractArgument[];
  inclusionFeeStroops: string;
  resourceFeeStroops: string;
  totalFeeStroops: string;
  stateChanges: Array<{
    change: 'created' | 'updated' | 'removed';
    resource: string;
    before: string | null;
    after: string | null;
  }>;
}

function formatArgument(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (value === null || value === undefined) return '';
  return JSON.stringify(value, (_key, item) =>
    typeof item === 'bigint' ? item.toString() : item,
  );
}

function safeDisplay(value: string): string {
  return value
    .replace(/\bG[A-Z2-7]{55}\b/g, (address) => {
      return `${address.slice(0, 5)}…${address.slice(-4)}`;
    })
    .slice(0, 180);
}

function describeStateChange(change: {
  type: number;
  key: {
    switch: () => { name: string };
    contractData: () => { key: () => xdr.ScVal };
  };
  before: xdr.LedgerEntry | null;
  after: xdr.LedgerEntry | null;
}): TransactionPreviewDetails['stateChanges'][number] {
  const action =
    change.type === 0 ? 'created' : change.type === 2 ? 'removed' : 'updated';
  const entryType = change.key.switch().name;
  let resource = `${entryType} ledger entry`;
  if (entryType === 'contractData') {
    const keyValue = formatArgument(
      scValToNative(change.key.contractData().key()),
    );
    resource = `Contract storage: ${safeDisplay(keyValue)}`;
  }
  const value = (entry: xdr.LedgerEntry | null): string | null => {
    if (!entry) return null;
    const data = entry.data();
    const dataType = data.switch().name;
    return safeDisplay(
      dataType === 'contractData'
        ? formatArgument(scValToNative(data.contractData().val()))
        : dataType,
    );
  };
  return {
    change: action,
    resource,
    before: value(change.before),
    after: value(change.after),
  };
}

export async function simulateTransaction(
  transactionXdr: string,
): Promise<TransactionPreviewDetails> {
  const transaction = TransactionBuilder.fromXDR(transactionXdr, NETWORK);
  const operation = transaction.operations[0];
  if (!operation || operation.type !== 'invokeHostFunction') {
    throw new Error('Expected a Soroban contract transaction');
  }

  const invocation = operation.func.invokeContract();
  const rawMethod = invocation.functionName();
  const method =
    typeof rawMethod === 'string'
      ? rawMethod
      : new TextDecoder().decode(rawMethod);
  const values = invocation
    .args()
    .map((argument: xdr.ScVal) => formatArgument(scValToNative(argument)));
  const simulation = await rpc.simulateTransaction(transaction);
  if ('error' in simulation) {
    const detail =
      typeof simulation.error === 'string'
        ? simulation.error
        : JSON.stringify(simulation.error);
    throw new Error(
      detail
        ? `Soroban transaction simulation failed: ${detail}`
        : 'Soroban transaction simulation failed',
    );
  }

  const resourceFee = BigInt(simulation.minResourceFee);
  const totalFee = BigInt(transaction.fee);
  const inclusionFee =
    totalFee > resourceFee ? totalFee - resourceFee : BigInt('0');

  return {
    method,
    arguments: values.map((value, index) => ({
      label: ARGUMENT_LABELS[method]?.[index] ?? `Argument ${index + 1}`,
      value,
    })),
    inclusionFeeStroops: inclusionFee.toString(),
    resourceFeeStroops: resourceFee.toString(),
    totalFeeStroops: (inclusionFee + resourceFee).toString(),
    stateChanges: (simulation.stateChanges ?? []).map(describeStateChange),
  };
}
