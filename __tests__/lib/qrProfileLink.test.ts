import {
  parsePlayerProfileQr,
  isQrScanningSupported,
} from '@/lib/qrProfileLink';

const ORIGIN = 'https://scout-off.example';
const PLAYER_ID = `G${'A'.repeat(55)}`;

describe('parsePlayerProfileQr', () => {
  it('accepts a valid player-profile deep link', () => {
    const result = parsePlayerProfileQr(
      `${ORIGIN}/en/player/${PLAYER_ID}`,
      ORIGIN,
    );
    expect(result).toEqual({
      locale: 'en',
      playerId: PLAYER_ID,
      path: `/en/player/${PLAYER_ID}`,
    });
  });

  it('accepts every supported locale', () => {
    for (const locale of ['en', 'fr', 'sw']) {
      expect(
        parsePlayerProfileQr(`${ORIGIN}/${locale}/player/${PLAYER_ID}`, ORIGIN),
      ).not.toBeNull();
    }
  });

  it('tolerates surrounding whitespace', () => {
    expect(
      parsePlayerProfileQr(`  ${ORIGIN}/en/player/${PLAYER_ID}\n`, ORIGIN),
    ).not.toBeNull();
  });

  it('rejects unrelated QR content', () => {
    expect(parsePlayerProfileQr('https://example.com', ORIGIN)).toBeNull();
    expect(parsePlayerProfileQr('just some text', ORIGIN)).toBeNull();
    expect(parsePlayerProfileQr('', ORIGIN)).toBeNull();
  });

  it('rejects links pointing at another origin', () => {
    expect(
      parsePlayerProfileQr(
        `https://evil.example/en/player/${PLAYER_ID}`,
        ORIGIN,
      ),
    ).toBeNull();
  });

  it('rejects non-http(s) schemes', () => {
    expect(
      parsePlayerProfileQr(`javascript:alert(1)//en/player/${PLAYER_ID}`, ORIGIN),
    ).toBeNull();
  });

  it('rejects non-player ScoutOff pages', () => {
    expect(parsePlayerProfileQr(`${ORIGIN}/en/scout`, ORIGIN)).toBeNull();
    expect(parsePlayerProfileQr(`${ORIGIN}/en/player`, ORIGIN)).toBeNull();
    expect(
      parsePlayerProfileQr(`${ORIGIN}/en/player/${PLAYER_ID}/extra`, ORIGIN),
    ).toBeNull();
  });

  it('rejects malformed player ids', () => {
    expect(parsePlayerProfileQr(`${ORIGIN}/en/player/not-a-wallet`, ORIGIN)).toBeNull();
    expect(parsePlayerProfileQr(`${ORIGIN}/en/player/G123`, ORIGIN)).toBeNull();
    expect(
      parsePlayerProfileQr(`${ORIGIN}/en/player/${'A'.repeat(56)}`, ORIGIN),
    ).toBeNull();
  });

  it('rejects unknown locales', () => {
    expect(
      parsePlayerProfileQr(`${ORIGIN}/xx/player/${PLAYER_ID}`, ORIGIN),
    ).toBeNull();
  });
});

describe('isQrScanningSupported', () => {
  const original = { ...window.navigator };

  afterEach(() => {
    Object.defineProperty(window.navigator, 'mediaDevices', {
      value: original.mediaDevices,
      configurable: true,
    });
    delete (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector;
  });

  it('is false when the browser lacks camera or BarcodeDetector support', () => {
    Object.defineProperty(window.navigator, 'mediaDevices', {
      value: undefined,
      configurable: true,
    });
    expect(isQrScanningSupported()).toBe(false);
  });

  it('is true when both camera and BarcodeDetector are available', () => {
    Object.defineProperty(window.navigator, 'mediaDevices', {
      value: { getUserMedia: jest.fn() },
      configurable: true,
    });
    (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector =
      function BarcodeDetector() {};
    expect(isQrScanningSupported()).toBe(true);
  });
});
