import { collectStrings, findMojibake } from '../../scripts/check-hardcoded-strings';
import fs from 'fs';
import os from 'os';
import path from 'path';

function writeFixture(name: string, content: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hardcoded-strings-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, content, 'utf8');
  return file;
}

describe('check-hardcoded-strings', () => {
  it('ignores TypeScript generic type parameters', () => {
    const file = writeFixture(
      'Input.tsx',
      `type FieldProps<T> = { value: T };
export function Input<T>(props: FieldProps<T>) { return <input />; }
`
    );
    expect(collectStrings(file)).toEqual([]);
  });

  it('ignores generic arrow function params and return types', () => {
    const file = writeFixture(
      'Grid.tsx',
      `const f = <T,>(items: T[], columns: number): T[][] => [];
const g = <T,>(props: { items: T[] }) => null;
`
    );
    expect(collectStrings(file)).toEqual([]);
  });

  it('ignores JSX comments', () => {
    const file = writeFixture(
      'Timeline.tsx',
      `export function Timeline() { return <div>{/* some comment text */}</div>; }
`
    );
    expect(collectStrings(file)).toEqual([]);
  });

  it('ignores line comments', () => {
    const file = writeFixture(
      'Layout.tsx',
      `// this is a comment
export function Layout() { return <div />; }
`
    );
    expect(collectStrings(file)).toEqual([]);
  });

  it('ignores placeholder on Image components', () => {
    const file = writeFixture(
      'Gallery.tsx',
      `import Image from 'next/image';
export function Gallery() { return <Image src="/a.png" placeholder="blur" alt="" />; }
`
    );
    expect(collectStrings(file)).toEqual([]);
  });

  it('reports true positives in JSX text and known attributes', () => {
    const file = writeFixture(
      'Card.tsx',
      `export function Card() {
  return (
    <div title="Hello" aria-label="Close">
      Welcome back
    </div>
  );
}
`
    );
    const results = collectStrings(file);
    expect(results.map((r) => r.text)).toEqual(
      expect.arrayContaining(['Hello', 'Close', 'Welcome back'])
    );
    expect(results).toHaveLength(3);
  });
});

describe('findMojibake', () => {
  it('flags the common mojibake markers', () => {
    const file = writeFixture(
      'Player.tsx',
      `export function Player() { return <p>Loading\u0393\u00c7\u00aa</p>; }
`
    );
    const hits = findMojibake(file);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].marker).toBe('\u0393\u00c7');
  });

  it('flags CP1252 mojibake markers in JSON messages', () => {
    const file = writeFixture(
      'en.json',
      `{ "loading": "Loading\u00e2\u20ac\u00a6" }
`
    );
    const hits = findMojibake(file);
    expect(hits.map((h) => h.marker)).toContain('\u00e2\u20ac');
  });

  it('flags double-encoded accented characters', () => {
    const file = writeFixture(
      'fr.json',
      `{ "greeting": "Caf\u00c3\u00a9" }
`
    );
    const hits = findMojibake(file);
    expect(hits.map((h) => h.marker)).toContain('\u00c3\u00a9');
  });

  it('returns no hits for clean UTF-8 content', () => {
    const file = writeFixture(
      'Clean.tsx',
      `export function Clean() { return <p>Loading\u2026</p>; }
`
    );
    expect(findMojibake(file)).toEqual([]);
  });
});
