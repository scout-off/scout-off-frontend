import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { axe } from 'jest-axe';
import TransactionPreview from '@/components/admin/TransactionPreview';
import {
  simulateTransaction,
  type TransactionPreviewDetails,
} from '@/lib/transactionSimulation';

jest.mock('next-intl', () => ({
  useLocale: () => 'en',
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));

jest.mock('@/lib/transactionSimulation', () => ({
  simulateTransaction: jest.fn(),
}));

const mockSimulate = simulateTransaction as jest.MockedFunction<
  typeof simulateTransaction
>;
const preview: TransactionPreviewDetails = {
  method: 'withdraw_fees',
  arguments: [{ label: 'Receiving admin wallet', value: 'G123' }],
  inclusionFeeStroops: '100',
  resourceFeeStroops: '200',
  totalFeeStroops: '300',
  stateChanges: [
    {
      change: 'updated',
      resource: 'contractData ledger entry',
      before: '100',
      after: '200',
    },
  ],
};

describe('TransactionPreview', () => {
  beforeEach(() => {
    mockSimulate.mockReset();
    mockSimulate.mockResolvedValue(preview);
  });

  it('requires explicit review before a high-risk transaction can be signed', async () => {
    const onApprove = jest.fn().mockResolvedValue(undefined);
    render(
      <TransactionPreview
        transactionXdr="xdr"
        description="Withdraw fees"
        affectedState={['Treasury']}
        highRisk
        onApprove={onApprove}
        onCancel={jest.fn()}
      />,
    );

    await screen.findByText(/method/i);
    expect(screen.getByText('100')).toBeInTheDocument();
    expect(screen.getByText('200')).toBeInTheDocument();
    const approve = screen.getByRole('button', { name: /sign/i });
    expect(approve).toBeDisabled();
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: /review_confirmation/i,
      }),
    );
    fireEvent.click(approve);
    await waitFor(() => expect(onApprove).toHaveBeenCalledWith(preview));
  });

  it('never enables signing when transaction simulation fails', async () => {
    mockSimulate.mockRejectedValue(new Error('RPC unavailable'));
    render(
      <TransactionPreview
        transactionXdr="xdr"
        description="Remove validator"
        affectedState={['Validator set']}
        highRisk
        onApprove={jest.fn()}
        onCancel={jest.fn()}
      />,
    );

    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: /sign/i })).toBeDisabled();
  });

  it('has no detectable accessibility violations in the review dialog', async () => {
    const { container } = render(
      <TransactionPreview
        transactionXdr="xdr"
        description="Add validator"
        affectedState={['Validator set']}
        onApprove={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    await screen.findByText(/method/i);
    expect((await axe(container)).violations).toHaveLength(0);
  });
});
