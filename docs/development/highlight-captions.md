# Highlight video captions (WebVTT)

Issue #1811.

- **Validation.** `lib/webvtt.ts` is shared by the client and by `/api/ipfs/upload`. Its limits:
  - files up to 512 KB;
  - at most 5,000 cues;
  - at most 1,000 characters per cue.
- **What it rejects:**
  - `STYLE` blocks;
  - every tag except the WebVTT cue tags (`c`, `i`, `b`, `u`, `v`, `lang`, `ruby`, `rt` and timestamps);
  - `javascript:` and `data:` URLs, and `on*=` handlers.
- **Upload route.** `text/vtt`, or a `.vtt` file with no declared type, skips the magic-byte check because the file is text. The route validates the whole file first and pins it as `text/vtt`.
- **Metadata.** `lib/mediaCaptions.ts` stores `captions: { [videoCid]: [{ cid, lang, label }] }` in the pinned media JSON.
  - `withCaptions` drops the key entirely when it is empty. Profiles without captions therefore serialize byte for byte as they did before.
  - `readCaptions` drops malformed entries rather than failing the profile.
- **Playback.** `IPFSMediaGallery` takes an optional `captions` prop and renders `<track kind="captions">` elements. Each track's `src` is resolved through `getMediaProxyUrl`, so the media proxy and gateway failover apply.
  - The MSE and HLS paths only swap the `<video>` source, so the `<track>` children and `video.textTracks` stay available.
  - The `jsx-a11y/media-has-caption` suppression now applies only to videos that have no track.
- **Upload UI.** `components/media/CaptionUploadField.tsx` is used in the onboarding `HighlightReelStep`.
  - Follow-up: the same field in `UpdateProfileForm`, and passing the profile's `captions` into the gallery once profile metadata exposes the field.
