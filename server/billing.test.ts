import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import Stripe from 'stripe';
import type { BillingConfig } from './billing.ts';
import { makeApiHandler } from './main.ts';
import { meCoinConfig, type MeCoinConfig, type MeCoinPayment } from './me-coin-billing.ts';
import { rows } from './mongo.ts';
import { testStore } from './test-mongo.ts';

test('MeCoin reads explicit Production checkout modes', t => {
  t.mock.property(process, 'env', {
    NODE_ENV: 'test',
    APP_BASE_URL: 'https://meteam.example.test',
    ME_COIN_API_ORIGIN: 'https://mecoin.example.test',
    ME_COIN_SERVICE_CODE: 'METEAM_TEST',
    ME_COIN_CLIENT_ID: 'fixture-client',
    ME_COIN_CLIENT_SECRET: 'fixture-client-secret',
    ME_COIN_WEBHOOK_SECRET: 'fixture-webhook',
  });

  for (const [mode, enabled, isPublic] of [
    ['live-public', true, true],
    ['live-pilot', true, false],
    ['live-paused', false, false],
  ] as const) {
    process.env.ME_COIN_CHECKOUT_MODE = mode;
    const config = meCoinConfig();
    assert.equal(config?.environment, 'PRODUCTION');
    assert.equal(config.checkoutEnabled, enabled);
    assert.equal(config.publicCheckout, isPublic);
    assert.equal(config.pilot.userIds.size, 0);
    assert.equal(config.pilot.workspaceIds.size, 0);
  }

  process.env.ME_COIN_CHECKOUT_MODE = 'live-publi';
  assert.throws(meCoinConfig, /การตั้งค่า MeCoin ไม่พร้อมใช้งาน/);
});

function nextBangkokMonth(iso: string) {
  const offset = 7 * 60 * 60 * 1000;
  const local = new Date(Date.parse(iso) + offset);
  const targetMonth = local.getUTCMonth() + 1;
  const lastDay = new Date(Date.UTC(local.getUTCFullYear(), targetMonth + 1, 0)).getUTCDate();
  local.setUTCMonth(targetMonth, Math.min(local.getUTCDate(), lastDay));
  return new Date(local.getTime() - offset).toISOString();
}

test('MeCoin checks service identity, enforces Live rollout and team permissions, and grants only verified terms', async t => {
  const store = await testStore(t);
  const clientId = 'partner_test';
  const clientSecret = 'fixture-client';
  const webhookSecret = 'fixture-webhook';
  let environment = 'PRODUCTION';
  let serviceDomain = 'meteam-uat.example.test';
  let checkoutEnabled = true;
  let loseFirstResponse = true;
  const scopes = ['service:read', 'payments:read', 'payments:create'];
  type Reconciliation = NonNullable<MeCoinPayment['reconciliation']>;
  type PartnerProof = Omit<Reconciliation, 'processingFeeSatang' | 'confirmedRefundedSatang'> & {
    processingFeeSatang: string | null; confirmedRefundedSatang: string;
  };
  type PartnerPayment = Omit<MeCoinPayment, 'amountSatang' | 'reconciliation'> & {
    amountSatang: string; reconciliation?: PartnerProof;
  };
  const payments = new Map<string, PartnerPayment>();
  const submitted: Array<Record<string, unknown>> = [];
  const partner = createServer(async (req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== 'Basic ' + Buffer.from(clientId + ':' + clientSecret).toString('base64')) {
      return reply(401, {});
    }
    const prefix = '/v1/integrations';
    if (req.url === prefix + '/service') {
      return reply(200, { service: { code: 'METEAM_TEST', domain: serviceDomain, environment, status: 'ACTIVE' }, scopes });
    }
    if (req.method === 'POST' && req.url === prefix + '/checkout-sessions') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString());
      const key = req.headers['idempotency-key'];
      if (typeof key !== 'string' || key !== input.externalReference) return reply(400, {});
      submitted.push(input);
      let payment = payments.get(key);
      if (!payment) {
        const id = payments.size + 1;
        const sessionId = 'cs_' + (environment === 'PRODUCTION' ? 'live' : 'test') + '_mecoin' + id;
        payment = {
          reference: `PAY_FIXTURE_${id}`, externalReference: key, amountSatang: String(input.amountSatang),
          currency: 'thb', status: 'PROCESSING', checkoutSessionId: sessionId,
          checkoutUrl: `https://checkout.stripe.com/pay/${sessionId}`,
        };
        payments.set(key, payment);
      }
      if (loseFirstResponse) {
        loseFirstResponse = false;
        res.destroy();
        return;
      }
      return reply(201, { payment });
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const lookup = url.pathname.split('/').at(-1) ?? '';
    const payment = req.url?.startsWith(prefix + '/checkout-sessions/by-idempotency/')
      ? payments.get(lookup)
      : [...payments.values()].find(item => item.reference === lookup);
    return reply(payment ? 200 : 404, payment ? {
      payment: { ...payment, reconciliation: url.searchParams.has('reconciliation') ? payment.reconciliation : undefined },
    } : {});
  });

  async function listen(server: ReturnType<typeof createServer>) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    return `http://127.0.0.1:${address.port}`;
  }
  let config: MeCoinConfig = {
    apiOrigin: await listen(partner), origin: 'https://meteam-uat.example.test', serviceCode: 'METEAM_TEST',
    environment: 'SANDBOX', checkoutEnabled, clientId, clientSecret, webhookSecret,
  };
  const origin = await listen(createServer(makeApiHandler(store, undefined, undefined, () => null,
    undefined, () => ({ ...config, checkoutEnabled }))));

  async function request(path: string, expected: number, init?: RequestInit) {
    const response = await fetch(origin + '/api/' + path, init);
    const body = await response.json();
    assert.equal(response.status, expected, `${path} ${JSON.stringify(body)}`);
    return { body, response };
  }
  async function register(email: string) {
    const result = await request('register', 200, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: email, email, password: 'test-billing-password' }),
    });
    return { id: result.body.id, Cookie: result.response.headers.get('set-cookie')!.split(';')[0] };
  }
  const owner = await register('mecoin-owner@example.test');
  const other = await register('mecoin-other@example.test');
  const post = (path: string, expected: number, input: Record<string, unknown>, Cookie = owner.Cookie) =>
    request(path, expected, {
      method: 'POST', headers: { Cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    });
  const billing = async (sessionId: string, Cookie = owner.Cookie) =>
    (await request('billing?session_id=' + sessionId, 200, { headers: { Cookie } })).body;
  async function event(payment: PartnerPayment, type: string, id: string, expected = 200, stale = false) {
    const body = JSON.stringify({ id, type, data: { payment: { reference: payment.reference, status: 'SUCCEEDED' } } });
    const timestamp = String(Math.floor(Date.now() / 1000) - (stale ? 360 : 0));
    const signature = createHmac('sha256', webhookSecret).update(timestamp + '.' + body).digest('hex');
    return request('billing/mecoin/webhook', expected, {
      method: 'POST', body,
      headers: { 'Content-Type': 'application/json', 'X-Me-Event-Id': id, 'X-Me-Event-Type': type,
        'X-Me-Webhook-Timestamp': timestamp, 'X-Me-Webhook-Signature': 'v1=' + signature },
    });
  }
  let observed = Date.now();
  function evidence(payment: PartnerPayment, changes: Partial<PartnerProof> = {}) {
    const suffix = payment.reference.split('_').at(-1);
    const chargePrefix = changes.paymentMethod === 'card' ? 'ch_' : 'py_';
    payment.reconciliation = {
      observedAt: new Date(++observed).toISOString(), paymentIntentId: 'pi_test' + suffix, chargeId: chargePrefix + 'test' + suffix,
      paymentMethod: 'promptpay', processingFeeSatang: '88', balanceTransactionId: 'txn_test' + suffix,
      confirmedRefundedSatang: '0', refundPending: false, refundFailed: false, disputeStatus: null,
      ...changes,
    };
  }
  const billingOrder = (payment: PartnerPayment) => rows(store, 'billing_orders').findOne({ _id: payment.externalReference });

  await post('billing/checkout', 503, { plan: 'individual' });
  assert.equal(submitted.length, 0);
  // This open order stands in for a reservation made before product descriptions were saved.
  await rows(store, 'billing_orders').updateOne({ userId: owner.id, status: 'open' }, { $unset: { productDescription: '' } });
  environment = 'SANDBOX';
  const opened = await post('billing/checkout', 200, { plan: 'individual', amountSatang: 1 });
  const first = [...payments.values()][0];
  assert.equal(opened.body.url, first.checkoutUrl);
  assert.equal((await post('billing/checkout', 200, { plan: 'individual' })).body.url, first.checkoutUrl);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].amountSatang, 5900);
  assert.equal(Object.hasOwn(submitted[0], 'productDescription'), false);
  assert.equal(submitted[0].description, 'MeTeam รายบุคคล · 1 เดือน');
  assert.match(String(submitted[0].checkoutExpiresAt), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.equal(submitted[0].successUrl, config.origin + '/workspace?billing=success&session_id={CHECKOUT_SESSION_ID}');
  assert.equal((await billing(first.checkoutSessionId!)).checkoutProvider, 'mecoin');

  await event(first, 'payment.succeeded', 'first_paid', 500);
  assert.equal((await billing(first.checkoutSessionId!)).checkoutConfirmed, false);
  first.status = 'SUCCEEDED';
  await event(first, 'payment.succeeded', 'first_stale', 400, true);
  first.amountSatang = '1';
  await event(first, 'payment.succeeded', 'first_mismatch', 500);
  assert.equal((await billing(first.checkoutSessionId!)).plan, 'free');
  first.amountSatang = '5900';
  await Promise.all([event(first, 'payment.succeeded', 'first_paid'), event(first, 'payment.succeeded', 'first_paid')]);
  await event(first, 'payment.expired', 'first_late_expiry');
  const initial = await billing(first.checkoutSessionId!);
  assert.equal(initial.checkoutConfirmed, true);
  assert.equal(initial.plan, 'individual');
  assert.equal(initial.paidUntil, nextBangkokMonth((await billingOrder(first))?.confirmedAt));
  assert.equal((await billing(first.checkoutSessionId!, other.Cookie)).checkoutConfirmed, false);

  await post('billing/checkout', 200, { plan: 'individual' });
  const renewal = [...payments.values()][1];
  assert.equal(submitted.at(-1)?.description, 'MeTeam รายบุคคล · 1 เดือน');
  assert.match(String(submitted.at(-1)?.productDescription), /สร้างได้ 10 โปรเจกต์.*ใช้ได้ 1 เดือน ไม่ต่ออายุอัตโนมัติ/);
  assert.equal((await billingOrder(renewal))?.productDescription, submitted.at(-1)?.productDescription);
  renewal.status = 'SUCCEEDED';
  await event(renewal, 'payment.succeeded', 'renewal_paid');
  const renewed = await billing(renewal.checkoutSessionId!);
  assert.equal(renewed.paidUntil, nextBangkokMonth(initial.paidUntil));
  assert.equal(await rows(store, 'billing_orders').countDocuments({ userId: owner.id, status: 'paid' }), 2);
  renewal.status = 'REFUNDED';
  await event(renewal, 'payment.refunded', 'refund_old_contract');
  assert.equal((await billingOrder(renewal))?.billingReviewReason, 'refund_unverified');
  assert.equal((await billing(renewal.checkoutSessionId!)).paidUntil, renewed.paidUntil);
  renewal.status = 'PARTIALLY_REFUNDED';
  evidence(renewal, { confirmedRefundedSatang: '2000' });
  await event(renewal, 'payment.partially_refunded', 'partial_refund');
  assert.equal((await billingOrder(renewal))?.billingReviewReason, 'partial_refund');
  assert.match((await billingOrder(renewal))?.stripeChargeId, /^py_/);
  assert.equal((await billingOrder(renewal))?.processingFeeSatang, 88);
  const priorEvidence = { ...renewal.reconciliation! };
  evidence(renewal, { confirmedRefundedSatang: '2000', refundPending: true });
  await event(renewal, 'payment.refund_updated', 'pending_balance');
  assert.equal((await billingOrder(renewal))?.billingReviewReason, 'refund_pending');
  assert.equal((await billing(renewal.checkoutSessionId!)).paidUntil, renewed.paidUntil);
  evidence(renewal, { confirmedRefundedSatang: '5900' });
  await Promise.all([event(renewal, 'payment.refund_updated', 'full_refund'), event(renewal, 'payment.refund_updated', 'full_refund')]);
  const refundedRenewal = await billingOrder(renewal);
  assert.equal(refundedRenewal?.refundExpiryBefore, renewed.paidUntil);
  assert.equal(refundedRenewal?.refundExpiryAfter, initial.paidUntil);
  assert.ok(refundedRenewal?.refundAppliedAt);
  assert.equal((await billing(renewal.checkoutSessionId!)).checkoutClosed, 'refunded');
  renewal.status = 'SUCCEEDED';
  renewal.reconciliation = priorEvidence;
  await event(renewal, 'payment.succeeded', 'stale_paid_after_refund');
  assert.equal((await billingOrder(renewal))?.confirmedRefundedSatang, 5900);
  assert.equal((await billing(first.checkoutSessionId!)).paidUntil, initial.paidUntil);

  await post('billing/checkout', 200, { plan: 'individual' });
  const surviving = [...payments.values()].at(-1)!;
  surviving.status = 'SUCCEEDED';
  await event(surviving, 'payment.succeeded', 'new_renewal_paid');
  const survivingOrder = await billingOrder(surviving);
  const survivingExpiry = nextBangkokMonth(survivingOrder?.confirmedAt);
  // Verify refund reconstruction when the captured order has no entitlement snapshot.
  await rows(store, 'billing_orders').updateOne({ _id: first.externalReference }, { $unset: { entitlement: '' } });
  evidence(first, { confirmedRefundedSatang: '5900' });
  first.status = 'REFUNDED';
  await event(first, 'payment.refunded', 'refund_first');
  assert.equal((await billing(surviving.checkoutSessionId!)).paidUntil, survivingExpiry);

  const team = await post('workspaces', 201, { name: 'MeCoin fixture team', type: 'group' });
  await post('billing/checkout', 403, { plan: 'team', workspaceId: team.body.id }, other.Cookie);
  await post('billing/checkout', 200, { plan: 'team', workspaceId: team.body.id });
  const teamOrder = [...payments.values()].at(-1)!;
  assert.equal(teamOrder.amountSatang, '29900');
  assert.equal(submitted.at(-1)?.description, 'MeTeam ทีม · 1 เดือน');
  teamOrder.status = 'EXPIRED';
  await event(teamOrder, 'payment.expired', 'team_expired');
  assert.equal((await billing(teamOrder.checkoutSessionId!)).checkoutClosed, 'expired');
  await post('billing/checkout', 200, { plan: 'team', workspaceId: team.body.id });
  const replacement = [...payments.values()].at(-1)!;
  const year = new Date().getUTCFullYear() + 1;
  // This is January 31 at 00:30 in Bangkok, still January 30 in UTC.
  const existingTeamExpiry = `${year}-01-30T17:30:00.000Z`;
  const februaryLastDay = new Date(Date.UTC(year, 2, 0)).getUTCDate();
  await rows(store, 'workspaces').updateOne({ _id: team.body.id }, { $set: { paidUntil: existingTeamExpiry } });
  replacement.status = 'SUCCEEDED';
  checkoutEnabled = false;
  await event(replacement, 'payment.succeeded', 'team_paid');
  assert.equal((await billing(replacement.checkoutSessionId!)).checkoutConfirmed, true);
  assert.equal((await billing(replacement.checkoutSessionId!)).checkoutEnabled, false);
  assert.equal((await rows(store, 'workspaces').findOne({ _id: team.body.id }))?.paidUntil,
    `${year}-02-${februaryLastDay - 1}T17:30:00.000Z`);
  await rows(store, 'workspaces').updateOne({ _id: team.body.id }, { $set: { teamProLifetime: true } });
  evidence(replacement, { confirmedRefundedSatang: '29900', paymentMethod: 'card' });
  replacement.status = 'REFUNDED';
  await event(replacement, 'payment.refunded', 'team_refunded');
  const refundedTeam = await rows(store, 'workspaces').findOne({ _id: team.body.id });
  assert.equal(refundedTeam?.paidUntil, existingTeamExpiry);
  assert.equal(refundedTeam?.teamProLifetime, true);

  checkoutEnabled = true;
  await post('billing/checkout', 200, { plan: 'individual' }, other.Cookie);
  const earlyRefund = [...payments.values()].at(-1)!;
  evidence(earlyRefund, { confirmedRefundedSatang: '5900' });
  earlyRefund.status = 'REFUNDED';
  await event(earlyRefund, 'payment.refunded', 'refund_before_success');
  assert.equal((await billing(earlyRefund.checkoutSessionId!, other.Cookie)).plan, 'free');
  assert.equal((await billing(earlyRefund.checkoutSessionId!, other.Cookie)).checkoutClosed, 'refunded');

  await post('billing/checkout', 200, { plan: 'individual' }, other.Cookie);
  const disputedPayment = [...payments.values()].at(-1)!;
  evidence(disputedPayment);
  disputedPayment.status = 'SUCCEEDED';
  await event(disputedPayment, 'payment.succeeded', 'disputed_order_paid');
  const disputedExpiry = (await billing(disputedPayment.checkoutSessionId!, other.Cookie)).paidUntil;
  evidence(disputedPayment, { disputeStatus: 'lost' });
  disputedPayment.status = 'REFUNDED';
  await event(disputedPayment, 'payment.refunded', 'lost_dispute_reported_as_refund');
  assert.equal((await billingOrder(disputedPayment))?.billingReviewReason, 'dispute');
  assert.equal((await billingOrder(disputedPayment))?.confirmedRefundedSatang, 0);
  assert.equal((await billing(disputedPayment.checkoutSessionId!, other.Cookie)).paidUntil, disputedExpiry);

  const pilot = await register('mecoin-live-pilot@example.test');
  const approvedTeam = (await post('workspaces', 201, { name: 'Live pilot team', type: 'group' }, pilot.Cookie)).body.id;
  const otherTeam = (await post('workspaces', 201, { name: 'Outside pilot', type: 'group' }, pilot.Cookie)).body.id;
  const pilotHeaders = { headers: { Cookie: pilot.Cookie } };
  const approvedTeamStatus = () => request('billing?workspace_id=' + approvedTeam, 200, pilotHeaders);
  config = { ...config, environment: 'PRODUCTION', origin: 'https://meteam-live.example.test',
    pilot: { userIds: new Set([pilot.id]), workspaceIds: new Set([approvedTeam]) } };
  const priorSubmissions = submitted.length;
  assert.equal((await request('billing', 200, { headers: { Cookie: other.Cookie } })).body.checkoutEnabled, false);
  await post('billing/checkout', 503, { plan: 'individual' }, other.Cookie);
  await post('billing/checkout', 503, { plan: 'team', workspaceId: approvedTeam }, other.Cookie);
  await post('billing/checkout', 503, { plan: 'team', workspaceId: otherTeam }, pilot.Cookie);
  const otherTeamResult = await request('billing?workspace_id=' + otherTeam, 200, pilotHeaders);
  assert.equal(otherTeamResult.body.checkoutProvider, 'mecoin');
  assert.equal(otherTeamResult.body.team.canCheckout, false);
  assert.equal(otherTeamResult.body.team.checkoutProvider, undefined);
  assert.equal((await approvedTeamStatus()).body.team.checkoutProvider, 'mecoin');
  assert.equal(submitted.length, priorSubmissions);

  await post('billing/checkout', 503, { plan: 'individual' }, pilot.Cookie);
  environment = 'PRODUCTION';
  await post('billing/checkout', 503, { plan: 'individual' }, pilot.Cookie);
  assert.equal(submitted.length, priorSubmissions);
  serviceDomain = 'meteam-live.example.test';
  const liveCheckout = await post('billing/checkout', 200, { plan: 'individual' }, pilot.Cookie);
  const liveOrder = [...payments.values()].at(-1)!;
  assert.match(liveCheckout.body.url, /cs_live_/);
  assert.equal((await post('billing/checkout', 200, { plan: 'individual' }, pilot.Cookie)).body.url, liveCheckout.body.url);
  assert.equal((await billingOrder(liveOrder))?.live, true);
  assert.equal((await billingOrder(liveOrder))?.userId, pilot.id);

  const membership = { userId: pilot.id, workspaceId: approvedTeam };
  await rows(store, 'members').updateOne(membership, { $set: { role: 'member' } });
  assert.equal((await approvedTeamStatus()).body.team.canCheckout, false);
  await post('billing/checkout', 403, { plan: 'team', workspaceId: approvedTeam }, pilot.Cookie);
  await rows(store, 'members').updateOne(membership, { $set: { role: 'owner' } });
  await rows(store, 'workspaces').updateOne({ _id: approvedTeam }, { $set: { teamProLifetime: true } });
  assert.equal((await approvedTeamStatus()).body.team.canCheckout, false);
  await post('billing/checkout', 409, { plan: 'team', workspaceId: approvedTeam }, pilot.Cookie);
  await rows(store, 'workspaces').updateOne({ _id: approvedTeam }, { $unset: { teamProLifetime: '' } });
  await post('billing/checkout', 200, { plan: 'team', workspaceId: approvedTeam }, pilot.Cookie);
  assert.equal([...payments.values()].at(-1)?.amountSatang, '29900');

  const liveSession = liveOrder.checkoutSessionId!;
  checkoutEnabled = false;
  assert.equal((await approvedTeamStatus()).body.team.canCheckout, false);
  await post('billing/checkout', 503, { plan: 'individual' }, pilot.Cookie);
  liveOrder.status = 'SUCCEEDED';
  liveOrder.checkoutSessionId = 'cs_test_wrong_environment';
  await event(liveOrder, 'payment.succeeded', 'wrong_checkout_environment', 500);
  assert.equal((await billing(liveSession, pilot.Cookie)).checkoutConfirmed, false);
  liveOrder.checkoutSessionId = liveSession;
  await event(liveOrder, 'payment.succeeded', 'live_paid_while_paused');
  const livePaid = await billing(liveSession, pilot.Cookie);
  assert.equal(livePaid.plan, 'individual');
  assert.equal(livePaid.checkoutConfirmed, true);
  await event(liveOrder, 'payment.succeeded', 'live_paid_while_paused');
  assert.equal((await billing(liveSession, pilot.Cookie)).paidUntil, livePaid.paidUntil);
  evidence(liveOrder, { confirmedRefundedSatang: '5900' });
  liveOrder.status = 'REFUNDED';
  await event(liveOrder, 'payment.refunded', 'live_full_refund');
  assert.equal((await billing(liveSession, pilot.Cookie)).plan, 'free');

  checkoutEnabled = true;
  config = { ...config, publicCheckout: true };
  const publicBuyer = await register('mecoin-public-buyer@example.test');
  const publicTeam = (await post('workspaces', 201, { name: 'Public checkout team', type: 'group' }, publicBuyer.Cookie)).body.id;
  const publicStatus = async () => (await request('billing?workspace_id=' + publicTeam, 200, {
    headers: { Cookie: publicBuyer.Cookie },
  })).body;
  const available = await publicStatus();
  assert.equal(available.checkoutProvider, 'mecoin');
  assert.equal(available.team.canCheckout, true);
  assert.equal(available.team.checkoutProvider, 'mecoin');

  const publicMembership = { userId: publicBuyer.id, workspaceId: publicTeam };
  await rows(store, 'members').updateOne(publicMembership, { $set: { role: 'member' } });
  assert.equal((await publicStatus()).team.canCheckout, false);
  await post('billing/checkout', 403, { plan: 'team', workspaceId: publicTeam }, publicBuyer.Cookie);
  await rows(store, 'members').updateOne(publicMembership, { $set: { role: 'owner' } });
  await rows(store, 'workspaces').updateOne({ _id: publicTeam }, { $set: { teamProLifetime: true } });
  assert.equal((await publicStatus()).team.canCheckout, false);
  await post('billing/checkout', 409, { plan: 'team', workspaceId: publicTeam }, publicBuyer.Cookie);
  await rows(store, 'workspaces').updateOne({ _id: publicTeam }, { $unset: { teamProLifetime: '' } });

  await post('billing/checkout', 200, { plan: 'individual' }, publicBuyer.Cookie);
  assert.equal(submitted.at(-1)?.amountSatang, 5900);
  await post('billing/checkout', 200, { plan: 'team', workspaceId: publicTeam }, publicBuyer.Cookie);
  assert.equal(submitted.at(-1)?.amountSatang, 29900);
  assert.equal(submitted.at(-1)?.description, 'MeTeam ทีม · 1 เดือน');
  assert.match(String(submitted.at(-1)?.productDescription), /สร้างได้ 50 โปรเจกต์ต่อพื้นที่ทีม.*สมาชิกใช้สิทธิ์ทีม/);
  assert.equal((await billingOrder([...payments.values()].at(-1)!))?.workspaceId, publicTeam);
});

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
          assert.equal(params.mode, 'payment');
          assert.equal(params.metadata?.plan, workspaceId ? 'me-team-team-monthly' : 'me-team-individual-monthly');
          assert.equal(params.line_items?.[0]?.price_data?.product_data?.name, `MeTeam ${workspaceId ? 'ทีม' : 'รายบุคคล'} · 1 เดือน`);
          assert.equal(params.line_items?.[0]?.price_data?.unit_amount, amount);
          assert.equal(params.line_items?.[0]?.price_data?.currency, 'thb');
          assert.match(params.line_items?.[0]?.price_data?.product_data?.description ?? '',
            workspaceId ? /สร้างได้ 50 โปรเจกต์ต่อพื้นที่ทีม/ : /สร้างได้ 10 โปรเจกต์/);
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
    body: JSON.stringify({ plan: 'individual', amount: 1, termMonths: 12 }),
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
  await event('checkout.session.completed', { ...paid, metadata: { plan: 'me-team-individual-annual' } });
  assert.equal((await request(firstStatus, 200, get)).body.checkoutConfirmed, false);
  await Promise.all([event('checkout.session.completed', paid), event('checkout.session.async_payment_succeeded', paid)]);
  const activated = (await request(firstStatus, 200, get)).body;
  assert.equal(activated.checkoutConfirmed, true);
  assert.equal(activated.plan, 'individual');
  assert.equal(activated.projectLimit, 10);
  assert.equal(activated.joinedLimit, null);
  const activatedOrder = await rows(store, 'billing_orders').findOne({ sessionId: first.id });
  assert.equal(activatedOrder?.termMonths, 1);
  assert.equal(activated.paidUntil, nextBangkokMonth(activatedOrder?.confirmedAt));
  assert.equal((await request(firstStatus, 200, { headers: other.headers })).body.checkoutConfirmed, false);

  await request('billing/checkout', 200, post);
  const second = sessions.get('cs_test_fixture2');
  const renewal = { ...second, status: 'complete' as const, payment_status: 'paid' as const };
  sessions.set(renewal.id, renewal);
  await event('checkout.session.completed', renewal);
  await event('checkout.session.completed', paid);
  assert.equal((await request(`billing?session_id=${renewal.id}`, 200, get)).body.paidUntil, nextBangkokMonth(activated.paidUntil));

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
  const teamActivation = await rows(store, 'billing_orders').findOne({ sessionId: teamPayment.id });
  assert.equal(teamPaid.team.paidUntil, nextBangkokMonth(teamActivation?.confirmedAt));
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

  const annual = { ...first, id: 'cs_test_annual', client_reference_id: 'annual-individual-order',
    metadata: { plan: 'me-team-individual-annual' }, url: 'https://checkout.stripe.com/pay/cs_test_annual' };
  await rows(store, 'billing_orders').insertOne({
    _id: annual.client_reference_id, userId: other.id, plan: 'individual', status: 'open', sessionId: annual.id,
    amount: 5900, live: false, origin: mock.origin, expiresAt: Math.floor(Date.now() / 1000) + 3600,
  });
  sessions.set(annual.id, annual);
  const blocked = await request('billing/checkout', 409, { ...post, headers: otherHeaders });
  assert.match(blocked.body.error, /รายปี/);
  const annualPaid = { ...annual, status: 'complete' as const, payment_status: 'paid' as const };
  sessions.set(annual.id, annualPaid);
  await event('checkout.session.completed', annualPaid);
  const annualOrder = await rows(store, 'billing_orders').findOne({ sessionId: annual.id });
  const annualExpiry = Date.parse(annualOrder?.paidUntil) - Date.parse(annualOrder?.confirmedAt);
  assert.ok(annualExpiry >= 365 * 86400000 && annualExpiry <= 366 * 86400000);
  assert.equal((await request(`billing?session_id=${annual.id}`, 200, otherGet)).body.checkoutConfirmed, true);
  const monthly = await request('billing/checkout', 200, { ...post, headers: otherHeaders });
  assert.notEqual(monthly.body.url, annual.url);
  const monthlySession = Array.from(sessions.values()).at(-1)!;
  const monthlyPaid = { ...monthlySession, status: 'complete' as const, payment_status: 'paid' as const };
  sessions.set(monthlyPaid.id, monthlyPaid);
  await event('checkout.session.completed', monthlyPaid);
  assert.equal((await request('billing', 200, otherGet)).body.paidUntil, nextBangkokMonth(annualOrder?.paidUntil));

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
