const express = require('express');
const path = require('path');
const fs = require('fs');
const app = express();

const READY_TIMEOUT_MS = 500;

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function getDb() {
  try {
    // eslint-disable-next-line global-require
    return require('./db');
  } catch (err) {
    return null;
  }
}

function getRedis() {
  try {
    // eslint-disable-next-line global-require
    return require('./redis');
  } catch (err) {
    return null;
  }
}

async function checkDb() {
  const started = Date.now();
  const db = getDb();
  if (!db) {
    return { ok: false, latencyMs: Date.now() - started, error: 'db module unavailable' };
  }
  try {
    const handle = typeof db.getDb === 'function' ? db.getDb() : db;
    if (!handle || (typeof handle.open === 'boolean' && !handle.open)) {
      throw new Error('database handle is closed');
    }
    if (typeof handle.prepare === 'function') {
      const stmt = handle.prepare('SELECT 1 AS ok');
      if (stmt && typeof stmt.get === 'function') {
        await withTimeout(Promise.resolve(stmt.get()), READY_TIMEOUT_MS);
      }
    } else if (typeof db.query === 'function') {
      await withTimeout(Promise.resolve(db.query('SELECT 1')), READY_TIMEOUT_MS);
    } else {
      throw new Error('no query interface on database handle');
    }
    return { ok: true, latencyMs: Date.now() - started };
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - started, error: err.message };
  }
}

async function checkRedis() {
  const started = Date.now();
  const redis = getRedis();
  if (!redis) {
    return { ok: true, configured: false, latencyMs: Date.now() - started };
  }
  try {
    const client = typeof redis.getClient === 'function' ? redis.getClient() : redis;
    if (!client) {
      return { ok: true, configured: false, latencyMs: Date.now() - started };
    }
    if (typeof client.ping === 'function') {
      await withTimeout(Promise.resolve(client.ping()), READY_TIMEOUT_MS);
    } else if (typeof client.status === 'string' && client.status !== 'ready') {
      throw new Error(`redis status: ${client.status}`);
    }
    return { ok: true, configured: true, latencyMs: Date.now() - started };
  } catch (err) {
    return { ok: false, configured: true, latencyMs: Date.now() - started, error: err.message };
  }
}

async function checkMigrations() {
  const started = Date.now();
  const db = getDb();
  try {
    if (!db) {
      throw new Error('db module unavailable');
    }
    const handle = typeof db.getDb === 'function' ? db.getDb() : db;
    if (!handle || (typeof handle.open === 'boolean' && !handle.open)) {
      throw new Error('database handle is closed');
    }
    let version = null;
    if (typeof db.getMigrationVersion === 'function') {
      version = await withTimeout(Promise.resolve(db.getMigrationVersion()), READY_TIMEOUT_MS);
    } else if (typeof handle.prepare === 'function') {
      const stmt = handle.prepare('SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1');
      if (stmt && typeof stmt.get === 'function') {
        const row = await withTimeout(Promise.resolve(stmt.get()), READY_TIMEOUT_MS);
        version = row ? row.version : null;
      }
    }
    return { ok: true, version, latencyMs: Date.now() - started };
  } catch (err) {
    return { ok: false, version: null, latencyMs: Date.now() - started, error: err.message };
  }
}

function isServiceToken(req) {
  const expected = process.env.SERVICE_TOKEN;
  if (!expected) return false;
  const provided = req.headers['x-service-token'] || req.headers.authorization;
  if (!provided) return false;
  const token = String(provided).replace(/^Bearer\s+/i, '');
  return token === expected;
}

app.get('/health', (req, res) => res.json({ status: 'ok' }));

app.get('/ready', async (req, res) => {
  const [db, redis, migrations] = await Promise.all([
    checkDb(),
    checkRedis(),
    checkMigrations(),
  ]);

  const dbOk = db.ok;
  const redisOk = redis.ok;
  const migrationsOk = migrations.ok;

  let status = 'ok';
  if (!dbOk || !migrationsOk) {
    status = 'down';
  } else if (!redisOk) {
    status = 'degraded';
  }

  const detailed = isServiceToken(req);
  const checks = {
    db: detailed ? db : { ok: db.ok, latencyMs: db.latencyMs },
    redis: detailed ? redis : { ok: redis.ok, latencyMs: redis.latencyMs },
    migrations: detailed ? migrations : { ok: migrations.ok, version: migrations.version },
  };

  const code = status === 'ok' ? 200 : 503;
  res.status(code).json({ status, checks });
});

module.exports = app;
