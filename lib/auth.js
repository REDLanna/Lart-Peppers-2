'use strict';
const crypto = require('node:crypto');

function hashPassword(p) {
  const s = crypto.randomBytes(16).toString('hex');
  const h = crypto.createHmac('sha256', s).update(p).digest('hex');
  return `${s}:${h}`;
}

function comparePassword(p, stored) {
  try {
    const [s, h] = stored.split(':');
    const c = crypto.createHmac('sha256', s).update(p).digest('hex');
    return crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(c, 'hex'));
  } catch { return false; }
}

module.exports = { hashPassword, comparePassword };
