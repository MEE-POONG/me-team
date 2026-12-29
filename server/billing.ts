import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import Stripe from 'stripe';
import { accountBillingPlan, billingPlans, checkoutPlanBenefits, checkoutTermMonths, checkoutTermText, type BillingStatus, type CheckoutPlan } from '../shared/billing-plans.ts';
import { grantBillingTerm, refundBillingTerm, type EntitlementOrder } from './billing-entitlements.ts';
import { hostedCheckoutUrl, meCoinClient, readMeCoinEvent, type MeCoinConfig, type MeCoinPayment } from './me-coin-billing.ts';
import { atomic, rows, type Store } from './mongo.ts';
import { projectQuota, teamProjectQuota } from './project-quota.ts';
import { readBytes } from './request.ts';
import { ApiError, choice, idField } from './task-validation.ts';

const stripePlans = {
  individual: 'me-team-individual',
  team: 'me-team-team',
  legacy_plus: 'me-team-plus',
};
const currency = 'thb';
const checkoutLifetimeSeconds = 2 * 60 * 60;
const sessionIdPattern = /^cs_(?:test|live)_[a-zA-Z0-9]{1,200}$/;

type Actor = { id: string; demo: boolean };
type TeamWorkspace = { _id: string; name: string; paidUntil?: string; teamProLifetime?: boolean };
type CheckoutClosed = 'failed' | 'expired' | 'cancelled';
type CheckoutTarget = { origin: string; live: boolean; provider?: 'mecoin' };
type CheckoutOrder = EntitlementOrder & {
  status: 'open' | 'closed' | 'paid';
  origin: string;
  amount: number;
  live: boolean;
  expiresAt: number;
  sessionId?: string;
  provider?: CheckoutTarget['provider'];
  productDescription?: string;
  meCoinReference?: string;
  meCoinEventId?: string;
  meCoinObservedAt?: string;
  meCoinDisputeStatus?: string | null;
  paymentIntentId?: string;
  stripeChargeId?: string;
  stripeBalanceTransactionId?: string | null;
  paymentMethod?: string | null;
  processingFeeSatang?: number | null;
  confirmedRefundedSatang?: number;
  refundPending?: boolean;
  refundFailed?: boolean;
  billingReviewReason?: string | null;
  closeReason?: CheckoutClosed;
  createdAt?: string;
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

function checkoutTarget(user: Actor, workspaceId: string | null, stripe: BillingConfig | null, meCoin: MeCoinConfig | null): CheckoutTarget | null {
  if (user.demo) return null;
  if (!meCoin) return stripe;
  if (meCoin.environment === 'SANDBOX') {
    if (stripe?.live) return null;
    return meCoin.checkoutEnabled ? { origin: meCoin.origin, live: false, provider: 'mecoin' } : stripe;
  }
  const inPilot = meCoin.pilot.userIds.has(user.id) && (!workspaceId || meCoin.pilot.workspaceIds.has(workspaceId));
  if (meCoin.publicCheckout || inPilot) {
    return meCoin.checkoutEnabled ? { origin: meCoin.origin, live: true, provider: 'mecoin' } : null;
  }
  return stripe?.live ? stripe : null;
}

export async function billingStatus(store: Store, user: Actor, config: BillingConfig | null,
  sessionId: string | null, workspaceId: string | null, meCoin: MeCoinConfig | null = null): Promise<BillingStatus> {
  const quota = await projectQuota(store, user.id);
  const accountCheckout = checkoutTarget(user, null, config, meCoin);
  const status: BillingStatus = {
    ...quota, checkoutEnabled: Boolean(accountCheckout),
    ...(accountCheckout?.provider ? { checkoutProvider: accountCheckout.provider } : {}),
  };
  if (workspaceId) {
    const team = await teamWorkspace(store, user.id, idField(workspaceId));
    if (team) {
      const teamCheckout = team.owner && team.workspace.teamProLifetime !== true
        ? checkoutTarget(user, team.workspace._id, config, meCoin)
        : null;
      status.team = {
        ...await teamProjectQuota(store, team.workspace),
        workspaceId: team.workspace._id, name: team.workspace.name,
        canCheckout: Boolean(teamCheckout),
        ...(teamCheckout?.provider ? { checkoutProvider: teamCheckout.provider } : {}),
      };
    }
  }
  if (sessionId === null) return status;
  const order = sessionIdPattern.test(sessionId) && await orders(store).findOne<CheckoutOrder>(
    { sessionId, userId: user.id }, { session: store.session, projection: {
      status: 1, plan: 1, paidUntil: 1, closeReason: 1, amount: 1, confirmedRefundedSatang: 1, refundAppliedAt: 1,
    } },
  );
  if (order && (order.refundAppliedAt || (typeof order.confirmedRefundedSatang === 'number' && order.confirmedRefundedSatang === order.amount))) {
    return { ...status, checkoutConfirmed: false, checkoutClosed: 'refunded' };
  }
  if (order && order.status === 'closed' && order.closeReason) {
    return { ...status, checkoutConfirmed: false, checkoutClosed: order.closeReason };
  }
  if (order && order.status === 'paid' && order.plan === 'team' && !order.paidUntil) {
    return { ...status, checkoutConfirmed: false, checkoutWorkspaceMissing: true };
  }
  return { ...status, checkoutConfirmed: Boolean(order && order.status === 'paid') };
}

async function reserveCheckout(store: Store, user: Actor, config: CheckoutTarget, plan: CheckoutPlan,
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
      termMonths: checkoutTermMonths,
      ...(config.provider ? { provider: config.provider } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      amount: billingPlans[plan].priceBaht * 100, live: config.live,
      productDescription: [...checkoutPlanBenefits(plan), checkoutTermText].join(' · '),
      createdAt: new Date().toISOString(),
      expiresAt: Math.floor(Date.now() / 1000) + checkoutLifetimeSeconds,
    };
    await orders(tx).insertOne(order, options);
    return order;
  });
}

function stripePlan(order: CheckoutOrder) {
  return `${stripePlans[order.plan ?? 'legacy_plus']}-${order.termMonths === undefined ? 'annual' : 'monthly'}`;
}

function matchesOrder(session: Stripe.Checkout.Session, order: CheckoutOrder) {
  const plan = order.plan ?? 'legacy_plus';
  return !order.provider && sessionIdPattern.test(session.id) && session.mode === 'payment' && session.livemode === order.live &&
    session.client_reference_id === order._id && session.metadata?.plan === stripePlan(order) &&
    (plan !== 'team' || Boolean(order.workspaceId && session.metadata.workspaceId === order.workspaceId)) &&
    session.currency === currency && session.amount_total === order.amount &&
    (!order.sessionId || order.sessionId === session.id);
}

async function settleCheckout(store: Store, order: CheckoutOrder, session: Stripe.Checkout.Session) {
  if (!matchesOrder(session, order) || session.status !== 'complete' || session.payment_status !== 'paid') return;
  await settleOrder(store, order, {
    sessionId: session.id,
    paymentIntentId: typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id,
  });
}

async function settleOrder(store: Store, order: CheckoutOrder, proof: {
  sessionId: string;
  paymentIntentId?: string;
  meCoinReference?: string;
  meCoinEventId?: string;
}) {
  const now = Date.now();
  await atomic(store, async tx => {
    const options = { session: tx.session };
    const pending = await orders(tx).findOne<CheckoutOrder>({ _id: order._id, status: { $ne: 'paid' } }, options);
    if (!pending || pending.provider !== order.provider || pending.live !== order.live || (pending.sessionId && pending.sessionId !== proof.sessionId) ||
        pending.meCoinReference !== proof.meCoinReference) return;
    const term = await grantBillingTerm(tx, pending, now);
    await orders(tx).updateOne({ _id: order._id }, { $set: {
      ...proof, ...term, status: 'paid', confirmedAt: new Date(now).toISOString(),
      ...(proof.meCoinReference ? { billingReviewReason: null } : {}),
    } }, options);
  });
}

async function closeCheckout(store: Store, id: string, closeReason: CheckoutClosed, meCoinEventId?: string) {
  await orders(store).updateOne({ _id: id, status: 'open' },
    { $set: { status: 'closed', closeReason, ...(meCoinEventId ? { meCoinEventId } : {}) } });
}

function checkoutDescription(order: CheckoutOrder) {
  const plan = order.plan ?? 'legacy_plus';
  const label = billingPlans[plan].label;
  const duration = order.termMonths === undefined ? '1 ปี' : `${order.termMonths} เดือน`;
  return `${plan === 'legacy_plus' ? label : `MeTeam ${label}`} · ${duration}`;
}

function checkoutReturnUrls(order: CheckoutOrder) {
  const callback = `${order.origin}/workspace`;
  const workspace = order.workspaceId ? `&${new URLSearchParams({ workspace_id: order.workspaceId })}` : '';
  return {
    successUrl: `${callback}?billing=success&session_id={CHECKOUT_SESSION_ID}${workspace}`,
    cancelUrl: `${callback}?billing=cancelled${workspace}`,
  };
}

async function checkoutSession(store: Store, config: BillingConfig, order: CheckoutOrder) {
  const sessions = config.stripe.checkout.sessions;
  if (order.sessionId) return sessions.retrieve(order.sessionId);
  const { successUrl, cancelUrl } = checkoutReturnUrls(order);
  const session = await sessions.create({
    mode: 'payment', client_reference_id: order._id, expires_at: order.expiresAt,
    metadata: { plan: stripePlan(order), ...(order.workspaceId ? { workspaceId: order.workspaceId } : {}) },
    success_url: successUrl,
    cancel_url: cancelUrl,
    adaptive_pricing: { enabled: false },
    line_items: [{ quantity: 1, price_data: {
      currency, unit_amount: order.amount,
      product_data: {
        name: checkoutDescription(order),
        ...(order.productDescription ? { description: order.productDescription } : {}),
      },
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
  await closeCheckout(store, order._id, 'expired');
  return null;
}

async function continueStripeCheckout(store: Store, config: BillingConfig | null, order: CheckoutOrder) {
  if (!config || config.live !== order.live) throw new ApiError(503, 'กรุณาติดต่อทีมงานเพื่อตรวจสอบรายการชำระเงินเดิม');
  const session = await getOrCloseSession(store, config, order);
  if (!session) return null;
  if (session.status === 'complete') {
    await settleCheckout(store, order, session);
    throw new ApiError(409, session.payment_status === 'paid'
      ? 'ยืนยันรายการชำระเงินแล้ว กรุณาตรวจสถานะแพ็กเกจ'
      : 'กำลังรอการยืนยันรายการชำระเงินเดิม');
  }
  if (session.status !== 'open' || !session.url) throw new ApiError(503, 'สร้างลิงก์ชำระเงินไม่สำเร็จ กรุณาลองอีกครั้ง');
  return { url: session.url };
}

const meCoinCloseReasons: Partial<Record<MeCoinPayment['status'], CheckoutClosed>> = {
  FAILED: 'failed', EXPIRED: 'expired', CANCELLED: 'cancelled',
};

const meCoinAdjustments = new Set<MeCoinPayment['status']>(['REFUNDED', 'PARTIALLY_REFUNDED', 'DISPUTED']);

async function reconcileMeCoinOrder(store: Store, id: string, payment: MeCoinPayment, eventId?: string) {
  const verified = payment.reconciliation;
  await atomic(store, async tx => {
    const options = { session: tx.session };
    const order = await orders(tx).findOne<CheckoutOrder>({ _id: id }, options);
    if (!order || (verified && order.meCoinObservedAt && verified.observedAt < order.meCoinObservedAt) ||
        (!verified && order.meCoinObservedAt)) return;
    const refunded = Math.max(order.confirmedRefundedSatang ?? 0, verified?.confirmedRefundedSatang ?? 0);
    const disputeStatus = verified?.disputeStatus ?? order.meCoinDisputeStatus ?? null;
    const disputed = Boolean(disputeStatus || payment.status === 'DISPUTED');
    const full = Boolean(verified && verified.confirmedRefundedSatang === order.amount && !disputed && !verified.refundPending);
    let reviewReason: string | null = null;
    if (disputed) reviewReason = 'dispute';
    else if (verified?.refundPending) reviewReason = 'refund_pending';
    else if (refunded > 0 && refunded < order.amount) reviewReason = 'partial_refund';
    else if (!full && verified?.refundFailed) reviewReason = 'refund_failed';
    else if (!full && meCoinAdjustments.has(payment.status)) reviewReason = 'refund_unverified';

    const at = new Date().toISOString();
    let refundEffect = null;
    if (full && !order.refundAppliedAt) {
      if (order.status === 'paid') {
        refundEffect = await refundBillingTerm(tx, order, at);
        if (!refundEffect) reviewReason = 'entitlement_history';
      } else {
        // A fully refunded charge found before its success notification never grants a term.
        refundEffect = { refundAppliedAt: at, refundExpiryBefore: null, refundExpiryAfter: null };
      }
    } else if (verified && order.status !== 'paid' && payment.checkoutSessionId) {
      await settleOrder(tx, order, { sessionId: payment.checkoutSessionId, meCoinReference: payment.reference });
    }
    const revisionChanged = reviewReason !== (order.billingReviewReason ?? null) ||
      (verified && (refunded !== order.confirmedRefundedSatang || disputeStatus !== order.meCoinDisputeStatus ||
        verified.refundPending !== order.refundPending || verified.refundFailed !== order.refundFailed));
    await orders(tx).updateOne({ _id: id }, { $set: {
      ...(eventId ? { meCoinEventId: eventId } : {}),
      meCoinStatus: payment.status,
      billingReviewReason: reviewReason,
      ...(revisionChanged ? { billingReviewRevision: eventId ?? at } : {}),
      ...(refundEffect ? { ...refundEffect, refundEventId: eventId ?? null } : {}),
      ...(full && order.status !== 'paid' ? {
        status: 'paid', paidUntil: null, confirmedAt: payment.completedAt ?? at,
      } : {}),
      ...(verified ? {
        meCoinObservedAt: verified.observedAt,
        paymentIntentId: verified.paymentIntentId,
        stripeChargeId: verified.chargeId,
        stripeBalanceTransactionId: verified.balanceTransactionId ?? order.stripeBalanceTransactionId ?? null,
        paymentMethod: verified.paymentMethod ?? order.paymentMethod ?? null,
        processingFeeSatang: verified.processingFeeSatang ?? order.processingFeeSatang ?? null,
        confirmedRefundedSatang: refunded,
        meCoinDisputeStatus: disputeStatus,
        refundPending: verified.refundPending,
        refundFailed: verified.refundFailed,
      } : {}),
    } }, options);
  });
}

async function applyMeCoinPayment(store: Store, order: CheckoutOrder, payment: MeCoinPayment, live: boolean, eventId?: string) {
  const sessionId = payment.checkoutSessionId;
  const verified = payment.reconciliation;
  if (order.provider !== 'mecoin' || order.live !== live || payment.externalReference !== order._id ||
      payment.amountSatang !== order.amount || (verified?.confirmedRefundedSatang ?? 0) > order.amount ||
      (verified && ((order.paymentIntentId && verified.paymentIntentId !== order.paymentIntentId) ||
        (order.stripeChargeId && verified.chargeId !== order.stripeChargeId))) ||
      (order.sessionId && sessionId !== order.sessionId) || ((verified || payment.status === 'SUCCEEDED') && !sessionId)) {
    if (eventId && order.provider === 'mecoin' && order.live === live && order.meCoinReference === payment.reference) {
      await orders(store).updateOne({ _id: order._id }, { $set: {
        billingReviewReason: 'payment_mismatch', billingReviewRevision: eventId,
      } });
    }
    throw new Error('MeCoin payment does not match billing order');
  }
  const linked = await orders(store).updateOne({
    _id: order._id, provider: 'mecoin', live, meCoinReference: { $in: [null, payment.reference] },
    sessionId: sessionId ? { $in: [null, sessionId] } : { $exists: false },
  }, { $set: { meCoinReference: payment.reference, ...(sessionId ? { sessionId } : {}) } });
  if (!linked.matchedCount) throw new Error('MeCoin payment identifiers do not match billing order');
  if (payment.reconciliation || meCoinAdjustments.has(payment.status)) {
    await reconcileMeCoinOrder(store, order._id, payment, eventId);
    return;
  }
  if (payment.status === 'SUCCEEDED' && sessionId) {
    await settleOrder(store, order, { sessionId, meCoinReference: payment.reference, ...(eventId ? { meCoinEventId: eventId } : {}) });
    return;
  }
  const closeReason = meCoinCloseReasons[payment.status];
  if (closeReason) await closeCheckout(store, order._id, closeReason, eventId);
}

async function continueMeCoinCheckout(store: Store, config: MeCoinConfig | null, order: CheckoutOrder, selected: boolean) {
  if (!config || (config.environment === 'PRODUCTION') !== order.live) {
    throw new ApiError(503, 'กรุณาติดต่อทีมงานเพื่อตรวจสอบรายการชำระเงินเดิม');
  }
  const canContinue = config.checkoutEnabled && selected;
  const client = meCoinClient(config);
  let payment: MeCoinPayment;
  try {
    const existing = order.meCoinReference ? await client.readPayment(order.meCoinReference) : await client.findCheckout(order._id);
    if (!existing || (!existing.checkoutSessionId && ['CREATED', 'FAILED'].includes(existing.status))) {
      if (existing && (existing.externalReference !== order._id || existing.amountSatang !== order.amount)) {
        throw new Error('MeCoin checkout does not match billing order');
      }
      if (order.expiresAt * 1000 <= Date.now() + 30 * 60 * 1000) {
        await closeCheckout(store, order._id, 'expired');
        return null;
      }
      if (!canContinue) throw new ApiError(409, 'รายการชำระเงินเดิมอยู่ระหว่างตรวจสอบ กรุณาลองอีกครั้ง');
      try {
        payment = await client.createCheckout(order._id, {
          ...checkoutReturnUrls(order),
          amountSatang: order.amount,
          description: checkoutDescription(order),
          ...(order.productDescription ? { productDescription: order.productDescription } : {}),
          checkoutExpiresAt: new Date(order.expiresAt * 1000).toISOString().replace('.000Z', 'Z'),
        });
      } catch (error) {
        const recovered = await client.findCheckout(order._id).catch(() => null);
        if (!recovered?.checkoutSessionId) throw error;
        payment = recovered;
      }
    } else payment = existing;
    await applyMeCoinPayment(store, order, payment, order.live);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    console.error('MeTeam MeCoin checkout unavailable', error instanceof Error ? error.name : 'UnknownError');
    throw new ApiError(503, 'ระบบชำระเงินไม่พร้อมชั่วคราว กรุณาลองอีกครั้ง');
  }
  if (meCoinCloseReasons[payment.status]) return null;
  if (payment.status === 'SUCCEEDED') throw new ApiError(409, 'ยืนยันรายการชำระเงินแล้ว กรุณาตรวจสถานะแพ็กเกจ');
  if (['PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED'].includes(payment.status)) {
    throw new ApiError(409, 'รายการชำระเงินอยู่ระหว่างตรวจสอบ กรุณาติดต่อทีมงาน');
  }
  if (!canContinue) throw new ApiError(409, 'รายการชำระเงินเดิมอยู่ระหว่างตรวจสอบ กรุณาลองอีกครั้ง');
  if (order.expiresAt * 1000 <= Date.now()) throw new ApiError(409, 'กำลังรอการยืนยันรายการชำระเงินเดิม');
  const url = payment.checkoutSessionId && hostedCheckoutUrl(payment.checkoutUrl, payment.checkoutSessionId);
  if (!url) throw new ApiError(503, 'สร้างลิงก์ชำระเงินไม่สำเร็จ กรุณาลองอีกครั้ง');
  return { url };
}

export async function beginCheckout(store: Store, user: Actor, config: BillingConfig | null,
  input: Record<string, unknown>, meCoin: MeCoinConfig | null = null) {
  if (user.demo) throw new ApiError(403, 'กรุณาเข้าสู่ระบบด้วยบัญชีจริง');
  const plan = choice(input.plan, ['individual', 'team'] as const);
  const workspaceId = plan === 'team' ? idField(input.workspaceId) : null;
  const target = checkoutTarget(user, workspaceId, config, meCoin);
  if (!target) throw new ApiError(503, 'ระบบชำระเงินยังไม่เปิดใช้งาน');
  for (let attempt = 0; attempt < 2; attempt++) {
    const order = await reserveCheckout(store, user, target, plan, workspaceId);
    const result = order.provider === 'mecoin'
      ? await continueMeCoinCheckout(store, meCoin, order, target.provider === 'mecoin')
      : await continueStripeCheckout(store, config, order);
    if (!result) continue;
    if (order.termMonths === undefined) {
      throw new ApiError(409, 'มีรายการชำระแพ็กเกจรายปีค้างอยู่ กรุณาตรวจสถานะหรือลองอีกครั้งหลังรายการหมดอายุ');
    }
    return result;
  }
  throw new ApiError(503, 'สร้างลิงก์ชำระเงินไม่สำเร็จ กรุณาลองอีกครั้ง');
}

export async function receiveMeCoinBillingEvent(store: Store, req: IncomingMessage, config: MeCoinConfig | null) {
  if (!config) throw new ApiError(503, 'ระบบชำระเงินยังไม่เปิดใช้งาน');
  const event = await readMeCoinEvent(req, config.webhookSecret);
  if (!['payment.succeeded', 'payment.failed', 'payment.expired', 'payment.cancelled', 'payment.partially_refunded',
    'payment.refunded', 'payment.disputed', 'payment.refund_updated'].includes(event.type)) return;
  const live = config.environment === 'PRODUCTION';
  const meCoinOrders = { provider: 'mecoin', live } as const;
  const reference = event.data.payment.reference;
  const known = await orders(store).findOne<CheckoutOrder>({ ...meCoinOrders, meCoinReference: reference });
  if (known?.meCoinEventId === event.id) return;
  // A webhook can arrive before the response that links its reference to the local order.
  const payment = await meCoinClient(config).readPayment(reference, true);
  if (payment.reference !== reference) throw new Error('MeCoin webhook reference mismatch');
  const order = known ?? await orders(store).findOne<CheckoutOrder>({ ...meCoinOrders, _id: payment.externalReference });
  if (!order) return;
  if (event.type === 'payment.refund_updated' && !payment.reconciliation) {
    throw new Error('MeCoin refund details could not be verified');
  }
  if (event.type === 'payment.succeeded' && !payment.reconciliation && ['CREATED', 'REQUIRES_ACTION', 'PROCESSING'].includes(payment.status)) {
    throw new Error('MeCoin payment confirmation could not be verified');
  }
  await applyMeCoinPayment(store, order, payment, live, event.id);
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
        await closeCheckout(store, order._id, event.type === 'checkout.session.expired' ? 'expired' : 'failed');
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
