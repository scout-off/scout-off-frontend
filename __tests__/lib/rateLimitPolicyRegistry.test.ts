import fs from 'fs';
import path from 'path';
import * as registry from '@/lib/rateLimitPolicyRegistry';
import * as policies from '@/lib/rateLimitPolicies';

describe('lib/rateLimitPolicyRegistry', () => {
  const registryEntries = Object.entries(registry) as Array<[string, any]>;

  it('defines at least one policy', () => {
    expect(registryEntries.length).toBeGreaterThan(0);
  });

  it('gives every policy a positive integer limit and a positive windowMs', () => {
    for (const [key, policy] of registryEntries) {
      expect(policy).toBeDefined();
      expect(Number.isInteger(policy.limit)).toBe(true);
      expect(policy.limit).toBeGreaterThan(0);
      expect(typeof policy.windowMs).toBe('number');
      expect(policy.windowMs).toBeGreaterThan(0);
      expect(key).toBeTruthy();
    }
  });

  it('exposes the admin policies used by middleware getAdminPolicy', () => {
    expect((registry as any).adminDefault).toBeDefined();
    expect((registry as any).adminReconcile).toBeDefined();
    expect((registry as any).adminFraudEvaluation).toBeDefined();
  });

  it('matches lib/rateLimitPolicies for every shared key', () => {
    const policyEntries = Object.entries(policies) as Array<[string, any]>;
    const sharedKeys = registryEntries
      .map(([key]) => key)
      .filter((key) => policyEntries.some(([policyKey]) => policyKey === key));

    expect(sharedKeys.length).toBeGreaterThan(0);

    for (const key of sharedKeys) {
      expect((registry as any)[key]).toEqual((policies as any)[key]);
    }
  });

  it('stays Edge-safe by avoiding Node-only imports', () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), 'lib', 'rateLimitPolicyRegistry.ts'),
      'utf8'
    );

    const forbidden = [
      /from\s+['"]better-sqlite3['"]/,
      /from\s+['"]fs['"]/,
      /from\s+['"]node:fs['"]/,
      /from\s+['"]crypto['"]/,
      /from\s+['"]node:crypto['"]/,
      /from\s+['"]\.\/sessionStore['"]/,
      /from\s+['"]\.\/sqliteDb['"]/,
      /require\(\s*['"](?:better-sqlite3|fs|node:fs|crypto|node:crypto|\.\/sessionStore|\.\/sqliteDb)['"]\s*\)/,
    ];

    for (const pattern of forbidden) {
      expect(source).not.toMatch(pattern);
    }
  });
});
