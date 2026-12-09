import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import Stripe from 'stripe';
import { atomic, rows, type Store } from './mongo.ts';
import { projectQuota } from './project-quota.ts';
import { readBytes } from './request.ts';
import { ApiError } from './tasks.ts';

const plan = 'me-team-plus-annual';
const priceBaht = 399;
const priceSatang = priceBaht * 100;
const currency = 'thb';
const checkoutLifetimeSeconds = 2 * 60 * 60;
const bangkokOffsetMilliseconds = 7 * 60 * 60 * 1000;
const sessionIdPattern = /^cs_(?:test|live)_[a-zA-Z0-9]{1,200}$/;

type Actor = { id: string; demo: boolean };
type CheckoutOrder = {
  _id: string;
  userId: string;
  status: 'open' | 'closed' | 'paid';
  origin: string;
  amount: number;
  live: boolean;
  expiresAt: number;
  sessionId?: string;
};

export type BillingConfig = {
  stripe: Pick<Stripe, 'checkout' | 'webhooks'>;
  webhookSecret: string;
  origin: string;
  live: boolean;
};

export function billingConfig(): BillingConfig | null {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  const base = URL.parse(process.env.APP_BASE_URL?.trim() || '');
  if (!key || !/^(?:sk|rk)_(test|live)_/.test(key) || !webhookSecret?.startsWith('whsec_') || !base) return null;
  const live = /^(?:sk|rk)_live_/.test(key);
  const localTest = !live && base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if (base.username || base.password || (base.protocol !== 'https:' && !localTest)) return null;
  return { stripe: new Stripe(key, { timeout: 10000, maxNetworkRetries: 1 }), webhookSecret, origin: base.origin, live };
}

const orders = (store: Store) => rows(store, 'billing_orders');

export async function billingStatus(store: Store, user: Actor, config: BillingConfig | null, sessionId: string | null) {
  const quota = await projectQuota(store, user.id);
  const status = { ...quota, priceBaht, checkoutEnabled: !user.demo && Boolean(config) };
  if (sessionId === null) return status;
  const confirmed = sessionIdPattern.test(sessionId) && await orders(store).findOne(
    { sessionId, userId: user.id, status: 'paid' }, { session: store.session, projection: { _id: 1 } },
  );
  return { ...status, checkoutConfirmed: Boolean(confirmed) };
}

async function reserveCheckout(store: Store, user: Actor, config: BillingConfig): Promise<CheckoutOrder> {
  return atomic(store, async tx => {
    const options = { session: tx.session };
    const users = rows(tx, 'users');
    const account = await users.findOne({ _id: user.id }, { ...options, projection: { billingOrderId: 1 } });
    if (!account) throw new ApiError(401, 'กรุณาเข้าสู่ระบบ');
    if (account.billingOrderId) {
      const current = await orders(tx).findOne({ _id: account.billingOrderId, userId: user.id, status: 'open' }, options);
      if (current) {
        if (current.live !== config.live) throw new ApiError(503, 'กรุณาติดต่อทีมงานเพื่อตรวจสอบรายการชำระเงินเดิม');
        return current as unknown as CheckoutOrder;
      }
    }
    const order: CheckoutOrder = {
      _id: randomUUID(), userId: user.id, status: 'open', origin: config.origin,
      amount: priceSatang, live: config.live, expiresAt: Math.floor(Date.now() / 1000) + checkoutLifetimeSeconds,
    };
    await users.updateOne({ _id: user.id }, { $set: { billingOrderId: order._id } }, options);
    await orders(tx).insertOne(order, options);
    return order;
  });
}

function matchesOrder(session: Stripe.Checkout.Session, order: CheckoutOrder) {
  return sessionIdPattern.test(session.id) && session.mode === 'payment' && session.livemode === order.live &&
    session.client_reference_id === order._id && session.metadata?.plan === plan &&
    session.currency === currency && session.amount_total === order.amount &&
    (!order.sessionId || order.sessionId === session.id);
}

function yearAfter(time: number) {
  const date = new Date(time + bangkokOffsetMilliseconds);
  const month = date.getUTCMonth();
  date.setUTCFullYear(date.getUTCFullYear() + 1);
  if (date.getUTCMonth() !== month) date.setUTCDate(0);
  return new Date(date.getTime() - bangkokOffsetMilliseconds).toISOString();
}

async function settleCheckout(store: Store, order: CheckoutOrder, session: Stripe.Checkout.Session) {
  if (!matchesOrder(session, order) || session.status !== 'complete' || session.payment_status !== 'paid') return;
  const now = Date.now();
  await atomic(store, async tx => {
    const options = { session: tx.session };
    const pending = await orders(tx).findOne({ _id: order._id, status: { $ne: 'paid' } }, options);
    if (!pending || (pending.sessionId && pending.sessionId !== session.id)) return;
    const users = rows(tx, 'users');
    const account = await users.findOne({ _id: order.userId }, { ...options, projection: { paidUntil: 1 } });
    if (!account) throw new Error('Billing account missing');
    const previousExpiry = Date.parse(account.paidUntil);
    const paidUntil = yearAfter(previousExpiry > now ? previousExpiry : now);
    await users.updateOne({ _id: order.userId }, { $set: { paidUntil } }, options);
    await orders(tx).updateOne({ _id: order._id }, { $set: {
      status: 'paid', sessionId: session.id, paidUntil, confirmedAt: new Date(now).toISOString(),
      paymentIntentId: typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id,
    } }, options);
  });
}

async function closeCheckout(store: Store, id: string) {
  await orders(store).updateOne({ _id: id, status: 'open' }, { $set: { status: 'closed' } });
}

async function checkoutSession(store: Store, config: BillingConfig, order: CheckoutOrder) {
  const sessions = config.stripe.checkout.sessions;
  if (order.sessionId) return sessions.retrieve(order.sessionId);
  const callback = `${order.origin}/workspace`;
  const session = await sessions.create({
    mode: 'payment', client_reference_id: order._id, metadata: { plan }, expires_at: order.expiresAt,
    success_url: `${callback}?billing=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${callback}?billing=cancelled`,
    adaptive_pricing: { enabled: false },
    line_items: [{ quantity: 1, price_data: {
      currency, unit_amount: order.amount, product_data: { name: 'MeTeam Plus · 1 ปี' },
    } }],
  }, { idempotencyKey: order._id });
  if (!matchesOrder(session, order)) throw new Error('Stripe checkout does not match billing order');
  await orders(store).updateOne({ _id: order._id, sessionId: { $exists: false } }, { $set: { sessionId: session.id } });
  return sessions.retrieve(session.id);
}

async function getOrCloseSession(store: Store, config: BillingConfig, order: CheckoutOrder) {
  try {
    const session = await checkoutSession(store, config, order);
    if (!matchesOrder(session, order)) throw new Error('Stripe checkout does not match billing order');
    if (session.status !== 'expired') return session;
  } catch (error) {
    // A replay of a request Stripe never processed can't create a session with a past expiry.
    const unused = !order.sessionId && order.expiresAt <= Math.floor(Date.now() / 1000) &&
      error instanceof Stripe.errors.StripeInvalidRequestError && error.param === 'expires_at';
    if (!unused) {
      console.error('MeTeam checkout unavailable', error instanceof Error ? error.name : 'UnknownError');
      throw new ApiError(503, 'ระบบชำระเงินไม่พร้อมชั่วคราว กรุณาลองอีกครั้ง');
    }
  }
  await closeCheckout(store, order._id);
  return null;
}

export async function beginCheckout(store: Store, user: Actor, config: BillingConfig | null) {
  if (user.demo) throw new ApiError(403, 'กรุณาเข้าสู่ระบบด้วยบัญชีจริง');
  if (!config) throw new ApiError(503, 'ระบบชำระเงินยังไม่เปิดใช้งาน');
  let order = await reserveCheckout(store, user, config);
  let session = await getOrCloseSession(store, config, order);
  if (!session) {
    order = await reserveCheckout(store, user, config);
    session = await getOrCloseSession(store, config, order);
  }
  if (session?.status === 'complete') {
    await settleCheckout(store, order, session);
    throw new ApiError(409, session.payment_status === 'paid'
      ? 'ยืนยันรายการชำระเงินแล้ว กรุณาตรวจสถานะแพ็กเกจ'
      : 'กำลังรอการยืนยันรายการชำระเงินเดิม');
  }
  if (session?.status !== 'open' || !session.url) throw new ApiError(503, 'สร้างลิงก์ชำระเงินไม่สำเร็จ กรุณาลองอีกครั้ง');
  return { url: session.url };
}

export async function receiveStripeEvent(store: Store, req: IncomingMessage, config: BillingConfig | null) {
  if (!config) throw new ApiError(503, 'ระบบชำระเงินยังไม่เปิดใช้งาน');
  const signature = req.headers['stripe-signature'];
  if (typeof signature !== 'string') throw new ApiError(400, 'ลายเซ็นการชำระเงินไม่ถูกต้อง');
  const payload = await readBytes(req, 256 * 1024);
  let event: Stripe.Event;
  try {
    event = config.stripe.webhooks.constructEvent(payload, signature, config.webhookSecret);
  } catch {
    throw new ApiError(400, 'ลายเซ็นการชำระเงินไม่ถูกต้อง');
  }
  if (event.livemode !== config.live) return;
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
    case 'checkout.session.expired':
    case 'checkout.session.async_payment_failed': {
      const session = event.data.object;
      if (session.metadata?.plan !== plan || !session.client_reference_id) return;
      const order = await orders(store).findOne({ _id: session.client_reference_id }) as unknown as CheckoutOrder | null;
      if (!order || !matchesOrder(session, order) || order.status === 'paid') return;
      if (event.type === 'checkout.session.expired' || event.type === 'checkout.session.async_payment_failed') {
        await closeCheckout(store, order._id);
      } else if (session.payment_status === 'paid') {
        const verified = await config.stripe.checkout.sessions.retrieve(session.id);
        if (!matchesOrder(verified, order) || verified.status !== 'complete' || verified.payment_status !== 'paid') {
          throw new Error('Stripe payment confirmation could not be verified');
        }
        await settleCheckout(store, order, verified);
      }
    }
  }
}
