'use strict';
const http   = require('node:http');
const https  = require('node:https');
const fs     = require('node:fs');
const path   = require('node:path');
const url    = require('node:url');
const { sessionMiddleware } = require('./session');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.json': 'application/json',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg':  'image/svg+xml',
  '.ico':  'image/x-icon',
  '.woff': 'font/woff',
  '.woff2':'font/woff2',
  '.ttf':  'font/ttf',
};

// ─── ROUTER ──────────────────────────────────────────────────────────────
class Router {
  constructor() { this.routes = []; }

  _add(method, routePath, handlers) {
    const keys = [];
    const pattern = routePath
      .replace(/\//g, '\\/')
      .replace(/:([A-Za-z_]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; });
    const re = new RegExp(`^${pattern}\\/?$`);
    this.routes.push({ method, re, keys, handlers });
  }

  get(p, ...h)    { this._add('GET', p, h); }
  post(p, ...h)   { this._add('POST', p, h); }
  patch(p, ...h)  { this._add('PATCH', p, h); }
  put(p, ...h)    { this._add('PUT', p, h); }
  delete(p, ...h) { this._add('DELETE', p, h); }

  async handle(req, res) {
    const route = this.routes.find(
      r => r.method === req.method && r.re.test(req._pathname)
    );
    if (!route) return false;

    const match = req._pathname.match(route.re);
    req.params = {};
    route.keys.forEach((k, i) => {
      req.params[k] = decodeURIComponent(match[i + 1] || '');
    });

    let idx = 0;
    const next = async () => {
      const h = route.handlers[++idx];
      if (h) await h(req, res, next);
    };
    await route.handlers[0](req, res, next);
    return true;
  }
}

// ─── APP ─────────────────────────────────────────────────────────────────
class App {
  constructor() {
    this._mainRouter = new Router();
    this._subRouters = [];
    this._staticDir  = null;
  }

  use(prefix, router) {
    if (typeof prefix === 'string' && router instanceof Router) {
      this._subRouters.push({ prefix, router });
    }
  }

  setStatic(dir) { this._staticDir = dir; }

  get(p, ...h)    { this._mainRouter.get(p, ...h); }
  post(p, ...h)   { this._mainRouter.post(p, ...h); }
  patch(p, ...h)  { this._mainRouter.patch(p, ...h); }
  delete(p, ...h) { this._mainRouter.delete(p, ...h); }

  listen(port, cb) {
    const server = http.createServer((req, res) => this._dispatch(req, res));
    server.listen(port, cb);
    return server;
  }

  async _dispatch(req, res) {
    try {
      await this._handle(req, res);
    } catch (err) {
      console.error('\x1b[31m[ERRO]\x1b[0m', err.message);
      if (process.env.NODE_ENV !== 'production') console.error(err.stack);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Erro interno no servidor.' }));
      }
    }
  }

  async _handle(req, res) {
    const parsed  = url.parse(req.url || '/', true);
    req._pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    req.query     = parsed.query;
    req.body      = {};

    const isNewSession = sessionMiddleware(req);
    this._decorateRes(req, res, isNewSession);

    if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
      await this._parseBody(req);
    }

    if (this._staticDir && !req._pathname.startsWith('/api')) {
      const served = await this._serveStatic(req, res);
      if (served) return;
    }

    for (const { prefix, router } of this._subRouters) {
      if (req._pathname === prefix || req._pathname.startsWith(prefix + '/')) {
        const savedPath = req._pathname;
        req._pathname   = req._pathname.slice(prefix.length) || '/';
        const handled   = await router.handle(req, res);
        req._pathname   = savedPath;
        if (handled) return;
      }
    }

    const handled = await this._mainRouter.handle(req, res);
    if (!handled) {
      if (!req._pathname.startsWith('/api')) {
        res.sendFile(path.join(this._staticDir, 'index.html'));
      } else {
        res.json({ success: false, error: 'Rota não encontrada.' }, 404);
      }
    }
  }

  _decorateRes(req, res, isNewSession) {
    res.json = (obj, status = 200) => {
      if (res.headersSent) return;
      const body = JSON.stringify(obj);
      const headers = {
        'Content-Type':   'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'X-Content-Type-Options': 'nosniff',
      };
      if (isNewSession || res._setSessionCookie) {
        headers['Set-Cookie'] =
          `lart_sid=${req._sid}; HttpOnly; Path=/; Max-Age=86400; SameSite=Lax`;
      }
      res.writeHead(status, headers);
      res.end(body);
    };

    res.sendFile = (filePath) => {
      if (res.headersSent) return;
      fs.readFile(filePath, (err, data) => {
        if (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('Arquivo não encontrado.');
          return;
        }
        const ext  = path.extname(filePath).toLowerCase();
        const mime = MIME[ext] || 'application/octet-stream';
        res.writeHead(200, {
          'Content-Type':   mime,
          'Content-Length': data.length,
          'Cache-Control':  ext === '.html' ? 'no-cache' : 'public, max-age=3600',
        });
        res.end(data);
      });
    };

    res._setSessionCookie = false;
  }

  async _parseBody(req) {
    return new Promise((resolve) => {
      const chunks = [];
      let total = 0;
      req.on('data', chunk => {
        total += chunk.length;
        if (total > 2 * 1024 * 1024) { req.destroy(); return; }
        chunks.push(chunk);
      });
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf-8');
        const ct  = (req.headers['content-type'] || '').toLowerCase();
        try {
          if (ct.includes('application/json')) {
            req.body = JSON.parse(raw || '{}');
          } else if (ct.includes('application/x-www-form-urlencoded')) {
            req.body = Object.fromEntries(new url.URLSearchParams(raw));
          }
        } catch { req.body = {}; }
        resolve();
      });
      req.on('error', () => { req.body = {}; resolve(); });
    });
  }

  async _serveStatic(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;

    let filePath = path.join(this._staticDir, req._pathname);
    const resolvedStatic = path.resolve(this._staticDir);
    if (!path.resolve(filePath).startsWith(resolvedStatic)) return false;

    try {
      const stat = fs.statSync(filePath);
      if (stat.isDirectory()) {
        filePath = path.join(filePath, 'index.html');
        fs.statSync(filePath);
      }
    } catch { return false; }

    return new Promise((resolve) => {
      fs.readFile(filePath, (err, data) => {
        if (err) { resolve(false); return; }
        const ext  = path.extname(filePath).toLowerCase();
        const mime = MIME[ext] || 'application/octet-stream';
        res.writeHead(200, {
          'Content-Type':   mime,
          'Content-Length': data.length,
          'Cache-Control':  ext === '.html' ? 'no-cache' : 'public, max-age=3600',
        });
        res.end(data);
        resolve(true);
      });
    });
  }
}

// ─── HTTP CLIENT HELPER (para chamadas externas, ex: Mercado Pago) ───────
function httpsRequestJson({ method = 'GET', hostname, path: reqPath, headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const opts = {
      method,
      hostname,
      path: reqPath,
      headers: {
        'Content-Type': 'application/json',
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...headers,
      },
    };
    const req = https.request(opts, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(data); } catch { parsed = { raw: data }; }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('error', reject);
    req.setTimeout(15000, () => { req.destroy(new Error('Timeout na requisição externa.')); });
    if (payload) req.write(payload);
    req.end();
  });
}

function createApp()    { return new App(); }
function createRouter() { return new Router(); }

module.exports = { createApp, createRouter, httpsRequestJson };
