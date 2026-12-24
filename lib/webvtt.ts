/**
 * Strict WebVTT validator for player-uploaded caption tracks (issue #1811).
 *
 * Deliberately narrower than the full WebVTT spec: it accepts the subset
 * browsers render for `<track kind="captions">` and rejects anything that
 * could smuggle markup into the page. The browser never interprets cue text
 * as HTML, but captions are also shown in previews and can be re-used by
 * other clients, so we refuse HTML/script outright rather than rely on that.
 *
 * Shared by the client (fast feedback before upload) and the
 * `/api/ipfs/upload` route (authoritative check before pinning).
 */

export const MAX_CAPTION_BYTES = 512 * 1024; // 512 KB
export const MAX_CAPTION_CUES = 5_000;
export const MAX_CUE_TEXT_LENGTH = 1_000;
export const CAPTION_MIME = 'text/vtt';

export type WebVttErrorCode =
  | 'empty'
  | 'too_large'
  | 'missing_header'
  | 'bad_timing'
  | 'too_many_cues'
  | 'cue_too_long'
  | 'disallowed_markup'
  | 'no_cues';

export interface WebVttCue {
  start: number;
  end: number;
  text: string;
}

export type WebVttResult =
  | { ok: true; cues: WebVttCue[] }
  | { ok: false; code: WebVttErrorCode; line?: number };

const TIMESTAMP = /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/;
const TIMING_LINE = /^(\S+)[ \t]+-->[ \t]+(\S+)(?:[ \t]+[^\n]*)?$/;

/** WebVTT cue-text tags that are allowed (no attributes beyond classes / voice). */
const ALLOWED_TAG =
  /^<\/?(?:(?:c|i|b|u|ruby|rt)(?:\.[\w-]+)*|v(?:\.[\w-]+)*(?:[ \t][^<>]*)?|lang(?:\.[\w-]+)*[ \t]+[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*|\d{2,}:[0-5]\d:[0-5]\d\.\d{3}|[0-5]\d:[0-5]\d\.\d{3})>$/;

function parseTimestamp(value: string): number | null {
  const m = TIMESTAMP.exec(value);
  if (!m) return null;
  const [, h, mm, ss, ms] = m;
  return (
    (Number(h ?? 0) * 3600 + Number(mm) * 60 + Number(ss)) * 1000 + Number(ms)
  );
}

/** UTF-8 byte length without TextEncoder (absent in some test/runtime envs). */
function utf8Length(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

function hasDisallowedMarkup(text: string): boolean {
  if (/javascript:|data:|on\w+\s*=/i.test(text)) return true;
  const tags = text.match(/<[^>]*>?/g) ?? [];
  return tags.some((tag) => !tag.endsWith('>') || !ALLOWED_TAG.test(tag));
}

export function validateWebVtt(input: string): WebVttResult {
  if (!input || !input.trim()) return { ok: false, code: 'empty' };
  if (utf8Length(input) > MAX_CAPTION_BYTES) {
    return { ok: false, code: 'too_large' };
  }
  const text = input.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  if (!/^WEBVTT(?:[ \t].*)?$/.test(lines[0])) {
    return { ok: false, code: 'missing_header', line: 1 };
  }

  const cues: WebVttCue[] = [];
  let i = 1;
  while (i < lines.length) {
    // Skip blank lines between blocks.
    if (lines[i].trim() === '') {
      i++;
      continue;
    }
    const blockStart = i;
    const block: string[] = [];
    while (i < lines.length && lines[i].trim() !== '') block.push(lines[i++]);

    // NOTE / STYLE / REGION blocks carry no cue text shown to users. STYLE
    // could inject CSS, so it is rejected along with markup.
    if (
      /^NOTE(?:[ \t]|$)/.test(block[0]) ||
      /^REGION(?:[ \t]|$)/.test(block[0])
    )
      continue;
    if (/^STYLE(?:[ \t]|$)/.test(block[0])) {
      return { ok: false, code: 'disallowed_markup', line: blockStart + 1 };
    }

    let timingIdx = block.findIndex((l) => l.includes('-->'));
    if (timingIdx < 0 || timingIdx > 1) {
      return { ok: false, code: 'bad_timing', line: blockStart + 1 };
    }
    const timing = TIMING_LINE.exec(block[timingIdx].trim());
    const start = timing ? parseTimestamp(timing[1]) : null;
    const end = timing ? parseTimestamp(timing[2]) : null;
    if (start === null || end === null || end <= start) {
      return {
        ok: false,
        code: 'bad_timing',
        line: blockStart + timingIdx + 1,
      };
    }
    const cueText = block.slice(timingIdx + 1).join('\n');
    if (cueText.length > MAX_CUE_TEXT_LENGTH) {
      return { ok: false, code: 'cue_too_long', line: blockStart + 1 };
    }
    if (
      hasDisallowedMarkup(cueText) ||
      (timingIdx === 1 && hasDisallowedMarkup(block[0]))
    ) {
      return { ok: false, code: 'disallowed_markup', line: blockStart + 1 };
    }
    cues.push({ start, end, text: cueText });
    if (cues.length > MAX_CAPTION_CUES)
      return { ok: false, code: 'too_many_cues' };
    timingIdx = -1;
  }

  if (cues.length === 0) return { ok: false, code: 'no_cues' };
  return { ok: true, cues };
}

/** Cheap client-side pre-check on the File before reading it. */
export function isCaptionFileCandidate(file: {
  name: string;
  type: string;
  size: number;
}): { ok: true } | { ok: false; code: 'bad_type' | 'too_large' } {
  const extOk = /\.vtt$/i.test(file.name);
  const typeOk = file.type === '' || file.type === CAPTION_MIME;
  if (!extOk || !typeOk) return { ok: false, code: 'bad_type' };
  if (file.size > MAX_CAPTION_BYTES) return { ok: false, code: 'too_large' };
  return { ok: true };
}
