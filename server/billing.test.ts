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
          const workspaceId = params.metadata?.workspaceId;
          const suffix = workspaceId ? `&workspace_id=${workspaceId}` : '';
          assert.equal(params.success_url, `https://meteam.example.test/workspace?billing=success&session_id={CHECKOUT_SESSION_ID}${suffix}`);
          assert.equal(params.cancel_url, `https://meteam.example.test/workspace?billing=cancelled${suffix}`);
          const amount = workspaceId ? 29900 : 5900;
          assert.equal(params.metadata?.plan, workspaceId ? 'me-team-team-annual' : 'me-team-individual-annual');
          assert.equal(params.line_items?.[0]?.price_data?.unit_amount, amount);
          assert.equal(params.line_items?.[0]?.price_data?.currency, 'thb');
          assert.equal(params.adaptive_pricing?.enabled, false);
          assert.equal(options.idempotencyKey, params.client_reference_id);
          const existing = keys.get(options.idempotencyKey);
          if (existing) return sessions.get(existing);
          const id = `cs_test_fixture${keys.size + 1}`;
          const session = {
            id, object: 'checkout.session', status: 'open', payment_status: 'unpaid', mode: 'payment', livemode: false,
            client_reference_id: params.client_reference_id, metadata: params.metadata, currency: 'thb', amount_total: amount,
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
  const post = {
    method: 'POST', headers: { ...owner.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ plan: 'individual', amount: 1 }),
  };
  const get = { headers: owner.headers };
  assert.deepEqual((await request('billing', 200, get)).body, {
    plan: 'free', createdProjects: 0, projectLimit: 3, joinedProjects: 0, joinedLimit: 3, paidUntil: null, checkoutEnabled: false,
  });
  await request('billing/checkout', 503, post);
  enabled = true;
  await request('billing/checkout', 400, { ...post, body: JSON.stringify({ plan: 'legacy_plus' }) });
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
  assert.equal(activated.plan, 'individual');
  assert.equal(activated.projectLimit, 10);
  assert.equal(activated.joinedLimit, null);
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

  const { body: team } = await request('workspaces', 201, {
    ...post, body: JSON.stringify({ name: 'Team billing fixture', type: 'group' }),
  });
  const { id: workspaceId } = team;
  assert.ok(workspaceId);
  const teamQuery = `workspace_id=${workspaceId}`;
  const teamPost = { ...post, body: JSON.stringify({ plan: 'team', workspaceId }) };
  const otherHeaders = { ...post.headers, ...other.headers };
  const otherGet = { headers: other.headers };
  const teamBefore = (await request(`billing?${teamQuery}`, 200, get)).body.team;
  assert.deepEqual(teamBefore, { workspaceId, name: 'Team billing fixture', createdProjects: 0, projectLimit: 50, paidUntil: null, lifetime: false, canCheckout: true });
  assert.equal((await request(`billing?${teamQuery}`, 200, otherGet)).body.team, undefined);
  await request('billing/checkout', 403, { ...teamPost, headers: otherHeaders });
  await rows(store, 'members').insertOne({
    _id: JSON.stringify([workspaceId, other.id]), workspaceId, userId: other.id, role: 'member',
  });
  assert.equal((await request(`billing?${teamQuery}`, 200, otherGet)).body.team.canCheckout, false);
  await request('billing/checkout', 403, { ...teamPost, headers: otherHeaders });

  const testTeamSession = async () => {
    await request('billing/checkout', 200, teamPost);
    const draft = Array.from(sessions.values()).at(-1);
    const paid = { ...draft, status: 'complete' as const, payment_status: 'paid' as const };
    sessions.set(paid.id, paid);
    return paid;
  };
  const teamPayment = await testTeamSession();
  const teamStatus = `billing?${teamQuery}&session_id=${teamPayment.id}`;
  await event('checkout.session.completed', { ...teamPayment, metadata: { ...teamPayment.metadata, workspaceId: 'other-team' } });
  assert.equal((await request(teamStatus, 200, get)).body.checkoutConfirmed, false);
  await Promise.all([event('checkout.session.completed', teamPayment), event('checkout.session.async_payment_succeeded', teamPayment)]);
  const teamPaid = (await request(teamStatus, 200, get)).body;
  assert.equal(teamPaid.checkoutConfirmed, true);
  assert.ok(Date.parse(teamPaid.team.paidUntil) > Date.now());
  assert.equal(teamPaid.plan, 'individual');
  const teamMember = (await request(teamStatus, 200, otherGet)).body;
  assert.equal(teamMember.plan, 'free');
  assert.equal(teamMember.team.paidUntil, teamPaid.team.paidUntil);
  assert.equal(teamMember.checkoutConfirmed, false);

  await rows(store, 'workspaces').updateOne({ _id: workspaceId }, { $set: { teamProLifetime: true } });
  const lifetimeTeam = (await request(`billing?${teamQuery}`, 200, get)).body.team;
  assert.equal(lifetimeTeam.lifetime, true);
  assert.equal(lifetimeTeam.canCheckout, false);
  assert.equal(lifetimeTeam.paidUntil, teamPaid.team.paidUntil);
  const checkoutCount = sessions.size;
  await request('billing/checkout', 409, teamPost);
  assert.equal(sessions.size, checkoutCount);
  await rows(store, 'workspaces').updateOne({ _id: workspaceId }, { $unset: { teamProLifetime: '' } });
  assert.equal((await request(`billing?${teamQuery}`, 200, get)).body.team.canCheckout, true);

  const removedTeamPayment = await testTeamSession();
  await rows(store, 'workspaces').deleteOne({ _id: workspaceId });
  await event('checkout.session.completed', removedTeamPayment);
  const removedTeam = (await request(`billing?session_id=${removedTeamPayment.id}`, 200, get)).body;
  assert.equal(removedTeam.checkoutConfirmed, false);
  assert.equal(removedTeam.checkoutWorkspaceMissing, true);
  assert.equal(await rows(store, 'billing_orders').countDocuments({ userId: owner.id, status: 'paid', plan: 'team' }), 2);

  const legacyOrder = {
    _id: 'legacy-open-order', userId: owner.id, status: 'open', amount: 39900, live: false,
    origin: mock.origin, expiresAt: Math.floor(Date.now() / 1000) + 3600,
  };
  await rows(store, 'billing_orders').insertOne(legacyOrder);
  const legacyPaid = { ...paid, id: 'cs_test_legacy', client_reference_id: legacyOrder._id,
    metadata: { plan: 'me-team-plus-annual' }, amount_total: legacyOrder.amount };
  sessions.set(legacyPaid.id, legacyPaid);
  await event('checkout.session.completed', legacyPaid);
  const legacy = (await request(`billing?session_id=${legacyPaid.id}`, 200, get)).body;
  assert.equal(legacy.checkoutConfirmed, true);
  assert.equal(legacy.plan, 'legacy_plus');
  assert.equal(legacy.projectLimit, null);
  await request('billing/checkout', 409, post);
  await rows(store, 'users').updateOne({ _id: owner.id }, { $set: { paidUntil: '2000-01-01T00:00:00.000Z' } });
  assert.equal((await request('billing', 200, get)).body.plan, 'individual');
});
