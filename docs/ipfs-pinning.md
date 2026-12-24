# IPFS pinning providers

All pinning goes through `lib/pinning`. Routes call `pinFile`, `pinJson` and
`unpinCid`; only the adapters in `lib/pinning/*Provider.ts` know a provider's
API. A test fails if any other file calls one directly.

| Name     | Service                                                                 | Settings                                  |
| -------- | ----------------------------------------------------------------------- | ----------------------------------------- |
| `pinata` | [Pinata](https://pinata.cloud) (default)                                | `PINATA_API_KEY`, `PINATA_SECRET`         |
| `kubo`   | A self-hosted [Kubo](https://docs.ipfs.tech/install/command-line/) node | `KUBO_API_URL`, optional `KUBO_API_TOKEN` |

## Order and failover

`PINNING_PROVIDERS` lists the providers to try, in order. It defaults to
`pinata`, so nothing changes until you set it:

```bash
PINNING_PROVIDERS=pinata,kubo
KUBO_API_URL=http://127.0.0.1:5001
```

- A provider in the list without its settings is skipped. If none is usable,
  upload routes answer 503.
- The next provider is tried after a network error, a timeout, a 5xx, a 408,
  425 or 429, and after a 401, 402 or 403, which are about our account rather
  than the file. Any other 4xx means the file itself was refused, so it is
  returned as an error.
- All attempts share one time budget (30 to 55 seconds, by file size). With two
  providers, the first gets at most half of it.

## Which provider holds a pin

Each pin is recorded in the `pin_locations` table of
`lib/uploadTrackingStore.ts`. `unpinCid` removes the CID from every provider
recorded there, even one that is no longer in `PINNING_PROVIDERS`, so keep a
provider's settings until its pins are gone. CIDs without a record were pinned
before this table existed and are unpinned from Pinata.

## Same CID everywhere

The CID is stored on chain, so it must not depend on the provider. Every
adapter pins with the same options: CIDv1, raw leaves, sha2-256, 256 KiB
fixed-size chunks, no wrapping directory. Do not change Kubo's `Import`
settings for links per node, and keep these options in any new adapter.

Uploads made before this used CIDv0 (`Qm…`). Those CIDs stay valid, but
uploading the same file again now gives a CIDv1 (`bafy…` or `bafk…`).

## Verification

After pinning a file, `pinFile` reads it back and compares SHA-256 digests. Kubo
content is read from the node itself. Other content is read from
`NEXT_PUBLIC_IPFS_GATEWAY`.

Media is still served from `NEXT_PUBLIC_IPFS_GATEWAY`. That gateway must be able
to find content on the Kubo node, so the node needs to be reachable by other
IPFS peers.

## Running Kubo

The Kubo RPC API controls the whole node. Keep it on a private network and never
expose it to the internet. To require a token, set `API.Authorizations` in the
node's config with a `bearer:` secret and put the same value in
`KUBO_API_TOKEN`.

## Health

`/api/admin/health` and the admin health page show one entry per provider, as
does the configuration table on the admin page.

## Adding a provider

1. Implement `PinningProvider` (`lib/pinning/types.ts`) and add it to the
   registry in `lib/pinning/index.ts`.
2. Add it to `__tests__/lib/pinning/providerContract.test.ts` and
   `test-utils/fakePinningBackends.ts`. The same suite must pass.
3. Add its settings to `.env.example`, `lib/envManifest.json` and
   `PINNING_PROVIDER_VARS` in `scripts/validate-env.js`.
