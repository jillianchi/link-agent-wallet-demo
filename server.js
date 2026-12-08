const express = require('express');
const { execFile } = require('child_process');
const path = require('path');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 4321;
const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || '';
const NETWORK_ID = process.env.NETWORK_ID || '';
const LINK_CLI_PATH = process.env.LINK_CLI_PATH || '';
const STRIPE_VERSION = '2026-09-30.preview';
const SPEND_REQUEST_ID = /^lsrq_[A-Za-z0-9]+$/;

// Runs link-cli. Uses LINK_CLI_PATH when set, otherwise npx (as the public docs do).
function runLinkCli(args) {
  const [bin, fullArgs] = LINK_CLI_PATH
    ? [LINK_CLI_PATH, args]
    : ['npx', ['-y', '@stripe/link-cli', ...args]];
  const commandString = ['link-cli', ...args].join(' ');
  return new Promise((resolve) => {
    execFile(bin, fullArgs, { timeout: 60000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      let parsed = null;
      try {
        parsed = JSON.parse(stdout);
      } catch (_) {
        // Not JSON (for example an error message). Leave parsed as null.
      }
      resolve({
        command: commandString,
        exitCode: error ? error.code || 1 : 0,
        stdout: stdout ? stdout.trim() : '',
        stderr: stderr ? stderr.trim() : '',
        parsed,
      });
    });
  });
}

const first = (parsed) => (Array.isArray(parsed) ? parsed[0] : parsed);

async function stripeRequest(method, pathname, params, extraHeaders = {}) {
  const r = await fetch('https://api.stripe.com' + pathname, {
    method,
    headers: {
      Authorization: 'Bearer ' + STRIPE_SECRET_KEY,
      'Stripe-Version': STRIPE_VERSION,
      ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      ...extraHeaders,
    },
    body: method === 'POST' ? new URLSearchParams(params).toString() : undefined,
  });
  return r.json();
}

// Reports whether the app is ready: config present, Stripe key valid, Link logged in.
app.get('/api/config', async (req, res) => {
  const missing = [];
  if (!STRIPE_SECRET_KEY.startsWith('sk_test_')) missing.push('STRIPE_SECRET_KEY (must be an sk_test_ key)');
  if (!NETWORK_ID.startsWith('profile_test_')) missing.push('NETWORK_ID (must be a profile_test_ ID)');

  const out = { missing, stripeAccount: null, networkId: NETWORK_ID || null, linkLoggedIn: false };

  if (STRIPE_SECRET_KEY.startsWith('sk_test_')) {
    const acct = await stripeRequest('GET', '/v1/account');
    if (acct.error) missing.push('STRIPE_SECRET_KEY was rejected by Stripe: ' + acct.error.message);
    else out.stripeAccount = { id: acct.id, name: (acct.settings && acct.settings.dashboard && acct.settings.dashboard.display_name) || null };
  }

  const auth = await runLinkCli(['auth', 'status', '--format', 'json']);
  const status = first(auth.parsed);
  out.linkLoggedIn = !!(status && status.authenticated);
  if (!out.linkLoggedIn) missing.push('Link login (run: npx @stripe/link-cli auth login)');

  out.ready = missing.length === 0;
  res.json(out);
});

// Step 1: the agent creates a SpendRequest for a Shared Payment Token scoped to the seller's profile.
// Link also requests buyer approval (the CLI default) and returns the approval_url.
app.post('/api/spend-request/create', async (req, res) => {
  const { amountCents, context } = req.body;
  if (!NETWORK_ID) return res.json({ exitCode: 1, command: '', stderr: 'NETWORK_ID is not set.', parsed: null });
  const result = await runLinkCli([
    'spend-request', 'create',
    '--credential-type', 'shared_payment_token',
    '--network-id', NETWORK_ID,
    '--amount', String(Math.round(Number(amountCents))),
    '--context', String(context || ''),
    '--test', // always test mode: this demo only accepts sk_test_ keys
    '--format', 'json',
  ]);
  res.json(result);
});

// Step 3: the agent checks status. Once the buyer approves, the response includes the shared_payment_token.
app.get('/api/spend-request/:id/retrieve', async (req, res) => {
  const { id } = req.params;
  if (!SPEND_REQUEST_ID.test(id)) return res.status(400).json({ error: 'Invalid spend request ID' });
  res.json(await runLinkCli(['spend-request', 'retrieve', id, '--format', 'json']));
});

// Step 4: the seller redeems the SPT into a PaymentIntent on the sandbox account.
// The server reads the token and amount from Link, so neither comes from the browser.
app.post('/api/charge', async (req, res) => {
  const { id } = req.body;
  if (!SPEND_REQUEST_ID.test(id || '')) return res.json({ error: 'Invalid spend request ID' });
  if (!STRIPE_SECRET_KEY.startsWith('sk_test_')) return res.json({ error: 'STRIPE_SECRET_KEY must be an sk_test_ key.' });

  const link = await runLinkCli(['spend-request', 'retrieve', id, '--format', 'json']);
  const sr = first(link.parsed);
  const spt = sr && sr.shared_payment_token && sr.shared_payment_token.id;
  if (!spt) {
    return res.json({ error: 'No shared payment token on this spend request. It may not be approved yet.', status: sr && sr.status });
  }

  const params = {
    amount: sr.amount,
    currency: sr.currency || 'usd',
    confirm: 'true',
    'payment_method_data[shared_payment_granted_token]': spt,
    'automatic_payment_methods[enabled]': 'true',
    'automatic_payment_methods[allow_redirects]': 'never',
    description: `Link Agent Wallet demo (${sr.id})`,
    'metadata[link_spend_request_id]': sr.id,
  };
  const pi = await stripeRequest('POST', '/v1/payment_intents', params, { 'Idempotency-Key': `link-wallet-demo-${sr.id}` });

  // The request as a curl command, for display. The secret key is never included.
  const command = [
    'curl https://api.stripe.com/v1/payment_intents',
    '-u "$STRIPE_SECRET_KEY:"',
    `-H "Stripe-Version: ${STRIPE_VERSION}"`,
    ...Object.entries(params).map(([k, v]) => `-d "${k}=${v}"`),
  ].join(' ');

  if (pi.error) return res.json({ command, error: pi.error, raw: pi });

  const { client_secret, ...raw } = pi; // never return the client secret
  res.json({
    command,
    raw,
    payment_intent: pi.id,
    status: pi.status,
    amount: pi.amount,
    currency: pi.currency,
    dashboard_url: `https://dashboard.stripe.com/test/payments/${pi.id}`,
  });
});

// Bind to localhost only. This handles Link credentials and a Stripe key.
app.listen(PORT, '127.0.0.1', () => {
  console.log(`Link Wallet demo running at http://localhost:${PORT}`);
});
