import { generateKeyPairSync } from 'node:crypto';
import {
  buildPublicDidDocument,
  createMilestoneCredential,
  verifyMilestoneCredential,
} from '@/lib/verifiableCredentials';

function makeKeyPair() {
  const keys = generateKeyPairSync('ed25519');
  return {
    privateKey: keys.privateKey
      .export({ type: 'pkcs8', format: 'pem' })
      .toString(),
    publicKey: keys.publicKey
      .export({ type: 'spki', format: 'pem' })
      .toString(),
  };
}

const oldKey = makeKeyPair();
const newKey = makeKeyPair();

beforeEach(() => {
  process.env.CV_SIGNING_SECRET = oldKey.privateKey;
  process.env.CV_SIGNING_PUBLIC_KEY = oldKey.publicKey;
  process.env.CV_SIGNING_KEY_ID = 'old-key';
  delete process.env.CV_SIGNING_PUBLIC_KEYS;
});

afterAll(() => {
  delete process.env.CV_SIGNING_SECRET;
  delete process.env.CV_SIGNING_PUBLIC_KEY;
  delete process.env.CV_SIGNING_KEY_ID;
  delete process.env.CV_SIGNING_PUBLIC_KEYS;
});

function issueCredential() {
  return createMilestoneCredential({
    id: 'credential-1',
    playerId: 'player-1',
    wallet: 'GPLAYER',
    milestone: {
      id: 'milestone-1',
      description: 'Scored a goal',
      validator: 'GVALIDATOR',
      timestamp: 1_700_000_000,
      evidenceHash: 'bafy-proof',
    },
  });
}

describe('W3C milestone credentials', () => {
  it('issues a verifiable VC Data Model 2.0 credential', () => {
    const credential = issueCredential();
    expect(credential['@context']).toContain(
      'https://www.w3.org/ns/credentials/v2',
    );
    expect(credential.type).toContain('VerifiableCredential');
    expect(credential.issuer).toBe('did:web:scoutoff.app');
    expect(verifyMilestoneCredential(credential)).toBe(true);
  });

  it('rejects altered claims and proof values', () => {
    const credential = issueCredential();
    const modified = {
      ...credential,
      credentialSubject: {
        ...credential.credentialSubject,
        description: 'Tampered',
      },
    };
    expect(verifyMilestoneCredential(modified)).toBe(false);
    expect(
      verifyMilestoneCredential({
        ...credential,
        proof: { ...credential.proof!, proofValue: 'tampered' },
      }),
    ).toBe(false);
  });

  it('keeps already issued proofs verifiable after key rotation', () => {
    const issued = issueCredential();
    process.env.CV_SIGNING_SECRET = newKey.privateKey;
    process.env.CV_SIGNING_PUBLIC_KEY = newKey.publicKey;
    process.env.CV_SIGNING_KEY_ID = 'new-key';
    process.env.CV_SIGNING_PUBLIC_KEYS = JSON.stringify([
      { id: 'old-key', publicKey: oldKey.publicKey },
    ]);

    expect(verifyMilestoneCredential(issued)).toBe(true);
    const did = buildPublicDidDocument();
    expect(did.verificationMethod.map((method) => method.id)).toEqual(
      expect.arrayContaining([
        'did:web:scoutoff.app#old-key',
        'did:web:scoutoff.app#new-key',
      ]),
    );
  });

  it('rejects malformed or unknown proof methods', () => {
    expect(verifyMilestoneCredential(null)).toBe(false);
    expect(
      verifyMilestoneCredential({
        ...issueCredential(),
        proof: {
          ...issueCredential().proof!,
          verificationMethod: 'did:web:attacker.example#key',
        },
      }),
    ).toBe(false);
  });
});
