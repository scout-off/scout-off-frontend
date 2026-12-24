const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const scriptPath = path.join(__dirname, '../../scripts/validate-env.js');
const examplePath = path.join(__dirname, '../../.env.example');

describe('validate-env.js', () => {
  let originalExampleContent;

  beforeEach(() => {
    originalExampleContent = fs.readFileSync(examplePath, 'utf8');
  });

  afterEach(() => {
    fs.writeFileSync(examplePath, originalExampleContent);
  });

  it('exits with code 0 when all used env vars are declared in .env.example', () => {
    const result = spawnSync('node', [scriptPath], {
      encoding: 'utf8',
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('All');
    expect(result.stdout).toContain('match source and .env.example');
  });

  it('exits with code 1 and prints missing variables when some used vars are not declared', () => {
    // Write the fixture outside the repo and pass it via --extra, so a
    // parallel test scanning the source tree never sees it.
    const testFilePath = path.join(
      fs.mkdtempSync(path.join(require('os').tmpdir(), 'validate-env-')),
      'temp-test-file.ts',
    );
    fs.writeFileSync(testFilePath, 'process.env.TEST_MISSING_VAR=value;');

    try {
      const result = spawnSync('node', [scriptPath, '--extra', testFilePath], {
        encoding: 'utf8',
      });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Missing from lib/envManifest.json');
      expect(result.stderr).toContain('TEST_MISSING_VAR');
    } finally {
      fs.unlinkSync(testFilePath);
    }
  });

  describe('pinningWarnings', () => {
    const {
      pinningWarnings,
      PINNING_PROVIDER_VARS,
    } = require('../../scripts/validate-env.js');

    it('is quiet when every listed provider is configured', () => {
      expect(
        pinningWarnings({
          PINNING_PROVIDERS: 'pinata, kubo',
          PINATA_API_KEY: 'k',
          PINATA_SECRET: 's',
          KUBO_API_URL: 'http://127.0.0.1:5001',
        }),
      ).toEqual([]);
    });

    it('names missing variables and unknown providers', () => {
      expect(pinningWarnings({ PINNING_PROVIDERS: 'kubo,pinatta' })).toEqual([
        expect.stringContaining('KUBO_API_URL not set'),
        expect.stringContaining('unknown provider "pinatta"'),
      ]);
    });

    it('knows the same providers and variables as lib/pinning', () => {
      const { pinataProvider } = require('@/lib/pinning/pinataProvider');
      const { kuboProvider } = require('@/lib/pinning/kuboProvider');
      const saved = process.env;
      process.env = {};
      try {
        expect(PINNING_PROVIDER_VARS).toEqual({
          pinata: pinataProvider.missingEnvVars(),
          kubo: kuboProvider.missingEnvVars(),
        });
      } finally {
        process.env = saved;
      }
    });
  });
});
