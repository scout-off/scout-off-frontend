import {
  isCaptionFileCandidate,
  validateWebVtt,
  MAX_CAPTION_BYTES,
  MAX_CAPTION_CUES,
} from '@/lib/webvtt';

const vtt = (body: string) => `WEBVTT\n\n${body}\n`;

describe('validateWebVtt (#1811)', () => {
  it('accepts a simple file with BOM, CRLF and an optional cue id', () => {
    const r = validateWebVtt(
      '﻿WEBVTT - reel\r\n\r\n1\r\n00:00:01.000 --> 00:00:02.500 align:start\r\nGoal!\r\n\r\n00:03.000 --> 00:04.000\r\n<v Coach>Nice <i>finish</i></v>\r\n',
    );
    expect(r).toEqual({
      ok: true,
      cues: [
        { start: 1000, end: 2500, text: 'Goal!' },
        { start: 3000, end: 4000, text: '<v Coach>Nice <i>finish</i></v>' },
      ],
    });
  });

  it('skips NOTE blocks', () => {
    expect(
      validateWebVtt(vtt('NOTE hello\n\n00:00.000 --> 00:01.000\nhi')).ok,
    ).toBe(true);
  });

  it.each([
    ['empty', ''],
    ['missing_header', 'hello\n\n00:00.000 --> 00:01.000\nhi'],
    ['bad_timing', vtt('00:02.000 --> 00:01.000\nbackwards')],
    ['bad_timing', vtt('0:1 --> 0:2\nbad')],
    ['no_cues', 'WEBVTT\n\nNOTE only a note\n'],
  ])('rejects %s', (code, input) => {
    expect(validateWebVtt(input)).toMatchObject({ ok: false, code });
  });

  it.each([
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '<b onclick="x()">hi</b>',
    '<a href="javascript:alert(1)">x</a>',
    '<div>x</div>',
    'unterminated <b',
  ])('rejects HTML/script in cue text: %s', (text) => {
    expect(
      validateWebVtt(vtt(`00:00.000 --> 00:01.000\n${text}`)),
    ).toMatchObject({ ok: false, code: 'disallowed_markup' });
  });

  it('rejects STYLE blocks (CSS injection)', () => {
    expect(
      validateWebVtt(
        vtt('STYLE\n::cue { color: red }\n\n00:00.000 --> 00:01.000\nhi'),
      ),
    ).toMatchObject({ ok: false, code: 'disallowed_markup' });
  });

  it('caps cue count and size', () => {
    const cue = '00:00.000 --> 00:01.000\nx\n\n';
    expect(validateWebVtt(vtt(cue.repeat(MAX_CAPTION_CUES + 1)))).toMatchObject(
      { ok: false, code: 'too_many_cues' },
    );
    expect(
      validateWebVtt('WEBVTT\n\n' + 'a'.repeat(MAX_CAPTION_BYTES)),
    ).toMatchObject({ ok: false, code: 'too_large' });
  });

  it('pre-checks file name, type and size', () => {
    expect(
      isCaptionFileCandidate({ name: 'a.vtt', type: 'text/vtt', size: 10 }),
    ).toEqual({ ok: true });
    expect(
      isCaptionFileCandidate({ name: 'a.vtt', type: '', size: 10 }),
    ).toEqual({ ok: true });
    expect(
      isCaptionFileCandidate({ name: 'a.srt', type: 'text/plain', size: 10 }),
    ).toEqual({ ok: false, code: 'bad_type' });
    expect(
      isCaptionFileCandidate({
        name: 'a.vtt',
        type: 'text/vtt',
        size: MAX_CAPTION_BYTES + 1,
      }),
    ).toEqual({ ok: false, code: 'too_large' });
  });
});
