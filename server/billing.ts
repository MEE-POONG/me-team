import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import Stripe from 'stripe';
import { accountBillingPlan, billingPlans, type BillingStatus, type CheckoutPlan } from '../shared/billing-plans.ts';
import { atomic, rows, type Store } from './mongo.ts';
import { projectQuota, teamProjectQuota } from './project-quota.ts';
import { readBytes } from './request.ts';
import { ApiError, choice, idField } from './task-validation.ts';

const stripePlans = {
  individual: 'me-team-individual-annual',
  team: 'me-team-team-annual',
  legacy_plus: 'me-team-plus-annual',
};
const currency = 'thb';
const checkoutLifetimeSeconds = 2 * 60 * 60;
const bangkokOffsetMilliseconds = 7 * 60 * 60 * 1000;
const sessionIdPattern = /^cs_(?:test|live)_[a-zA-Z0-9]{1,200}$/;

type Actor = { id: string; demo: boolean };
type TeamWorkspace = { _id: string; name: string; paidUntil?: string; teamProLifetime?: boolean };
type CheckoutOrder = {
  _id: string;
  userId: string;
  status: 'open' | 'closed' | 'paid';
  origin: string;
  amount: number;
  live: boolean;
  expiresAt: number;
  sessionId?: string;
  plan?: CheckoutPlan | 'legacy_plus';
  workspaceId?: string;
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

async function teamWorkspace(store: Store, userId: string, workspaceId: string) {
  const session = store.session;
  const member = await rows(store, 'members').findOne({ userId, workspaceId }, { session, projection: { role: 1 } });
  if (!member) return null;
  const workspace = await rows(store, 'workspaces').findOne<TeamWorkspace>({ _id: workspaceId, type: 'group' },
    { session, projection: { name: 1, paidUntil: 1, teamProLifetime: 1 } });
  return workspace ? { workspace, owner: member.role === 'owner' } : null;
}

export async function billingStatus(store: Store, user: Actor, config: BillingConfig | null,
  sessionId: string | null, workspaceId: string | null): Promise<BillingStatus> {
  const quota = await projectQuota(store, user.id);
  const checkoutEnabled = !user.demo && Boolean(config);
  const status: BillingStatus = { ...quota, checkoutEnabled };
  if (workspaceId) {
    const team = await teamWorkspace(store, user.id, idField(workspaceId));
    if (team) status.team = {
      ...await teamProjectQuota(store, team.workspace),
      workspaceId: team.workspace._id, name: team.workspace.name,
      canCheckout: checkoutEnabled && team.owner && team.workspace.teamProLifetime !== true,
    };
  }
  if (sessionId === null) return status;
  const paidOrder = sessionIdPattern.test(sessionId) && await orders(store).findOne(
    { sessionId, userId: user.id, status: 'paid' }, { session: store.session, projection: { plan: 1, paidUntil: 1 } },
  );
  if (paidOrder && paidOrder.plan === 'team' && !paidOrder.paidUntil) {
    return { ...status, checkoutConfirmed: false, checkoutWorkspaceMissing: true };
  }
  return { ...status, checkoutConfirmed: Boolean(paidOrder) };
}

async function reserveCheckout(store: Store, user: Actor, config: BillingConfig, plan: CheckoutPlan,
  workspaceId: string | null): Promise<CheckoutOrder> {
  return atomic(store, async tx => {
    const options = { session: tx.session };
    const account = await rows(tx, 'users').findOneAndUpdate({ _id: user.id }, { $inc: { billingCheckoutVersion: 1 } },
      { ...options, projection: { paidUntil: 1, individualPaidUntil: 1 } });
    if (!account) throw new ApiError(401, 'กรุณาเข้าสู่ระบบ');
    if (workspaceId) {
      const team = await teamWorkspace(tx, user.id, workspaceId);
      if (!team?.owner) throw new ApiError(403, 'เฉพาะเจ้าของพื้นที่ทีมเท่านั้นที่ชำระค่าแพ็กเกจทีมได้');
      if (team.workspace.teamProLifetime === true) throw new ApiError(409, 'ทีมนี้ได้รับสิทธิ์ Pro ถาวรแล้ว');
    } else if (accountBillingPlan(account).plan === 'legacy_plus') {
      throw new ApiError(409, 'บัญชียังมีสิทธิ์ MeTeam Plus กรุณาเลือกแพ็กเกจรายบุคคลหลังสิทธิ์เดิมหมดอายุ');
    }
    const current = await orders(tx).findOne<CheckoutOrder>(
      { userId: user.id, plan, workspaceId, status: 'open' }, options,
    );
    if (current) {
      if (current.live !== config.live) throw new ApiError(503, 'กรุณาติดต่อทีมงานเพื่อตรวจสอบรายการชำระเงินเดิม');
      return current;
    }
    const order: CheckoutOrder = {
      _id: randomUUID(), userId: user.id, status: 'open', origin: config.origin, plan,
      ...(workspaceId ? { workspaceId } : {}),
      amount: billingPlans[plan].priceBaht * 100, live: config.live,
      expiresAt: Math.floor(Date.now() / 1000) + checkoutLifetimeSeconds,
    };
    await orders(tx).insertOne(order, options);
    return order;
  });
}

function matchesOrder(session: Stripe.Checkout.Session, order: CheckoutOrder) {
  const plan = order.plan ?? 'legacy_plus';
  return sessionIdPattern.test(session.id) && session.mode === 'payment' && session.livemode === order.live &&
    session.client_reference_id === order._id && session.metadata?.plan === stripePlans[plan] &&
    (plan !== 'team' || Boolean(order.workspaceId && session.metadata.workspaceId === order.workspaceId)) &&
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
    const team = order.plan === 'team';
    const field = order.plan === 'individual' ? 'individualPaidUntil' : 'paidUntil';
    const entitlements = rows(tx, team ? 'workspaces' : 'users');
    const filter = team ? { _id: order.workspaceId, type: 'group' } : { _id: order.userId };
    const target = await entitlements.findOne(filter, { ...options, projection: { [field]: 1, paidUntil: 1 } });
    if (!target && !team) throw new Error('Billing account missing');
    // Keep the payment visible for reconciliation even if a team was deleted during checkout.
    let paidUntil: string | null = null;
    if (target) {
      const previousExpiry = Date.parse(target[field]);
      const legacyExpiry = order.plan === 'individual' ? Date.parse(target.paidUntil) : 0;
      const startsAfter = Math.max(previousExpiry || 0, legacyExpiry || 0, now);
      paidUntil = yearAfter(startsAfter);
      await entitlements.updateOne(filter, { $set: { [field]: paidUntil } }, options);
    }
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
  const plan = order.plan ?? 'legacy_plus';
  const callback = `${order.origin}/workspace`;
  const workspace = order.workspaceId ? `&${new URLSearchParams({ workspace_id: order.workspaceId })}` : '';
  const session = await sessions.create({
    mode: 'payment', client_reference_id: order._id, expires_at: order.expiresAt,
    metadata: { plan: stripePlans[plan], ...(order.workspaceId ? { workspaceId: order.workspaceId } : {}) },
    success_url: `${callback}?billing=success&session_id={CHECKOUT_SESSION_ID}${workspace}`,
    cancel_url: `${callback}?billing=cancelled${workspace}`,
    adaptive_pricing: { enabled: false },
    line_items: [{ quantity: 1, price_data: {
      currency, unit_amount: order.amount,
      product_data: { name: `${plan === 'legacy_plus' ? billingPlans[plan].label : `MeTeam ${billingPlans[plan].label}`} · 1 ปี` },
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

export async function beginCheckout(store: Store, user: Actor, config: BillingConfig | null, input: Record<string, unknown>) {
  if (user.demo) throw new ApiError(403, 'กรุณาเข้าสู่ระบบด้วยบัญชีจริง');
  if (!config) throw new ApiError(503, 'ระบบชำระเงินยังไม่เปิดใช้งาน');
  const plan = choice(input.plan, ['individual', 'team'] as const);
  const workspaceId = plan === 'team' ? idField(input.workspaceId) : null;
  let order = await reserveCheckout(store, user, config, plan, workspaceId);
  let session = await getOrCloseSession(store, config, order);
  if (!session) {
    order = await reserveCheckout(store, user, config, plan, workspaceId);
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
      if (!session.client_reference_id) return;
      const order = await orders(store).findOne<CheckoutOrder>({ _id: session.client_reference_id });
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
