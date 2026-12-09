import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import Stripe from 'stripe';
import type { BillingConfig } from './billing.ts';
import { makeApiHandler } from './main.ts';
import { rows } from './mongo.ts';
import { testStore } from './test-mongo.ts';

test('MeTeam billing verifies the payment, extends once, and isolates checkout state by account', async t => {
  const store = await testStore(t);
  const stripe = new Stripe('sk_test_fixture');
  const secret = 'whsec_fixture';
  const sessions = new Map<string, Stripe.Checkout.Session>();
  const keys = new Map<string, string>();
  let enabled = false;
  let eventCount = 0;
  const mock: BillingConfig = {
    origin: 'https://meteam.example.test', live: false, webhookSecret: secret,
    stripe: {
      webhooks: stripe.webhooks,
      checkout: { sessions: {
        async create(params: Stripe.Checkout.SessionCreateParams, options: Stripe.RequestOptions) {
          assert.equal(params.success_url, 'https://meteam.example.test/workspace?billing=success&session_id={CHECKOUT_SESSION_ID}');
          assert.equal(params.cancel_url, 'https://meteam.example.test/workspace?billing=cancelled');
          assert.equal(params.line_items?.[0]?.price_data?.unit_amount, 39900);
          assert.equal(params.line_items?.[0]?.price_data?.currency, 'thb');
          assert.equal(params.adaptive_pricing?.enabled, false);
          assert.equal(options.idempotencyKey, params.client_reference_id);
          const existing = keys.get(options.idempotencyKey);
          if (existing) return sessions.get(existing);
          const id = `cs_test_fixture${keys.size + 1}`;
          const session = {
            id, object: 'checkout.session', status: 'open', payment_status: 'unpaid', mode: 'payment', livemode: false,
            client_reference_id: params.client_reference_id, metadata: params.metadata, currency: 'thb', amount_total: 39900,
            url: `https://checkout.stripe.com/pay/${id}`, payment_intent: `pi_fixture${keys.size + 1}`,
          } as Stripe.Checkout.Session;
          keys.set(options.idempotencyKey, id);
          sessions.set(id, session);
          return session;
        },
        async retrieve(id: string) { return sessions.get(id); },
      } } as BillingConfig['stripe']['checkout'],
    },
  };
  const server = createServer(makeApiHandler(store, undefined, undefined, () => enabled ? mock : null));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;

  async function request(path: string, expected: number, init?: RequestInit) {
    const response = await fetch(origin + '/api/' + path, init);
    const body = await response.json();
    assert.equal(response.status, expected, `${path} ${JSON.stringify(body)}`);
    return { body, response };
  }
  async function registration(email: string) {
    const { body, response } = await request('register', 200, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: email, email, password: 'test-billing-password' }),
    });
    return { id: body.id, headers: { Cookie: response.headers.get('set-cookie').split(';')[0] } };
  }
  async function event(type: string, session: Stripe.Checkout.Session, valid = true) {
    const payload = JSON.stringify({ id: `evt_fixture${++eventCount}`, type, livemode: false, data: { object: session } });
    const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: valid ? secret : 'whsec_other' });
    return request('billing/stripe/webhook', valid ? 200 : 400, {
      method: 'POST', headers: { 'Stripe-Signature': signature, 'Content-Type': 'application/json' }, body: payload,
    });
  }

  await request('billing', 401);
  const owner = await registration('billing-owner@example.test');
  const other = await registration('billing-other@example.test');
  const post = { method: 'POST', headers: owner.headers };
  const get = { headers: owner.headers };
  assert.deepEqual((await request('billing', 200, get)).body, {
    createdProjects: 0, projectLimit: 3, paidUntil: null, priceBaht: 399, checkoutEnabled: false,
  });
  await request('billing/checkout', 503, post);
  enabled = true;
  await request('billing/checkout', 403, { ...post, headers: { ...owner.headers, Origin: 'https://elsewhere.example.test' } });
  const starts = await Promise.all([request('billing/checkout', 200, post), request('billing/checkout', 200, post)]);
  assert.equal(starts[0].body.url, starts[1].body.url);
  assert.equal(sessions.size, 1);
  const [first] = sessions.values();
  const firstStatus = `billing?session_id=${first.id}`;
  const waiting = { ...first, status: 'complete' as const };
  await event('checkout.session.completed', waiting);
  const paid = { ...waiting, payment_status: 'paid' as const };
  sessions.set(paid.id, paid);
  await event('checkout.session.completed', paid, false);
  await event('checkout.session.completed', { ...paid, amount_total: 1 });
  assert.equal((await request(firstStatus, 200, get)).body.checkoutConfirmed, false);
  await Promise.all([event('checkout.session.completed', paid), event('checkout.session.async_payment_succeeded', paid)]);
  const activated = (await request(firstStatus, 200, get)).body;
  assert.equal(activated.checkoutConfirmed, true);
  assert.equal(activated.projectLimit, null);
  assert.ok(Date.parse(activated.paidUntil) > Date.now());
  assert.equal((await request(firstStatus, 200, { headers: other.headers })).body.checkoutConfirmed, false);

  await request('billing/checkout', 200, post);
  const second = sessions.get('cs_test_fixture2');
  const renewal = { ...second, status: 'complete' as const, payment_status: 'paid' as const };
  sessions.set(renewal.id, renewal);
  await event('checkout.session.completed', renewal);
  await event('checkout.session.completed', paid);
  const date = new Date(activated.paidUntil);
  date.setUTCFullYear(date.getUTCFullYear() + 1);
  assert.equal((await request(`billing?session_id=${renewal.id}`, 200, get)).body.paidUntil, date.toISOString());

  await request('billing/checkout', 200, post);
  const third = sessions.get('cs_test_fixture3');
  const abandoned = { ...third, status: 'expired' as const };
  sessions.set(third.id, abandoned);
  await event('checkout.session.expired', abandoned);
  assert.equal((await request(`billing?session_id=${third.id}`, 200, get)).body.checkoutConfirmed, false);
  const next = (await request('billing/checkout', 200, post)).body;
  assert.notEqual(next.url, third.url);
  assert.equal(await rows(store, 'billing_orders').countDocuments({ userId: owner.id, status: 'paid' }), 2);
});
