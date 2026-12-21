const crypto = require('crypto');

// Stellar StrKey ed25519 public key: 'G' + 55 base32 chars (A-Z, 2-7).
const STELLAR_PUBLIC_KEY_RE = /^G[A-Z2-7]{55}$/;

/**
 * Service-credential auth (issue #1352, hardened in #1853). Until the backend
 * has its own user auth, only the Next server may call these routes: it sends
 * `Authorization: Bearer $BACKEND_SERVICE_TOKEN` plus the wallet it has
 * already verified from the session cookie in `X-Wallet`.
 */
function requireService(req, res, next) {
  const expected = process.env.BACKEND_SERVICE_TOKEN;
  if (!expected) {
    return res.status(503).json({ error: 'Service auth is not configured' });
  }

  const header = req.get('authorization') ?? '';
  const match = /^\s*bearer\s+(\S+)\s*$/i.exec(header);
  if (!match) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const given = match[1];
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const rawWallet = req.get('x-wallet');
  if (!rawWallet) {
    return res.status(400).json({ error: 'X-Wallet header is required' });
  }
  const wallet = rawWallet.trim().toUpperCase();
  if (!STELLAR_PUBLIC_KEY_RE.test(wallet)) {
    return res.status(400).json({ error: 'X-Wallet header must be a valid Stellar public key' });
  }
  req.wallet = wallet;
  next();
}

module.exports = { requireService, STELLAR_PUBLIC_KEY_RE };
