# 🌶️ L'Art Peppers — Loja Online com Mercado Pago

Loja completa de molhos artesanais extremos de Carolina Reaper, com gateway de
pagamento **Mercado Pago** integrado (cartão de crédito/débito + PIX).
**Zero dependências obrigatórias** — roda com Node.js puro.

---

## 🚀 Como rodar no VS Code

### Pré-requisitos
- **Node.js >= 22** ([nodejs.org](https://nodejs.org)) — usa o SQLite nativo embutido no Node
- Conexão à internet (para o SDK do Mercado Pago e consulta de CEP)

### 1. Abrir o projeto no VS Code
```
Arquivo → Abrir Pasta → selecione a pasta lart-peppers-store
```

### 2. Criar o banco de dados
No terminal integrado (`Ctrl + \``):
```bash
node database/setup.js
```

### 3. Configurar o Mercado Pago (opcional, mas recomendado)
```bash
cp .env.example .env
```
Edite o `.env` e veja a seção **Mercado Pago** abaixo para preencher as chaves.
**Sem isso, a loja funciona em modo simulado** — todos os pedidos são aprovados
automaticamente, sem cobrança real, ótimo para testar o fluxo todo primeiro.

### 4. Iniciar o servidor
```bash
node server.js
```
Modo desenvolvimento com auto-reload:
```bash
node --watch server.js
```

### 5. Acessar
| Página     | URL                               |
|-----------|------------------------------------|
| Loja       | http://localhost:3000             |
| Checkout   | http://localhost:3000/checkout    |
| Admin      | http://localhost:3000/admin       |
| API Health | http://localhost:3000/api/health  |

---

## 💳 Configurando o Mercado Pago

### Passo a passo

1. Crie uma conta em [mercadopago.com.br](https://www.mercadopago.com.br)
2. Acesse o [painel de desenvolvedores](https://www.mercadopago.com.br/developers/panel/app)
3. Crie uma aplicação (ou use a "Aplicação de teste" que já vem pronta)
4. Copie as **Credenciais de teste**:
   - `Access Token` → vai em `MP_ACCESS_TOKEN` no `.env`
   - `Public Key` → vai em `MP_PUBLIC_KEY` no `.env`
5. Reinicie o servidor (`node server.js`)
6. O terminal vai mostrar `💳 Mercado Pago: configurado`

### Testando pagamentos (modo sandbox)

Com as **credenciais de teste**, use estes [cartões de teste oficiais do Mercado Pago](https://www.mercadopago.com.br/developers/pt/docs/checkout-api/testing):

| Bandeira   | Número              | CVV | Validade | Resultado |
|-----------|---------------------|-----|----------|-----------|
| Mastercard | 5031 4332 1540 6351 | 123 | 11/30    | Aprovado  |
| Visa       | 4235 6477 2802 5682 | 123 | 11/30    | Aprovado  |

Use qualquer CPF de teste válido (ex: `12345678909`) e o nome **APRO** para forçar
aprovação, ou **OTHE** para forçar recusa (regra de teste do próprio Mercado Pago).

### Indo para produção

1. No painel do Mercado Pago, troque para as **Credenciais de produção**
2. Atualize `MP_ACCESS_TOKEN` e `MP_PUBLIC_KEY` no `.env` do servidor real
3. Configure `MP_WEBHOOK_URL` com a URL pública do seu servidor + `/api/orders/webhook`
   (necessário HTTPS — use um domínio real ou serviço como [ngrok](https://ngrok.com) em testes)
4. No painel do Mercado Pago, cadastre essa mesma URL em **Webhooks**

### Como funciona a integração (arquitetura)

```
┌─────────────┐         ┌──────────────────┐        ┌─────────────────┐
│  Navegador  │         │  Servidor (Node)  │        │  Mercado Pago   │
│  (checkout) │         │                   │        │       API        │
└──────┬──────┘         └─────────┬─────────┘        └────────┬────────┘
       │                          │                            │
       │ 1. Carrega Public Key    │                            │
       │ GET /api/orders/config   │                            │
       │ ────────────────────────►│                            │
       │                          │                            │
       │ 2. SDK MP tokeniza       │                            │
       │    o cartão no navegador│                            │
       │    (nº/CVV nunca saem   │                            │
       │     do iframe do MP)    │                            │
       │                          │                            │
       │ 3. POST /api/orders      │                            │
       │    { mp_token, ... }    │                            │
       │ ────────────────────────►│                            │
       │                          │ 4. POST /v1/payments       │
       │                          │    (com Access Token)      │
       │                          │ ───────────────────────────►│
       │                          │                            │
       │                          │ 5. Resposta de aprovação   │
       │                          │ ◄───────────────────────────│
       │ 6. Confirmação           │                            │
       │ ◄────────────────────────│                            │
```

**Importante sobre segurança:**
- O `Access Token` (secreto) **nunca** sai do servidor — fica só no `.env`
- O `Public Key` é seguro para expor no frontend (é o que o SDK do MP exige)
- O número do cartão e CVV são digitados dentro de **iframes do próprio Mercado Pago**
  (Secure Fields), então esses dados nunca chegam ao nosso servidor — só o token
- Se não houver `MP_PUBLIC_KEY` configurada, o checkout usa um formulário de
  fallback simplificado em modo simulado (não envia dados reais a lugar nenhum)

---

## 🛡️ Painel Administrativo

**URL:** http://localhost:3000/admin
**Usuário:** `admin` | **Senha:** `admin123`

- 📊 Dashboard com estatísticas e status do Mercado Pago
- 📦 Gestão de pedidos com atualização manual de status
- 👥 Lista de clientes com total gasto
- 🌶️ Edição de preço e estoque dos produtos

---

## 📁 Estrutura do Projeto

```
lart-peppers-store/
├── server.js                 # Servidor HTTP principal
├── package.json
├── .env.example               # Copie para .env e configure o Mercado Pago
├── .gitignore
│
├── lib/
│   ├── http.js                # Mini framework HTTP (Node puro, sem Express)
│   ├── sqlite.js              # Wrapper SQLite (nativo do Node ou better-sqlite3)
│   ├── session.js              # Sessões em memória (cookies HttpOnly)
│   ├── auth.js                 # Hash de senha com crypto nativo
│   └── mercadopago.js          # ★ Integração com a API do Mercado Pago
│
├── database/
│   ├── setup.js                # Cria schema e dados iniciais
│   └── store.db                # Banco SQLite (gerado pelo setup)
│
├── routes/
│   ├── products.js             # GET /api/products
│   ├── orders.js               # POST /api/orders (cria pedido + paga) ★
│   └── admin.js                 # /api/admin/* (protegido por sessão)
│
└── public/
    ├── index.html               # Vitrine de produtos
    ├── checkout.html             # Checkout 3 etapas + SDK do Mercado Pago ★
    ├── confirmacao.html          # Página de confirmação / PIX
    ├── admin.html                # Painel administrativo
    ├── css/
    └── js/
        ├── cart.js               # Carrinho (localStorage)
        ├── store.js              # Lógica da vitrine
        ├── checkout.js            # Tokenização de cartão + submissão ★
        └── admin.js               # Painel admin
```

---

## 🔌 API Endpoints

### Produtos
| Método | Rota                  | Descrição              |
|--------|------------------------|------------------------|
| GET    | /api/products          | Lista produtos ativos  |
| GET    | /api/products/:slug    | Produto individual     |

### Pedidos / Pagamento
| Método | Rota                              | Descrição                                |
|--------|-------------------------------------|-------------------------------------------|
| GET    | /api/orders/config                  | Expõe a Public Key do MP para o frontend |
| POST   | /api/orders                          | Cria pedido e processa pagamento          |
| GET    | /api/orders/:number                  | Consulta pedido por número                |
| GET    | /api/orders/status/:paymentId        | Consulta status atualizado no MP          |
| POST   | /api/orders/webhook                  | Recebe notificações do Mercado Pago       |

### Admin (requer login)
| Método | Rota                          | Descrição            |
|--------|--------------------------------|-----------------------|
| POST   | /api/admin/login               | Login                 |
| POST   | /api/admin/logout              | Logout                |
| GET    | /api/admin/dashboard            | Estatísticas          |
| GET    | /api/admin/orders               | Todos os pedidos      |
| PATCH  | /api/admin/orders/:id/status    | Atualizar status      |
| GET    | /api/admin/customers              | Lista clientes        |
| GET    | /api/admin/products                | Lista produtos        |
| PATCH  | /api/admin/products/:id            | Editar preço/estoque  |

---

## 🧯 Tratamento de falhas de pagamento

O sistema garante consistência entre estoque e pagamento:

1. O pedido é criado e o estoque reservado **antes** de chamar o Mercado Pago
2. Se a chamada ao Mercado Pago **falhar** (rede, cartão recusado, credenciais
   inválidas, timeout) — o pedido é marcado como `cancelled`/`failed` e **o
   estoque reservado é devolvido automaticamente**
3. Isso vale tanto para falhas esperadas (cartão recusado pela operadora)
   quanto para falhas inesperadas (queda de conexão, erro do gateway)
4. Cartão sem token de segurança nunca chega a debitar estoque — é rejeitado
   antes de criar o pedido

---

## 🗄️ Banco de Dados

| Tabela        | Descrição                                          |
|---------------|------------------------------------------------------|
| products      | Catálogo de produtos                                  |
| customers     | Dados dos clientes                                    |
| addresses     | Endereços de entrega                                   |
| orders        | Pedidos realizados                                     |
| order_items   | Itens de cada pedido                                    |
| payments      | Pagamentos, incluindo IDs e status do Mercado Pago      |
| admins        | Usuários administrativos                                |

---

## ⚙️ Variáveis de Ambiente

| Variável         | Padrão                 | Descrição                                  |
|------------------|------------------------|---------------------------------------------|
| PORT             | 3000                   | Porta do servidor                           |
| DB_PATH          | ./database/store.db    | Caminho do banco SQLite                     |
| MP_ACCESS_TOKEN  | (vazio)                | Access Token do Mercado Pago (secreto)      |
| MP_PUBLIC_KEY    | (vazio)                | Public Key do Mercado Pago (vai ao frontend)|
| MP_WEBHOOK_URL   | (vazio)                | URL pública para receber notificações       |

---

## 📦 Para produção

1. Use as **credenciais de produção** do Mercado Pago
2. Configure HTTPS (obrigatório para o Mercado Pago em produção)
3. Configure o webhook (`MP_WEBHOOK_URL`) para manter status sincronizado
4. Use PM2 para manter o processo rodando:
   ```bash
   npm install -g pm2
   pm2 start server.js --name lart-peppers
   pm2 save && pm2 startup
   ```

---

*Feito com ❤️ e 🌶️ em Viçosa, MG*
