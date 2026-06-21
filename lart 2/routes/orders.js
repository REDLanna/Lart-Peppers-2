'use strict';
const { createRouter } = require('../lib/http');
const db   = require('../lib/sqlite');
const crypto = require('node:crypto');
const mp   = require('../lib/mercadopago');
const router = createRouter();

function genOrderNumber() {
  return 'LP-' + Date.now().toString().slice(-8).toUpperCase();
}
function genTxId() {
  return 'TX-' + crypto.randomBytes(6).toString('hex').toUpperCase();
}

// ── GET /api/orders/config — expõe a Public Key do MP para o frontend ─────
router.get('/config', (req, res) => {
  res.json({
    success: true,
    mp_configured: mp.IS_CONFIGURED,
    mp_public_key: process.env.MP_PUBLIC_KEY || null,
  });
});

// ── POST /api/orders — cria pedido + processa pagamento ───────────────────
router.post('/', async (req, res) => {
  const { customer, address, items, payment, shipping = 0, notes = '' } = req.body;

  // ── Validações básicas ───────────────────────────────────────────────
  if (!customer?.name || !customer?.email)
    return res.json({ success: false, error: 'Dados do cliente incompletos.' }, 400);
  if (!items || !items.length)
    return res.json({ success: false, error: 'Carrinho vazio.' }, 400);
  if (!payment?.method)
    return res.json({ success: false, error: 'Forma de pagamento não informada.' }, 400);

  const isCardPayment = payment.method === 'credit' || payment.method === 'debit';
  const isPixPayment  = payment.method === 'pix';

  if (isCardPayment && mp.IS_CONFIGURED && !payment.mp_token) {
    return res.json({
      success: false,
      error: 'Token do cartão ausente. O cartão precisa ser tokenizado no navegador antes do envio.',
    }, 400);
  }

  let enriched = [];
  let orderId;

  try {
    // ── Recalcula valores no servidor (nunca confiar no preço do frontend) ──
    let subtotal = 0;
    for (const item of items) {
      const product = db.get('SELECT * FROM products WHERE id = ? AND active = 1', [item.product_id]);
      if (!product)
        return res.json({ success: false, error: `Produto ID ${item.product_id} não encontrado.` }, 400);
      if (product.stock < item.quantity)
        return res.json({ success: false, error: `Estoque insuficiente para "${product.name}".` }, 400);
      const lineTotal = product.price * item.quantity;
      subtotal += lineTotal;
      enriched.push({ ...item, product, lineTotal });
    }

    const total = Math.round((subtotal + parseFloat(shipping || 0)) * 100) / 100;
    const orderNumber = genOrderNumber();

    // ── 1) Grava o pedido no banco com status "pendente" ────────────────
    const created = db.transaction(() => {
      let customerId;
      const existing = db.get('SELECT id FROM customers WHERE email = ?', [customer.email]);
      if (existing) {
        customerId = existing.id;
        db.run('UPDATE customers SET name=?, phone=COALESCE(?,phone) WHERE id=?',
          [customer.name, customer.phone || null, customerId]);
      } else {
        const ins = db.run(
          'INSERT INTO customers (name,email,phone,cpf) VALUES (?,?,?,?)',
          [customer.name, customer.email, customer.phone || null, customer.cpf || null]
        );
        customerId = ins.lastInsertRowid;
      }

      if (address?.cep) {
        db.run(
          'INSERT INTO addresses (customer_id,cep,street,number,complement,district,city,state) VALUES (?,?,?,?,?,?,?,?)',
          [customerId, address.cep, address.street, address.number,
           address.complement || null, address.district, address.city, address.state]
        );
      }

      const ord = db.run(`
        INSERT INTO orders (
          order_number,customer_id,customer_name,customer_email,customer_phone,customer_cpf,
          address_cep,address_street,address_number,address_complement,
          address_district,address_city,address_state,
          subtotal,shipping,total,payment_method,order_status,payment_status,notes
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [orderNumber, customerId, customer.name, customer.email,
         customer.phone||null, customer.cpf||null,
         address?.cep||null, address?.street||null, address?.number||null, address?.complement||null,
         address?.district||null, address?.city||null, address?.state||null,
         subtotal, shipping, total, payment.method, 'received', 'pending', notes]
      );
      const newOrderRowId = ord.lastInsertRowid;

      for (const item of enriched) {
        db.run(
          'INSERT INTO order_items (order_id,product_id,product_name,volume_ml,quantity,unit_price,total_price) VALUES (?,?,?,?,?,?,?)',
          [newOrderRowId, item.product_id, item.product.name, item.product.volume_ml,
           item.quantity, item.product.price, item.lineTotal]
        );
        db.run('UPDATE products SET stock = stock - ? WHERE id = ?', [item.quantity, item.product_id]);
      }

      return { orderId: newOrderRowId, orderNumber };
    });

    const { orderId: newOrderId, orderNumber: createdOrderNumber } = created;
    orderId = newOrderId;

    // ── 2) Processa o pagamento ──────────────────────────────────────────
    let paymentResult;
    let pixData = null;

    if (!mp.IS_CONFIGURED) {
      // Modo simulado — sem MP_ACCESS_TOKEN configurado no .env
      const txId = genTxId();
      const simulatedStatus = isPixPayment ? 'pending' : 'approved';
      const simulatedOrderStatus = isPixPayment ? 'awaiting_payment' : 'confirmed';

      db.run(
        `INSERT INTO payments (order_id,method,card_last4,card_brand,cardholder_name,installments,amount,status,transaction_id)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        [orderId, payment.method, payment.card_last4||null, payment.card_brand||null,
         payment.cardholder_name||null, payment.installments||1, total, simulatedStatus, txId]
      );
      db.run('UPDATE orders SET order_status=?, payment_status=? WHERE id=?',
        [simulatedOrderStatus, simulatedStatus, orderId]);

      return res.json({
        success: true,
        order_number: orderNumber,
        order_id: orderId,
        transaction_id: txId,
        payment_status: simulatedStatus,
        order_status: simulatedOrderStatus,
        total,
        simulated: true,
        message: isPixPayment
          ? 'Pedido registrado (modo simulado — configure MP_ACCESS_TOKEN para pagamentos reais).'
          : 'Pedido confirmado (modo simulado — configure MP_ACCESS_TOKEN para pagamentos reais).',
      });
    }

    // ── Mercado Pago REAL configurado ────────────────────────────────────
    const payerInfo = {
      email: customer.email,
      firstName: customer.name?.split(' ')[0],
      lastName: customer.name?.split(' ').slice(1).join(' '),
      cpf: customer.cpf,
    };

    try {
      if (isPixPayment) {
        paymentResult = await mp.createPixPayment({
          transactionAmount: total,
          description: `Pedido ${orderNumber} - L'Art Peppers`,
          payer: payerInfo,
          externalReference: orderNumber,
        });
        pixData = paymentResult.pix;
      } else {
        paymentResult = await mp.createCardPayment({
          token: payment.mp_token,
          transactionAmount: total,
          description: `Pedido ${orderNumber} - L'Art Peppers`,
          installments: payment.installments || 1,
          paymentMethodId: payment.mp_payment_method_id,
          issuerId: payment.mp_issuer_id,
          payer: payerInfo,
          externalReference: orderNumber,
        });
      }
    } catch (mpErr) {
      // A chamada ao Mercado Pago falhou (rede, credenciais, cartão recusado pela
      // própria API antes de gerar payment, etc). O pedido já existe no banco e o
      // estoque já foi debitado — precisamos desfazer os dois para não vazar estoque.
      db.run("UPDATE orders SET order_status='cancelled', payment_status='failed' WHERE id=?", [orderId]);
      for (const item of enriched) {
        db.run('UPDATE products SET stock = stock + ? WHERE id = ?', [item.quantity, item.product_id]);
      }
      db.run(
        `INSERT INTO payments (order_id,method,amount,status,transaction_id) VALUES (?,?,?,?,?)`,
        [orderId, payment.method, total, 'failed', genTxId()]
      );

      console.error('Pagamento Mercado Pago falhou, estoque revertido:', mpErr.message);

      const code = mpErr instanceof mp.MPError ? mpErr.code : 'PAYMENT_ERROR';
      return res.json({
        success: false,
        order_number: orderNumber,
        order_id: orderId,
        error: mpErr instanceof mp.MPError
          ? mpErr.message
          : 'Não foi possível processar o pagamento. Tente novamente.',
        code,
      }, code === 'NOT_CONFIGURED' ? 503 : 402);
    }

    const orderStatus = paymentResult.internalStatus === 'approved' ? 'confirmed'
      : paymentResult.internalStatus === 'failed' ? 'cancelled'
      : 'awaiting_payment';

    db.run(
      `INSERT INTO payments (
         order_id, method, card_last4, card_brand, cardholder_name, installments, amount, status,
         transaction_id, mp_payment_id, mp_status, mp_status_detail,
         pix_qr_code, pix_qr_base64, pix_ticket_url
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [orderId, payment.method,
       paymentResult.cardLast4, paymentResult.cardBrand, payment.cardholder_name || null,
       paymentResult.installments || payment.installments || 1, total,
       paymentResult.internalStatus, String(paymentResult.id),
       String(paymentResult.id), paymentResult.status, paymentResult.statusDetail,
       pixData?.qrCode || null, pixData?.qrCodeBase64 || null, pixData?.ticketUrl || null]
    );

    db.run('UPDATE orders SET order_status=?, payment_status=? WHERE id=?',
      [orderStatus, paymentResult.internalStatus, orderId]);

    // Se o pagamento falhou, devolve o estoque
    if (paymentResult.internalStatus === 'failed') {
      for (const item of enriched) {
        db.run('UPDATE products SET stock = stock + ? WHERE id = ?', [item.quantity, item.product_id]);
      }
    }

    const response = {
      success: paymentResult.internalStatus !== 'failed',
      order_number: orderNumber,
      order_id: orderId,
      transaction_id: String(paymentResult.id),
      payment_status: paymentResult.internalStatus,
      payment_status_detail: paymentResult.statusDetail,
      order_status: orderStatus,
      total,
      message:
        paymentResult.internalStatus === 'approved' ? 'Pagamento aprovado! Pedido confirmado.' :
        paymentResult.internalStatus === 'failed'   ? 'Pagamento recusado. Tente outro cartão.' :
        isPixPayment ? 'PIX gerado! Escaneie o QR Code ou copie o código para pagar.' :
        'Pagamento em análise.',
    };

    if (pixData) {
      response.pix = pixData;
    }

    return res.json(response, paymentResult.internalStatus === 'failed' ? 402 : 200);

  } catch (e) {
    console.error('Erro ao processar pedido:', e.message);

    // Defesa extra: se o pedido já tinha sido criado e algo inesperado
    // escapou do tratamento específico do pagamento, desfaz o estoque também aqui.
    try {
      if (orderId) {
        const stillPending = db.get('SELECT order_status FROM orders WHERE id=?', [orderId]);
        if (stillPending && stillPending.order_status === 'received') {
          db.run("UPDATE orders SET order_status='cancelled', payment_status='failed' WHERE id=?", [orderId]);
          for (const item of enriched) {
            db.run('UPDATE products SET stock = stock + ? WHERE id = ?', [item.quantity, item.product_id]);
          }
        }
      }
    } catch { /* não deixa o rollback defensivo derrubar a resposta de erro */ }

    if (e instanceof mp.MPError) {
      return res.json({ success: false, error: e.message, code: e.code }, e.code === 'NOT_CONFIGURED' ? 503 : 402);
    }
    return res.json({ success: false, error: 'Erro ao processar pedido. Tente novamente.' }, 500);
  }
});

// ── GET /api/orders/status/:paymentId — consulta status atualizado no MP ──
router.get('/status/:paymentId', async (req, res) => {
  try {
    if (!mp.IS_CONFIGURED) {
      return res.json({ success: false, error: 'Mercado Pago não configurado.' }, 503);
    }
    const result = await mp.getPayment(req.params.paymentId);

    // Atualiza o status local se mudou
    const orderStatus = result.internalStatus === 'approved' ? 'confirmed'
      : result.internalStatus === 'failed' ? 'cancelled' : 'awaiting_payment';

    db.run('UPDATE payments SET status=?, mp_status=?, mp_status_detail=? WHERE mp_payment_id=?',
      [result.internalStatus, result.status, result.statusDetail, String(result.id)]);

    const payRow = db.get('SELECT order_id FROM payments WHERE mp_payment_id=?', [String(result.id)]);
    if (payRow) {
      db.run('UPDATE orders SET order_status=?, payment_status=? WHERE id=?',
        [orderStatus, result.internalStatus, payRow.order_id]);
    }

    res.json({ success: true, payment_status: result.internalStatus, status_detail: result.statusDetail });
  } catch (e) {
    const status = (e instanceof mp.MPError && e.code === 'NOT_FOUND') ? 404 : 500;
    res.json({ success: false, error: e.message }, status);
  }
});

// ── POST /api/orders/webhook — recebe notificações do Mercado Pago ────────
router.post('/webhook', async (req, res) => {
  // Responde rápido (MP exige resposta em poucos segundos)
  res.json({ received: true });

  try {
    if (!mp.IS_CONFIGURED) return;
    const paymentId = req.body?.data?.id || req.query?.['data.id'];
    if (!paymentId) return;

    const result = await mp.getPayment(paymentId);
    const orderStatus = result.internalStatus === 'approved' ? 'confirmed'
      : result.internalStatus === 'failed' ? 'cancelled' : 'awaiting_payment';

    db.run('UPDATE payments SET status=?, mp_status=?, mp_status_detail=? WHERE mp_payment_id=?',
      [result.internalStatus, result.status, result.statusDetail, String(result.id)]);

    const payRow = db.get('SELECT order_id FROM payments WHERE mp_payment_id=?', [String(result.id)]);
    if (payRow) {
      db.run('UPDATE orders SET order_status=?, payment_status=? WHERE id=?',
        [orderStatus, result.internalStatus, payRow.order_id]);
      console.log(`  🔔  Webhook MP: pedido atualizado para "${result.internalStatus}"`);
    }
  } catch (e) {
    console.error('Erro no webhook do Mercado Pago:', e.message);
  }
});

// ── GET /api/orders/:number — consulta pedido por número ──────────────────
router.get('/:number', (req, res) => {
  try {
    const order = db.get('SELECT * FROM orders WHERE order_number = ?', [req.params.number]);
    if (!order) return res.json({ success: false, error: 'Pedido não encontrado.' }, 404);
    const items   = db.all('SELECT * FROM order_items WHERE order_id = ?', [order.id]);
    const payment = db.get('SELECT * FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1', [order.id]);
    res.json({ success: true, order, items, payment });
  } catch (e) {
    res.json({ success: false, error: e.message }, 500);
  }
});

module.exports = router;
