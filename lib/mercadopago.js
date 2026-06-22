'use strict';
// lib/mercadopago.js — Integração com a API do Mercado Pago (REST direta, sem SDK)
//
// Documentação oficial: https://www.mercadopago.com.br/developers/pt/docs
//
// Esta integração usa o endpoint /v1/payments para criar pagamentos com:
//   - Cartão de crédito/débito (token gerado no FRONTEND com o Card Form do MP)
//   - PIX (gera QR Code + código copia-e-cola)
//
// IMPORTANTE: o Access Token NUNCA deve ficar no frontend. Ele vive só aqui no backend.
// Configure em .env:
//   MP_ACCESS_TOKEN=APP_USR-TEST-5119964873169713-062114-f01e92a2f96a3478e199dea52f2b5340-360426059   (token de PRODUÇÃO ou TESTE)
//   MP_PUBLIC_KEY=TEST-43507eda-3c9e-49b6-892d-6792550ec955     (chave pública, vai pro frontend)

const { httpsRequestJson } = require('./http');
const crypto = require('node:crypto');

const MP_HOST = 'api.mercadopago.com';
const ACCESS_TOKEN = process.env.MP_ACCESS_TOKEN || '';
const IS_CONFIGURED = !!ACCESS_TOKEN;

function assertConfigured() {
  if (!IS_CONFIGURED) {
    throw new MPError(
      'Mercado Pago não configurado. Defina MP_ACCESS_TOKEN no arquivo .env.',
      'NOT_CONFIGURED'
    );
  }
}

class MPError extends Error {
  constructor(message, code, details) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

function genIdempotencyKey() {
  return crypto.randomBytes(16).toString('hex');
}

/**
 * Cria um pagamento com CARTÃO (crédito ou débito).
 * Espera um `token` gerado no frontend pelo SDK público do Mercado Pago
 * (https://sdk.mercadopago.com/js/v2 — Card Form), NUNCA o número do cartão puro.
 */
async function createCardPayment({
  token, transactionAmount, description, installments = 1,
  paymentMethodId, issuerId, payer, externalReference,
}) {
  assertConfigured();

  if (!token) {
    throw new MPError('Token do cartão ausente. Gere o token no frontend antes de enviar.', 'MISSING_TOKEN');
  }

  const body = {
    transaction_amount: Number(transactionAmount),
    token,
    description,
    installments: Number(installments) || 1,
    payment_method_id: paymentMethodId,
    issuer_id: issuerId || undefined,
    payer: {
      email: payer.email,
      first_name: payer.firstName || undefined,
      last_name: payer.lastName || undefined,
      identification: payer.cpf
        ? { type: 'CPF', number: String(payer.cpf).replace(/\D/g, '') }
        : undefined,
    },
    external_reference: externalReference,
    statement_descriptor: "LART PEPPERS",
    notification_url: process.env.MP_WEBHOOK_URL || undefined,
  };

  const res = await httpsRequestJson({
    method: 'POST',
    hostname: MP_HOST,
    path: '/v1/payments',
    headers: {
      Authorization: `Bearer ${ACCESS_TOKEN}`,
      'X-Idempotency-Key': genIdempotencyKey(),
    },
    body,
  });

  if (res.status >= 400) {
    throw new MPError(
      res.body?.message || 'Pagamento rejeitado pelo Mercado Pago.',
      res.body?.cause?.[0]?.code || 'PAYMENT_REJECTED',
      res.body
    );
  }

  return normalizePaymentResponse(res.body);
}

/**
 * Cria um pagamento PIX. Retorna QR Code (base64) + código copia-e-cola.
 */
async function createPixPayment({ transactionAmount, description, payer, externalReference }) {
  assertConfigured();

  const body = {
    transaction_amount: Number(transactionAmount),
    description,
    payment_method_id: 'pix',
    payer: {
      email: payer.email,
      first_name: payer.firstName || undefined,
      last_name: payer.lastName || undefined,
      identification: payer.cpf
        ? { type: 'CPF', number: String(payer.cpf).replace(/\D/g, '') }
        : undefined,
    },
    external_reference: externalReference,
    notification_url: process.env.MP_WEBHOOK_URL || undefined,
  };

  const res = await httpsRequestJson({
    method: 'POST',
    hostname: MP_HOST,
    path: '/v1/payments',
    headers: {
      Authorization: `Bearer ${ACCESS_TOKEN}`,
      'X-Idempotency-Key': genIdempotencyKey(),
    },
    body,
  });

  if (res.status >= 400) {
    throw new MPError(
      res.body?.message || 'Não foi possível gerar o PIX.',
      res.body?.cause?.[0]?.code || 'PIX_FAILED',
      res.body
    );
  }

  const normalized = normalizePaymentResponse(res.body);
  const txData = res.body?.point_of_interaction?.transaction_data;
  normalized.pix = {
    qrCodeBase64: txData?.qr_code_base64 || null,
    qrCode:       txData?.qr_code || null,        // código "copia e cola"
    ticketUrl:    txData?.ticket_url || null,
  };
  return normalized;
}

/** Consulta o status atual de um pagamento pelo ID do Mercado Pago. */
async function getPayment(paymentId) {
  assertConfigured();
  const res = await httpsRequestJson({
    method: 'GET',
    hostname: MP_HOST,
    path: `/v1/payments/${paymentId}`,
    headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
  });
  if (res.status === 404) {
    throw new MPError('Pagamento não encontrado.', 'NOT_FOUND', res.body);
  }
  if (res.status >= 400) {
    throw new MPError(res.body?.message || 'Erro ao consultar pagamento.', 'QUERY_FAILED', res.body);
  }
  return normalizePaymentResponse(res.body);
}

/** Mapeia status do Mercado Pago -> status interno da loja. */
const STATUS_MAP = {
  approved:      'approved',
  pending:       'pending',
  in_process:    'pending',
  authorized:    'pending',
  in_mediation:  'pending',
  rejected:      'failed',
  cancelled:     'failed',
  refunded:      'refunded',
  charged_back:  'refunded',
};

function normalizePaymentResponse(raw) {
  return {
    id:               raw.id,
    status:           raw.status,                       // status original do MP
    internalStatus:   STATUS_MAP[raw.status] || 'pending',
    statusDetail:     raw.status_detail,
    paymentMethodId:  raw.payment_method_id,
    paymentTypeId:    raw.payment_type_id,
    transactionAmount: raw.transaction_amount,
    installments:     raw.installments,
    cardLast4:        raw.card?.last_four_digits || null,
    cardBrand:        raw.payment_method_id || null,
    externalReference: raw.external_reference,
    dateApproved:     raw.date_approved,
    raw,
  };
}

module.exports = {
  IS_CONFIGURED,
  MPError,
  createCardPayment,
  createPixPayment,
  getPayment,
};
