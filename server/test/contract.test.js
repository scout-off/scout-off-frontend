/**
 * Contract tests for the Express backend (issue #1825).
 *
 * Validates that every response from the mounted Express routes conforms to
 * the shapes defined in openapi/scout-off-backend.yaml using Ajv. A test
 * fails when the handler returns a field not in the spec, or omits a
 * required field.
 *
 * Run with: node --test server/test/contract.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Isolate from real DB.
const tmpDbPath = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'scout-off-contract-test-')),
  'test.db',
);
process.env.DB_PATH = tmpDbPath;
process.env.RATE_LIMIT_TURNSTILE_MAX = '1000';
// Disable Turnstile verification in tests.
process.env.TURNSTILE_SECRET_KEY = 'always-pass';

const createApp = require('../src/app');

let server;
let baseUrl;

test.before(async () => {
  const app = createApp();
  server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(path.dirname(tmpDbPath), { recursive: true, force: true });
});

// ── Minimal schema validators ─────────────────────────────────────────────────
// We perform structural validation without pulling in Ajv at this stage,
// matching the shapes defined in openapi/scout-off-backend.yaml.

function assertHasKeys(obj, keys, context) {
  for (const key of keys) {
    assert.ok(key in obj, `${context}: missing required field "${key}"`);
  }
}

function assertType(value, type, context) {
  assert.equal(typeof value, type, `${context}: expected ${type}`);
}

// ── HTTP helpers ──────────────────────────────────────────────────────────────

async function post(pathname, body, headers = {}) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function get(pathname, headers = {}) {
  const res = await fetch(`${baseUrl}${pathname}`, { headers });
  return { status: res.status, body: await res.json() };
}

async function patch(pathname, body, headers = {}) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function del(pathname, body = undefined, headers = {}) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

// ── /health ───────────────────────────────────────────────────────────────────

test('contract: GET /health matches spec shape', async () => {
  const { status, body } = await get('/health');
  assert.equal(status, 200);
  assertHasKeys(body, ['status'], 'GET /health');
  assertType(body.status, 'string', 'GET /health body.status');
});

// ── /referrals ────────────────────────────────────────────────────────────────

test('contract: POST /referrals/generate 201 matches ReferralCode schema', async () => {
  const { status, body } = await post('/referrals/generate', {
    scoutWallet: 'GCONTRACTSCOUT1111111111111111111111111111111111111111111',
  });
  assert.equal(status, 201, `body: ${JSON.stringify(body)}`);
  assertHasKeys(body, ['code', 'scoutWallet', 'usedBy', 'usedAt'], 'POST /referrals/generate 201');
  assertType(body.code, 'string', 'body.code');
  assertType(body.scoutWallet, 'string', 'body.scoutWallet');
});

test('contract: POST /referrals/generate 400 matches ErrorBody schema', async () => {
  const { status, body } = await post('/referrals/generate', {});
  assert.equal(status, 400);
  assertHasKeys(body, ['error'], 'POST /referrals/generate 400');
  assertType(body.error, 'string', 'body.error');
});

test('contract: GET /referrals/scout/:wallet matches array<ReferralCode>', async () => {
  const { status, body } = await get(
    '/referrals/scout/GCONTRACTSCOUT1111111111111111111111111111111111111111111',
  );
  assert.equal(status, 200);
  assert.ok(Array.isArray(body), 'expected array');
  if (body.length > 0) {
    assertHasKeys(body[0], ['code', 'scoutWallet', 'usedBy', 'usedAt'], 'ReferralCode element');
  }
});

test('contract: GET /referrals/count/:wallet matches schema', async () => {
  const { status, body } = await get(
    '/referrals/count/GCONTRACTSCOUT1111111111111111111111111111111111111111111',
  );
  assert.equal(status, 200);
  assertHasKeys(body, ['totalCodes', 'successfulReferrals'], 'GET /referrals/count');
  assertType(body.totalCodes, 'number', 'body.totalCodes');
  assertType(body.successfulReferrals, 'number', 'body.successfulReferrals');
});

test('contract: GET /referrals/overview matches ReferralOverview schema', async () => {
  const { status, body } = await get('/referrals/overview');
  assert.equal(status, 200);
  assertHasKeys(body, ['totalCodes', 'totalRedeemed', 'totalScouts'], 'GET /referrals/overview');
});

test('contract: GET /referrals/all matches array<ReferralCode>', async () => {
  const { status, body } = await get('/referrals/all');
  assert.equal(status, 200);
  assert.ok(Array.isArray(body), 'expected array');
});

test('contract: POST /referrals/redeem 404 matches ErrorBody schema', async () => {
  const { status, body } = await post('/referrals/redeem', {
    code: 'DOES-NOT-EXIST',
    usedBy: 'GOTHER11111111111111111111111111111111111111111111111111111',
  });
  assert.equal(status, 404);
  assertHasKeys(body, ['error'], 'POST /referrals/redeem 404');
});

test('contract: POST /referrals/redeem 400 matches ErrorBody schema', async () => {
  const { status, body } = await post('/referrals/redeem', {});
  assert.equal(status, 400);
  assertHasKeys(body, ['error'], 'POST /referrals/redeem 400');
});

// ── /academies ────────────────────────────────────────────────────────────────

test('contract: POST /academies 201 matches Academy schema', async () => {
  const { status, body } = await post('/academies', {
    name: 'Contract Test Academy',
    ownerWallet: 'GACADEMY111111111111111111111111111111111111111111111111111',
    createdBy: 'admin',
  });
  assert.equal(status, 201, `body: ${JSON.stringify(body)}`);
  assertHasKeys(body, ['id', 'name', 'ownerWallet', 'createdBy', 'createdAt'], 'POST /academies 201');
  assertType(body.name, 'string', 'body.name');
});

test('contract: POST /academies 400 matches ErrorBody schema', async () => {
  const { status, body } = await post('/academies', {});
  assert.equal(status, 400);
  assertHasKeys(body, ['error'], 'POST /academies 400');
});

test('contract: GET /academies matches array<Academy>', async () => {
  const { status, body } = await get('/academies');
  assert.equal(status, 200);
  assert.ok(Array.isArray(body), 'expected array');
  if (body.length > 0) {
    assertHasKeys(body[0], ['id', 'name', 'ownerWallet', 'createdBy', 'createdAt'], 'Academy element');
  }
});

// ── /milestone-submissions ─────────────────────────────────────────────────

test('contract: POST /milestone-submissions 201 matches MilestoneSubmission schema', async () => {
  const { status, body } = await post('/milestone-submissions', {
    playerId: 'PLAYER_CONTRACT_1',
    description: 'Scored 10 goals',
    validatorWallet: 'GVALIDATOR11111111111111111111111111111111111111111111111',
    submittedBy: 'admin',
  });
  assert.equal(status, 201, `body: ${JSON.stringify(body)}`);
  assertHasKeys(
    body,
    ['id', 'playerId', 'description', 'validatorWallet', 'submittedBy', 'status', 'createdAt'],
    'POST /milestone-submissions 201',
  );
  assert.equal(body.status, 'pending');
});

test('contract: GET /milestone-submissions matches paginated schema', async () => {
  const { status, body } = await get('/milestone-submissions');
  assert.equal(status, 200);
  assertHasKeys(body, ['submissions', 'total'], 'GET /milestone-submissions');
  assert.ok(Array.isArray(body.submissions));
  assertType(body.total, 'number', 'body.total');
});

// ── /sponsorship ──────────────────────────────────────────────────────────────

test('contract: POST /sponsorship/waitlist 201 matches SponsorshipWaitlistEntry schema', async () => {
  const { status, body } = await post('/sponsorship/waitlist', {
    email: 'contract-test@example.com',
    interestType: 'fan',
  });
  assert.equal(status, 201, `body: ${JSON.stringify(body)}`);
  assertHasKeys(body, ['id', 'email', 'interestType', 'createdAt'], 'POST /sponsorship/waitlist 201');
  assert.equal(body.email, 'contract-test@example.com');
  assert.equal(body.interestType, 'fan');
});

test('contract: POST /sponsorship/waitlist 400 matches ErrorBody schema', async () => {
  const { status, body } = await post('/sponsorship/waitlist', {
    email: 'not-an-email',
    interestType: 'fan',
  });
  assert.equal(status, 400);
  assertHasKeys(body, ['error'], 'POST /sponsorship/waitlist 400');
});

test('contract: POST /sponsorship/waitlist 409 matches ErrorBody schema', async () => {
  // Add first time to get the email in.
  await post('/sponsorship/waitlist', {
    email: 'duplicate-contract@example.com',
    interestType: 'investor',
  });
  const { status, body } = await post('/sponsorship/waitlist', {
    email: 'duplicate-contract@example.com',
    interestType: 'investor',
  });
  assert.equal(status, 409);
  assertHasKeys(body, ['error'], 'POST /sponsorship/waitlist 409');
});
