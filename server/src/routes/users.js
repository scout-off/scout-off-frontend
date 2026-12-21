const express = require('express');
const userDataService = require('../userDataService');
const { requireService } = require('../middleware/serviceAuth');

const router = express.Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

router.use(requireService);

// GET /users/me/export
router.get('/me/export', (req, res) => {
  res.json(userDataService.exportWalletData(req.wallet));
});

// DELETE /users/me
router.delete('/me', (req, res) => {
  const result = userDataService.deleteWalletData(req.wallet);
  req.log?.info('Deleted backend user data', result);
  res.json(result);
});

// GET /users/me/sponsorship-waitlist?email=... — caller has verified the email.
router.get('/me/sponsorship-waitlist', (req, res) => {
  const email = req.query.email;
  if (typeof email !== 'string' || !EMAIL_RE.test(email.trim())) {
    return res.status(400).json({ error: 'A valid email is required' });
  }
  res.json({ entry: userDataService.exportWaitlistEmail(email) });
});

// DELETE /users/me/sponsorship-waitlist — body { email }; caller has verified the email.
router.delete('/me/sponsorship-waitlist', (req, res) => {
  const email = req.body?.email;
  if (typeof email !== 'string' || !EMAIL_RE.test(email.trim())) {
    return res.status(400).json({ error: 'A valid email is required' });
  }
  res.json({ removed: userDataService.deleteWaitlistEmail(email) });
});

module.exports = router;
