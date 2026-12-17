import { normaliseAdminPath } from '@/lib/adminRoutePath';

const STELLAR_KEY = 'G' + 'A'.repeat(55);
const LOWER_STELLAR_LIKE = 'g' + 'a'.repeat(55);
const INVALID_STELLAR_LIKE = 'G' + 'a'.repeat(55);
const UUID_LOWER = '123e4567-e89b-12d3-a456-426614174000';
const UUID_UPPER = '123E4567-E89B-12D3-A456-426614174000';

describe('normaliseAdminPath', () => {
  const cases: Array<[string, string, string]> = [
    [
      'collapses numeric id and Stellar key',
      `/api/admin/academies/12/members/${STELLAR_KEY}`,
      '/api/admin/academies/[id]/members/[id]',
    ],
    [
      'collapses lowercase UUID',
      `/api/admin/users/${UUID_LOWER}`,
      '/api/admin/users/[id]',
    ],
    [
      'collapses uppercase UUID',
      `/api/admin/users/${UUID_UPPER}`,
      '/api/admin/users/[id]',
    ],
    [
      'keeps static segments',
      '/api/admin/audit-log/reconcile',
      '/api/admin/audit-log/reconcile',
    ],
    [
      'keeps lift/status/history static segments',
      '/api/admin/fraud-flags/status/history/lift',
      '/api/admin/fraud-flags/status/history/lift',
    ],
    [
      'does not collapse lowercase Stellar-like string',
      `/api/admin/members/${LOWER_STELLAR_LIKE}`,
      `/api/admin/members/${LOWER_STELLAR_LIKE}`,
    ],
    [
      'does not collapse invalid Stellar-like string',
      `/api/admin/members/${INVALID_STELLAR_LIKE}`,
      `/api/admin/members/${INVALID_STELLAR_LIKE}`,
    ],
    [
      'handles trailing slash consistently',
      '/api/admin/academies/12/',
      '/api/admin/academies/[id]/',
    ],
    [
      'handles double slashes consistently',
      '/api/admin//academies//12',
      '/api/admin//academies//[id]',
    ],
    [
      'collapses throttle id while keeping lift',
      '/api/admin/fraud-flags/throttles/7/lift',
      '/api/admin/fraud-flags/throttles/[id]/lift',
    ],
  ];

  it.each(cases)('%s', (_name, input, expected) => {
    expect(normaliseAdminPath(input)).toBe(expected);
  });
});
