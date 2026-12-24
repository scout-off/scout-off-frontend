/**
 * Caption-track metadata for highlight videos (issue #1811).
 *
 * Stored as an optional `captions` map inside the media metadata JSON pinned
 * via lib/pinJson.ts: `{ captions: { [videoCid]: [{ cid, lang, label }] } }`.
 * Profiles pinned before this existed simply have no `captions` key and keep
 * rendering exactly as before.
 */

export interface CaptionTrack {
  /** IPFS CID of the .vtt file. */
  cid: string;
  /** BCP-47 language tag, e.g. `en`, `fr`, `ha-NG`. */
  lang: string;
  /** Human-readable label shown in the player's track menu. */
  label: string;
}

export type CaptionsByVideo = Record<string, CaptionTrack[]>;

const LANG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const CID = /^[A-Za-z0-9]{20,100}$/;
const MAX_TRACKS_PER_VIDEO = 10;

export function isCaptionTrack(value: unknown): value is CaptionTrack {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.cid === 'string' &&
    CID.test(v.cid) &&
    typeof v.lang === 'string' &&
    LANG.test(v.lang) &&
    typeof v.label === 'string' &&
    v.label.trim().length > 0 &&
    v.label.length <= 64
  );
}

/**
 * Reads `captions` out of arbitrary (possibly legacy / untrusted) metadata.
 * Invalid entries are dropped instead of failing the whole profile.
 */
export function readCaptions(metadata: unknown): CaptionsByVideo {
  const out: CaptionsByVideo = {};
  if (!metadata || typeof metadata !== 'object') return out;
  const raw = (metadata as Record<string, unknown>).captions;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [videoCid, tracks] of Object.entries(
    raw as Record<string, unknown>,
  )) {
    if (!CID.test(videoCid) || !Array.isArray(tracks)) continue;
    const valid = tracks.filter(isCaptionTrack).slice(0, MAX_TRACKS_PER_VIDEO);
    if (valid.length > 0)
      out[videoCid] = valid.map(({ cid, lang, label }) => ({
        cid,
        lang,
        label,
      }));
  }
  return out;
}

/**
 * Returns a copy of `metadata` with `captions` set. An empty map removes the
 * key entirely so metadata (and its pinJson cache hash) for players without
 * captions is byte-identical to the pre-#1811 shape.
 */
export function withCaptions<T extends Record<string, unknown>>(
  metadata: T,
  captions: CaptionsByVideo,
): T & { captions?: CaptionsByVideo } {
  const cleaned = readCaptions({ captions });
  const { captions: _drop, ...rest } = metadata as T & { captions?: unknown };
  void _drop;
  return Object.keys(cleaned).length > 0
    ? ({ ...rest, captions: cleaned } as T & { captions: CaptionsByVideo })
    : (rest as T);
}
