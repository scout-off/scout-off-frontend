import { readCaptions, withCaptions } from '@/lib/mediaCaptions';

const VIDEO = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi';
const VTT = 'bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku';

describe('caption metadata (#1811)', () => {
  it('legacy metadata without captions reads as empty and serializes unchanged', () => {
    const legacy = { name: 'Ada', media: [VIDEO] };
    expect(readCaptions(legacy)).toEqual({});
    expect(withCaptions(legacy, {})).toEqual(legacy);
    expect(JSON.stringify(withCaptions(legacy, {}))).toBe(
      JSON.stringify(legacy),
    );
  });

  it('round-trips valid tracks', () => {
    const meta = withCaptions(
      { name: 'Ada' },
      { [VIDEO]: [{ cid: VTT, lang: 'ha-NG', label: 'Hausa' }] },
    );
    expect(readCaptions(JSON.parse(JSON.stringify(meta)))).toEqual({
      [VIDEO]: [{ cid: VTT, lang: 'ha-NG', label: 'Hausa' }],
    });
  });

  it('drops malformed entries instead of failing the profile', () => {
    expect(
      readCaptions({
        captions: {
          [VIDEO]: [
            { cid: VTT, lang: 'en', label: 'English' },
            { cid: '../x', lang: 'en', label: 'x' },
            { cid: VTT, lang: '<script>', label: 'x' },
          ],
          'not a cid': [{ cid: VTT, lang: 'en', label: 'e' }],
        },
      }),
    ).toEqual({ [VIDEO]: [{ cid: VTT, lang: 'en', label: 'English' }] });
    expect(readCaptions({ captions: 'nope' })).toEqual({});
    expect(readCaptions(null)).toEqual({});
  });
});
