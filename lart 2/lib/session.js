'use strict';
const crypto = require('node:crypto');

const store = new Map();

setInterval(() => {
  const now = Date.now();
  for (const [sid, sess] of store) {
    if (sess.__expires && sess.__expires < now) store.delete(sid);
  }
}, 10 * 60 * 1000).unref?.();

function genSid() {
  return crypto.randomBytes(28).toString('hex');
}

function parseCookies(cookieHeader = '') {
  const cookies = {};
  cookieHeader.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx === -1) return;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) cookies[k] = decodeURIComponent(v);
  });
  return cookies;
}

function sessionMiddleware(req) {
  const cookies = parseCookies(req.headers.cookie);
  const sid = cookies['lart_sid'];
  let isNew = false;

  if (sid && store.has(sid)) {
    req.session = store.get(sid);
    req._sid = sid;
  } else {
    req._sid = genSid();
    req.session = { __expires: Date.now() + 24 * 60 * 60 * 1000 };
    store.set(req._sid, req.session);
    isNew = true;
  }

  req.session.save = () => {
    req.session.__expires = Date.now() + 24 * 60 * 60 * 1000;
    store.set(req._sid, req.session);
  };
  req.session.destroy = () => {
    store.delete(req._sid);
    req.session = {};
  };

  return isNew;
}

module.exports = { sessionMiddleware };
