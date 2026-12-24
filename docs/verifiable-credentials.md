# W3C player milestone credentials

ScoutOff exports one W3C Verifiable Credential Data Model 2.0 credential per
currently approved player milestone. The issuer is `did:web:scoutoff.app`; its
public DID document is served at
[`https://scoutoff.app/.well-known/did.json`](https://scoutoff.app/.well-known/did.json).

## Export and verification

An authenticated player requests `POST /api/cv/vc` with their `playerId` and
`consent: true`. The route checks that the signed-in session wallet owns the
player, reads current milestone state from Soroban, and replays indexed
approval/revocation events before issuing any credentials. The response is a
JSON array of credentials, which the player dashboard can download after
checking the explicit consent box.

The credentials use the VC v2 context and a ScoutOff context, identify the
player with `did:pkh:stellar:<wallet>`, and carry the player ID, milestone
ID, description, validator, achievement time and evidence hash in the
credential subject. Proofs use the W3C Data Integrity `eddsa-jcs-2022`
cryptosuite with Ed25519 keys. The proof signs the canonicalized proof
configuration and canonicalized unsigned credential.

`credentialStatus` uses ScoutOff's `OnChainMilestoneStatus` extension. Its
status URL reads the current contract milestone history. Pasting a credential
or downloaded array into `/{locale}/verify/{token}` checks the signature and
then checks that the referenced milestone remains active on-chain. A failed
chain read is reported as unavailable, never as valid or revoked.

## Issuer keys and rotation

Configure `CV_SIGNING_SECRET` as a PKCS#8 Ed25519 private key. The optional
`CV_SIGNING_PUBLIC_KEY` is the matching public key; if omitted, it is derived
from the private key. `CV_SIGNING_KEY_ID` can assign a stable verification
method fragment; otherwise it is derived from the active public key.

To rotate keys, deploy the new private key and key ID as active, and retain
each previous `{ "id": "...", "publicKey": "..." }` entry in
`CV_SIGNING_PUBLIC_KEYS` (a JSON array of SPKI PEM public keys). The DID
document publishes all configured verification keys, and verification accepts
both the active and historical keys. Keep an old public key published for at
least as long as a credential signed by it must remain verifiable. Never put a
private key in `CV_SIGNING_PUBLIC_KEYS` or client-side code.

The player CV PDF's existing compact signature token remains supported
separately; the new VC endpoint does not change its format.
