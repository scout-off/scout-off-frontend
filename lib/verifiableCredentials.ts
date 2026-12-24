import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto';

export const SCOUTOFF_DID = 'did:web:scoutoff.app';
const VC_CONTEXT = 'https://www.w3.org/ns/credentials/v2';
const DATA_INTEGRITY_CONTEXT = 'https://w3id.org/security/data-integrity/v2';
const DID_CONTEXT = 'https://www.w3.org/ns/did/v1';

export interface PlayerMilestoneCredential {
  '@context': Array<string | Record<string, string>>;
  id: string;
  type: string[];
  issuer: string;
  validFrom: string;
  credentialSubject: {
    id: string;
    playerId: string;
    milestoneId: string;
    description: string;
    validator: string;
    achievedAt: string;
    evidenceHash: string;
    onChainTransactionHash: string | null;
    contractId: string | null;
    network: string;
  };
  credentialStatus: {
    id: string;
    type: 'OnChainMilestoneStatus';
  };
  proof?: {
    type: 'DataIntegrityProof';
    cryptosuite: 'eddsa-jcs-2022';
    created: string;
    verificationMethod: string;
    proofPurpose: 'assertionMethod';
    proofValue: string;
  };
}

interface VerificationKey {
  id: string;
  key: KeyObject;
}

function canonicalize(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalize(item)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

function hash(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function privateKey(): KeyObject {
  const pem = process.env.CV_SIGNING_SECRET;
  if (!pem) throw new Error('CV_SIGNING_SECRET is not configured');
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error('CV_SIGNING_SECRET must be an Ed25519 private key');
  }
  return key;
}

function encodedPublicKey(key: KeyObject): string {
  const publicKey = key.type === 'public' ? key : createPublicKey(key);
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return Buffer.from(der).subarray(-32).toString('base64url');
}

function activeKeyId(): string {
  const configured = process.env.CV_SIGNING_KEY_ID?.trim();
  if (configured) {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(configured)) {
      throw new Error('CV_SIGNING_KEY_ID contains invalid characters');
    }
    return configured;
  }
  return createHash('sha256')
    .update(encodedPublicKey(privateKey()))
    .digest('base64url')
    .slice(0, 16);
}

function getVerificationKeys(): VerificationKey[] {
  const keys = new Map<string, KeyObject>();
  const activeId = activeKeyId();
  const activePem = process.env.CV_SIGNING_PUBLIC_KEY;
  const active = activePem
    ? createPublicKey(activePem)
    : createPublicKey(privateKey());
  if (active.asymmetricKeyType !== 'ed25519') {
    throw new Error('CV_SIGNING_PUBLIC_KEY must be an Ed25519 public key');
  }
  if (
    encodedPublicKey(active) !== encodedPublicKey(createPublicKey(privateKey()))
  ) {
    throw new Error('CV signing public and private keys do not match');
  }
  keys.set(activeId, active);

  const historical = process.env.CV_SIGNING_PUBLIC_KEYS;
  if (historical) {
    const parsed: unknown = JSON.parse(historical);
    if (!Array.isArray(parsed)) {
      throw new Error('CV_SIGNING_PUBLIC_KEYS must be a JSON array');
    }
    for (const entry of parsed) {
      if (
        !entry ||
        typeof entry.id !== 'string' ||
        !entry.id ||
        typeof entry.publicKey !== 'string'
      ) {
        throw new Error('Invalid entry in CV_SIGNING_PUBLIC_KEYS');
      }
      const key = createPublicKey(entry.publicKey);
      if (key.asymmetricKeyType !== 'ed25519') {
        throw new Error(`CV signing key ${entry.id} is not Ed25519`);
      }
      keys.set(entry.id, key);
    }
  }
  return [...keys].map(([id, key]) => ({ id, key }));
}

function proofConfig(created: string, verificationMethod: string) {
  return {
    type: 'DataIntegrityProof',
    cryptosuite: 'eddsa-jcs-2022',
    created,
    verificationMethod,
    proofPurpose: 'assertionMethod',
  };
}

export function createMilestoneCredential(input: {
  id: string;
  playerId: string;
  wallet: string;
  milestone: {
    id: string;
    description: string;
    validator: string;
    timestamp: number;
    evidenceHash: string;
  };
  onChainTransactionHash?: string;
}): PlayerMilestoneCredential {
  const id = activeKeyId();
  const created = new Date().toISOString();
  const credential: Omit<PlayerMilestoneCredential, 'proof'> = {
    '@context': [
      VC_CONTEXT,
      DATA_INTEGRITY_CONTEXT,
      {
        '@vocab': 'https://scoutoff.app/credentials#',
        ScoutOffPlayerMilestoneCredential:
          'https://scoutoff.app/credentials#PlayerMilestoneCredential',
        OnChainMilestoneStatus:
          'https://scoutoff.app/credentials#OnChainMilestoneStatus',
      },
    ],
    id: `urn:uuid:${input.id}`,
    type: ['VerifiableCredential', 'ScoutOffPlayerMilestoneCredential'],
    issuer: SCOUTOFF_DID,
    validFrom: new Date(input.milestone.timestamp * 1000).toISOString(),
    credentialSubject: {
      id: `did:pkh:stellar:${input.wallet}`,
      playerId: input.playerId,
      milestoneId: input.milestone.id,
      description: input.milestone.description,
      validator: input.milestone.validator,
      achievedAt: new Date(input.milestone.timestamp * 1000).toISOString(),
      evidenceHash: input.milestone.evidenceHash,
      onChainTransactionHash: input.onChainTransactionHash ?? null,
      contractId: process.env.NEXT_PUBLIC_CONTRACT_ID ?? null,
      network: process.env.NEXT_PUBLIC_NETWORK ?? 'testnet',
    },
    credentialStatus: {
      id: `https://scoutoff.app/api/cv/vc/status?playerId=${encodeURIComponent(input.playerId)}&milestoneId=${encodeURIComponent(input.milestone.id)}`,
      type: 'OnChainMilestoneStatus',
    },
  };
  const verificationMethod = `${SCOUTOFF_DID}#${id}`;
  const proof = proofConfig(created, verificationMethod);
  const proofBytes = Buffer.concat([
    hash(canonicalize(proof)),
    hash(canonicalize(credential)),
  ]);
  return {
    ...credential,
    proof: {
      type: 'DataIntegrityProof',
      cryptosuite: 'eddsa-jcs-2022',
      created,
      verificationMethod,
      proofPurpose: 'assertionMethod',
      proofValue: sign(null, proofBytes, privateKey()).toString('base64url'),
    },
  };
}

export function verifyMilestoneCredential(
  value: unknown,
): value is PlayerMilestoneCredential {
  if (!value || typeof value !== 'object') return false;
  const credential = value as PlayerMilestoneCredential;
  const proof = credential.proof;
  if (
    !Array.isArray(credential['@context']) ||
    !credential['@context'].includes(VC_CONTEXT) ||
    !Array.isArray(credential.type) ||
    !credential.type.includes('VerifiableCredential') ||
    !credential.type.includes('ScoutOffPlayerMilestoneCredential') ||
    credential.issuer !== SCOUTOFF_DID ||
    typeof credential.id !== 'string' ||
    typeof credential.credentialSubject?.playerId !== 'string' ||
    typeof credential.credentialSubject?.milestoneId !== 'string' ||
    !proof ||
    proof.type !== 'DataIntegrityProof' ||
    proof.cryptosuite !== 'eddsa-jcs-2022' ||
    proof.proofPurpose !== 'assertionMethod' ||
    typeof proof.created !== 'string' ||
    typeof proof.verificationMethod !== 'string' ||
    typeof proof.proofValue !== 'string' ||
    !proof.verificationMethod.startsWith(`${SCOUTOFF_DID}#`)
  ) {
    return false;
  }

  try {
    const keyId = proof.verificationMethod.slice(SCOUTOFF_DID.length + 1);
    const key = getVerificationKeys().find(
      (candidate) => candidate.id === keyId,
    );
    if (!key) return false;
    const { proof: _proof, ...unsignedCredential } = credential;
    const config = proofConfig(proof.created, proof.verificationMethod);
    const proofBytes = Buffer.concat([
      hash(canonicalize(config)),
      hash(canonicalize(unsignedCredential)),
    ]);
    return verify(
      null,
      proofBytes,
      key.key,
      Buffer.from(proof.proofValue, 'base64url'),
    );
  } catch {
    return false;
  }
}

export function buildPublicDidDocument() {
  const keys = getVerificationKeys();
  const verificationMethod = keys.map(({ id, key }) => ({
    id: `${SCOUTOFF_DID}#${id}`,
    type: 'JsonWebKey2020',
    controller: SCOUTOFF_DID,
    publicKeyJwk: {
      kty: 'OKP',
      crv: 'Ed25519',
      x: encodedPublicKey(key),
    },
  }));
  return {
    '@context': [DID_CONTEXT],
    id: SCOUTOFF_DID,
    verificationMethod,
    assertionMethod: verificationMethod.map(({ id }) => id),
  };
}
