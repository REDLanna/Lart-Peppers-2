'use strict';
// Carrega .env se existir (parser simples, sem dependência externa)
try {
  const fs = require('node:fs');
  const path = require('node:path');
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf-8').split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx === -1) continue;
      const key = trimmed.slice(0, idx).trim();
      let val = trimmed.slice(idx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) process.env[key] = val;
    }
  }
} catch { /* sem .env, segue com defaults */ }

const path = require('node:path');
const { createApp } = require('./lib/http');
const mp = require('./lib/mercadopago');

const PORT   = process.env.PORT || 3000;
const app    = createApp();
const PUBLIC = path.join(__dirname, 'public');

app.setStatic(PUBLIC);

app.use('/api/products', require('./routes/products'));
app.use('/api/orders',   require('./routes/orders'));
app.use('/api/admin',    require('./routes/admin'));

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    app: "L'Art Peppers",
    version: '1.1.0',
    mercadopago: mp.IS_CONFIGURED ? 'configurado' : 'modo simulado',
    time: new Date().toISOString(),
  });
});

const sendPage = page => (req, res) => res.sendFile(path.join(PUBLIC, page));
app.get('/',            sendPage('index.html'));
app.get('/checkout',    sendPage('checkout.html'));
app.get('/confirmacao', sendPage('confirmacao.html'));
app.get('/admin',       sendPage('admin.html'));

app.listen(PORT, () => {
  const c = s => `\x1b[36m${s}\x1b[0m`;
  console.log('');
  console.log("  \x1b[31m🌶️\x1b[0m  \x1b[1mL'Art Peppers\x1b[0m — Servidor iniciado");
  console.log('  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(`  🚀  Loja:   ${c(`http://localhost:${PORT}`)}`);
  console.log(`  🛡️   Admin:  ${c(`http://localhost:${PORT}/admin`)}`);
  console.log(`  🔧  API:    ${c(`http://localhost:${PORT}/api/health`)}`);
  console.log(`  💳  Mercado Pago: ${mp.IS_CONFIGURED ? '\x1b[32mconfigurado\x1b[0m' : '\x1b[33msimulado (defina MP_ACCESS_TOKEN no .env)\x1b[0m'}`);
  console.log('  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('');
});
