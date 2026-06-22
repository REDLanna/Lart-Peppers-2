// public/js/checkout.js — Checkout + integração com Mercado Pago
'use strict';

let currentStep = 1;
let shippingCost = 0;
let paymentMethod = 'credit';
let lastOrderNumber = null;

// Estado do Mercado Pago
let mpInstance = null;
let mpCardForm = null;
let mpPublicKey = null;
let mpConfigured = false;
let mpFieldsReady = false;

// ─── INIT ───────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async () => {
  const cart = getCart();
  if (!cart.length) { window.location.href = '/'; return; }
  renderSummary();

  document.getElementById('phone')?.addEventListener('input', e => { e.target.value = maskPhone(e.target.value); });
  document.getElementById('cpf')?.addEventListener('input', e => { e.target.value = maskCPF(e.target.value); });
  document.getElementById('cep')?.addEventListener('input', e => { e.target.value = maskCEP(e.target.value); });
  document.getElementById('form-checkout__identificationNumber')?.addEventListener('input', e => {
    e.target.value = maskCPF(e.target.value);
  });

  await loadCheckoutConfig();
});

// ─── CONFIG: busca a Public Key do MP no backend ─────────────────────────

async function loadCheckoutConfig() {
  try {
    const res = await fetch('/api/orders/config');
    const data = await res.json();
    mpConfigured = !!data.mp_configured;
    mpPublicKey  = data.mp_public_key || null;
  } catch (e) {
    console.warn('Não foi possível carregar config do checkout:', e);
    mpConfigured = false;
  }

  const alertBox = document.getElementById('mpStatusAlert');
  if (!mpConfigured) {
    document.getElementById('simpleCardFallback').style.display = 'block';
    if (alertBox) {
      alertBox.innerHTML = `
        <div class="alert-box warn">
          ⚠️ <strong>Modo simulado:</strong> o gateway Mercado Pago ainda não foi configurado
          (defina <code>MP_ACCESS_TOKEN</code> e <code>MP_PUBLIC_KEY</code> no arquivo <code>.env</code>).
          Os pedidos serão aprovados automaticamente para fins de teste.
        </div>`;
    }
    return; // não inicializa o SDK sem chave pública
  }

  initMercadoPago();
}

// ─── SUMMARY ─────────────────────────────────────────────────────────────

function renderSummary() {
  const cart = getCart();
  document.getElementById('summaryItems').innerHTML = cart.map(item => `
    <div class="summary-item">
      <div class="summary-item-thumb">🌶️</div>
      <div class="summary-item-info">
        <div class="summary-item-name">${escapeHtml(item.name)}</div>
        <div class="summary-item-vol">${item.volume_ml ? item.volume_ml + 'ml' : escapeHtml(item.subtitle || '')}</div>
        <div class="summary-item-qty">Qtd: ${item.quantity}</div>
      </div>
      <div class="summary-item-price">${fmtBRL(item.price * item.quantity)}</div>
    </div>
  `).join('');
  updateTotals();
}

function updateTotals() {
  const subtotal = getCartTotal();
  const total = subtotal + shippingCost;
  document.getElementById('summarySubtotal').textContent = fmtBRL(subtotal);
  document.getElementById('summaryShipping').textContent = shippingCost > 0 ? fmtBRL(shippingCost) : 'Grátis';
  document.getElementById('summaryTotal').textContent = fmtBRL(total);

  // Atualiza parcelamento do MP se já estiver inicializado
  if (mpCardForm) {
    try { mpCardForm.update('amount', String(total)); } catch { /* form pode ainda não ter os campos prontos */ }
  }
}

function updateShipping(cost) {
  shippingCost = parseFloat(cost);
  updateTotals();
}

// ─── STEPS ───────────────────────────────────────────────────────────────

function goToStep(n) {
  if (n > currentStep && !validateStep(currentStep)) return;

  document.querySelectorAll('.form-step').forEach(el => el.classList.remove('active'));
  const target = document.getElementById('step' + n);
  if (target) target.classList.add('active');

  document.querySelectorAll('.step').forEach((el, i) => {
    el.classList.remove('active', 'done');
    if (i + 1 === n) el.classList.add('active');
    if (i + 1 < n) el.classList.add('done');
  });
  currentStep = n;
  window.scrollTo({ top: 0, behavior: 'smooth' });

  // Inicializa os campos seguros do MP só quando o usuário chega no step 3
  if (n === 3 && mpConfigured && !mpFieldsReady) {
    mountMercadoPagoCardForm();
  }
}

// ─── VALIDATION ──────────────────────────────────────────────────────────

function clearErrors() {
  document.querySelectorAll('.field-error').forEach(el => el.textContent = '');
}
function setError(id, msg) {
  const el = document.getElementById(id + 'Error');
  if (el) el.textContent = msg;
  document.getElementById(id)?.focus?.();
}

function validateStep(step) {
  clearErrors();
  if (step === 1) {
    const name  = document.getElementById('name')?.value.trim();
    const email = document.getElementById('email')?.value.trim();
    const phone = document.getElementById('phone')?.value.trim();
    const cpf   = document.getElementById('cpf')?.value.trim();
    let ok = true;
    if (!name || name.length < 3)        { setError('name', 'Nome obrigatório (mín. 3 caracteres)'); ok = false; }
    if (!email || !email.includes('@'))  { setError('email', 'E-mail inválido'); ok = false; }
    if (!phone || phone.replace(/\D/g,'').length < 10) { setError('phone', 'Telefone inválido'); ok = false; }
    if (!cpf || cpf.replace(/\D/g,'').length < 11)     { setError('cpf', 'CPF inválido'); ok = false; }
    return ok;
  }
  if (step === 2) {
    const cep      = document.getElementById('cep')?.value.trim();
    const street   = document.getElementById('street')?.value.trim();
    const number   = document.getElementById('number')?.value.trim();
    const district = document.getElementById('district')?.value.trim();
    const city     = document.getElementById('city')?.value.trim();
    const state    = document.getElementById('state')?.value.trim();
    let ok = true;
    if (!cep || cep.replace(/\D/g,'').length < 8) { setError('cep', 'CEP inválido'); ok = false; }
    if (!street)   { setError('street', 'Rua obrigatória'); ok = false; }
    if (!number)   { setError('number', 'Número obrigatório'); ok = false; }
    if (!district) { setError('district', 'Bairro obrigatório'); ok = false; }
    if (!city)     { setError('city', 'Cidade obrigatória'); ok = false; }
    if (!state || state.length !== 2) { setError('state', 'UF inválida'); ok = false; }
    return ok;
  }
  return true;
}

// ─── PAYMENT TABS ────────────────────────────────────────────────────────

function selectPayment(method, btn) {
  paymentMethod = method;
  document.querySelectorAll('.pay-tab').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  const isCard = method === 'credit' || method === 'debit';
  document.getElementById('cardForm').style.display = isCard ? 'block' : 'none';
  document.getElementById('pixForm').style.display  = method === 'pix' ? 'block' : 'none';
  document.getElementById('installmentsField').style.display = method === 'credit' ? 'block' : 'none';
  document.getElementById('payBtnText').textContent = method === 'pix' ? 'Gerar PIX' : 'Confirmar Pedido';
}

// ─── MERCADO PAGO — SDK INIT + CARD FORM ──────────────────────────────────

function initMercadoPago() {
  if (typeof MercadoPago === 'undefined') {
    console.error('SDK do Mercado Pago não carregou (verifique sua conexão à internet).');
    fallbackToSimpleCard('Não foi possível carregar o SDK de pagamento. Usando modo simplificado.');
    return;
  }
  try {
    mpInstance = new MercadoPago(mpPublicKey, { locale: 'pt-BR' });
  } catch (e) {
    console.error('Erro ao iniciar Mercado Pago:', e);
    fallbackToSimpleCard('Erro ao iniciar o gateway de pagamento.');
  }
}

function fallbackToSimpleCard(message) {
  mpConfigured = false;
  document.getElementById('simpleCardFallback').style.display = 'block';
  const alertBox = document.getElementById('mpStatusAlert');
  if (alertBox) {
    alertBox.innerHTML = `<div class="alert-box error">⚠️ ${message} Os pedidos serão processados em modo simulado.</div>`;
  }
}

function mountMercadoPagoCardForm() {
  if (!mpInstance) return;
  const total = getCartTotal() + shippingCost;

  try {
    mpCardForm = mpInstance.cardForm({
      amount: String(total),
      iframe: true,
      form: {
        id: 'mp-card-form',
        cardNumber:        { id: 'form-checkout__cardNumber',        placeholder: '0000 0000 0000 0000' },
        expirationDate:     { id: 'form-checkout__expirationDate',    placeholder: 'MM/AA' },
        securityCode:       { id: 'form-checkout__securityCode',      placeholder: 'CVV' },
        cardholderName:      { id: 'form-checkout__cardholderName',    placeholder: 'Nome impresso no cartão' },
        issuer:              { id: 'form-checkout__issuer',            placeholder: 'Banco emissor' },
        installments:        { id: 'form-checkout__installments',      placeholder: 'Parcelas' },
        identificationType:  { id: 'form-checkout__identificationType' },
        identificationNumber:{ id: 'form-checkout__identificationNumber', placeholder: 'CPF' },
      },
      callbacks: {
        onFormMounted: (error) => {
          if (error) { console.error('Erro ao montar formulário MP:', error); return; }
          mpFieldsReady = true;
        },
        onCardTokenReceived: (error, token) => {
          if (error) console.error('Erro ao tokenizar cartão:', error);
        },
        onError: (error) => {
          console.error('Erro no Card Form do Mercado Pago:', error);
        },
      },
    });
  } catch (e) {
    console.error('Falha ao inicializar Card Form:', e);
    fallbackToSimpleCard('Não foi possível inicializar o formulário seguro de cartão.');
  }
}

// ─── CARD PREVIEW (visual apenas — não captura número real) ──────────────

document.addEventListener('input', (e) => {
  if (e.target.id === 'form-checkout__cardholderName') {
    document.getElementById('previewName').textContent = e.target.value.toUpperCase() || 'NOME DO TITULAR';
  }
});

// ─── CEP AUTOCOMPLETE ─────────────────────────────────────────────────────

let cepTimer;
async function fetchCep(value) {
  const cep = value.replace(/\D/g,'');
  if (cep.length !== 8) return;
  clearTimeout(cepTimer);
  cepTimer = setTimeout(async () => {
    document.getElementById('cepLoading').style.display = 'flex';
    try {
      const res = await fetch(`https://viacep.com.br/ws/${cep}/json/`);
      const d = await res.json();
      if (d.erro) { setError('cep', 'CEP não encontrado'); return; }
      document.getElementById('street').value   = d.logradouro || '';
      document.getElementById('district').value = d.bairro || '';
      document.getElementById('city').value     = d.localidade || '';
      document.getElementById('state').value    = d.uf || '';
      document.getElementById('number').focus();
    } catch {
      // Sem conexão com o ViaCEP — usuário preenche manualmente
    } finally {
      document.getElementById('cepLoading').style.display = 'none';
    }
  }, 600);
}

// ─── SUBMIT ───────────────────────────────────────────────────────────────

async function submitOrder() {
  const btn     = document.getElementById('payBtn');
  const btnText = document.getElementById('payBtnText');
  const spinner = document.getElementById('paySpinner');

  clearErrors();

  const cart = getCart();
  if (!cart.length) return;

  const isCardPayment = paymentMethod === 'credit' || paymentMethod === 'debit';

  btn.disabled = true;
  btnText.style.display = 'none';
  spinner.style.display = 'inline-block';

  try {
    const total = getCartTotal() + shippingCost;

    const customer = {
      name:  document.getElementById('name').value.trim(),
      email: document.getElementById('email').value.trim(),
      phone: document.getElementById('phone').value.trim(),
      cpf:   document.getElementById('cpf').value.trim()
    };
    const address = {
      cep:        document.getElementById('cep').value.trim(),
      street:     document.getElementById('street').value.trim(),
      number:     document.getElementById('number').value.trim(),
      complement: document.getElementById('complement').value.trim(),
      district:   document.getElementById('district').value.trim(),
      city:       document.getElementById('city').value.trim(),
      state:      document.getElementById('state').value.trim()
    };

    const payload = {
      customer, address,
      items: cart.map(i => ({ product_id: i.product_id, quantity: i.quantity })),
      shipping: shippingCost,
      payment: { method: paymentMethod },
    };

    // ── Cartão com Mercado Pago configurado: tokeniza no navegador ──────
    if (isCardPayment && mpConfigured && mpCardForm) {
      if (!mpFieldsReady) {
        throw new Error('O formulário de cartão ainda está carregando. Aguarde um instante e tente novamente.');
      }

      const formData = mpCardForm.getCardFormData();
      if (!formData || !formData.token) {
        throw new Error('Não foi possível processar os dados do cartão. Verifique os campos e tente novamente.');
      }

      payload.payment.mp_token               = formData.token;
      payload.payment.mp_payment_method_id   = formData.paymentMethodId;
      payload.payment.mp_issuer_id           = formData.issuerId;
      payload.payment.installments           = parseInt(formData.installments) || 1;
      payload.payment.cardholder_name        = document.getElementById('form-checkout__cardholderName')?.value.trim() || null;
      payload.payment.card_last4             = formData.lastFourDigits || null;

    } else if (isCardPayment && !mpConfigured) {
      // Modo simulado — usa os campos de fallback simples
      const simpleNumber = document.getElementById('simpleCardNumber')?.value.replace(/\D/g,'') || '';
      payload.payment.card_last4      = simpleNumber.slice(-4) || '0000';
      payload.payment.card_brand      = 'SIMULADO';
      payload.payment.cardholder_name = customer.name;
      payload.payment.installments    = 1;
    }

    const res = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();

    if (!res.ok && !data.order_number) {
      throw new Error(data.error || 'Erro ao processar pedido.');
    }

    lastOrderNumber = data.order_number;

    // ── PIX: exibe QR Code na própria página ─────────────────────────────
    if (paymentMethod === 'pix' && data.pix) {
      showPixResult(data);
      return;
    }

    // ── Cartão aprovado ou recusado: vai para confirmação ────────────────
    if (data.payment_status === 'failed') {
      window.location.href = `/confirmacao?order=${data.order_number}&status=failed`;
    } else {
      window.location.href = `/confirmacao?order=${data.order_number}&pay=${paymentMethod}`;
    }

  } catch (err) {
    console.error('Erro no checkout:', err);
    btn.disabled = false;
    btnText.style.display = 'inline';
    spinner.style.display = 'none';
    showCheckoutError(err.message || 'Erro ao processar pedido. Tente novamente.');
  }
}

function showCheckoutError(message) {
  const alertBox = document.getElementById('mpStatusAlert');
  if (alertBox) {
    alertBox.innerHTML = `<div class="alert-box error">❌ ${escapeHtml(message)}</div>`;
    alertBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else {
    alert('❌ ' + message);
  }
}

function showPixResult(data) {
  document.querySelectorAll('.form-step').forEach(el => el.classList.remove('active'));
  document.getElementById('stepPixResult').classList.add('active');
  document.querySelector('.steps-bar').style.display = 'none';

  const box = document.getElementById('pixResultBox');
  const qr = data.pix.qrCodeBase64;
  const code = data.pix.qrCode;

  box.innerHTML = `
    ${qr ? `<img src="data:image/png;base64,${qr}" alt="QR Code PIX">` : '<p>QR Code indisponível — use o código abaixo.</p>'}
    <p style="font-size:0.85rem;color:rgba(245,237,224,0.7);margin-top:1rem">Escaneie com o app do seu banco ou copie o código:</p>
    <div class="pix-copy-box">
      <input type="text" id="pixCodeInput" value="${escapeHtml(code || '')}" readonly>
      <button onclick="copyPixCode()">Copiar</button>
    </div>
  `;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function copyPixCode() {
  const input = document.getElementById('pixCodeInput');
  if (!input) return;
  input.select();
  navigator.clipboard?.writeText(input.value).then(() => {
    showToast('Código PIX copiado!');
  }).catch(() => {
    document.execCommand('copy');
    showToast('Código PIX copiado!');
  });
}

// ─── MASKS ───────────────────────────────────────────────────────────────

function maskPhone(v) {
  v = v.replace(/\D/g,'').slice(0,11);
  if (v.length > 6) return `(${v.slice(0,2)}) ${v.slice(2,7)}-${v.slice(7)}`;
  if (v.length > 2) return `(${v.slice(0,2)}) ${v.slice(2)}`;
  return v;
}
function maskCPF(v) {
  v = v.replace(/\D/g,'').slice(0,11);
  if (v.length > 9) return `${v.slice(0,3)}.${v.slice(3,6)}.${v.slice(6,9)}-${v.slice(9)}`;
  if (v.length > 6) return `${v.slice(0,3)}.${v.slice(3,6)}.${v.slice(6)}`;
  if (v.length > 3) return `${v.slice(0,3)}.${v.slice(3)}`;
  return v;
}
function maskCEP(v) {
  v = v.replace(/\D/g,'').slice(0,8);
  if (v.length > 5) return `${v.slice(0,5)}-${v.slice(5)}`;
  return v;
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str ?? '';
  return div.innerHTML;
}
