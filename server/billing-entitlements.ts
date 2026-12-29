import type { CheckoutPlan } from '../shared/billing-plans.ts';
import { rows, type Store } from './mongo.ts';

type Term = { sequence: number | null; before: string | null; after: string | null; legacyFloor: string | null };
export type EntitlementOrder = {
  _id: string;
  userId: string;
  plan?: CheckoutPlan | 'legacy_plus';
  workspaceId?: string;
  termMonths?: number; // Orders created before monthly billing were annual.
  paidUntil?: string | null;
  confirmedAt?: string;
  entitlement?: Term;
  refundAppliedAt?: string;
};

const bangkokOffset = 7 * 60 * 60 * 1000;
const milliseconds = (value: unknown) => typeof value === 'string' ? Date.parse(value) || 0 : 0;
const expiry = (value: unknown) => milliseconds(value) ? new Date(milliseconds(value)).toISOString() : null;

function termExpiry(order: EntitlementOrder, time: number) {
  const date = new Date(time + bangkokOffset);
  const month = date.getUTCMonth() + (order.termMonths ?? 12);
  date.setUTCMonth(month);
  if (date.getUTCMonth() !== month % 12) date.setUTCDate(0);
  return new Date(date.getTime() - bangkokOffset).toISOString();
}

function ownerFor(store: Store, order: EntitlementOrder) {
  const team = order.plan === 'team';
  const field = order.plan === 'individual' ? 'individualPaidUntil' : 'paidUntil';
  const revision = field === 'individualPaidUntil' ? 'individualBillingSequence' : 'billingSequence';
  const entitlements = rows(store, team ? 'workspaces' : 'users');
  const filter = team ? { _id: order.workspaceId, type: 'group' } : { _id: order.userId };
  return { field, revision, entitlements, filter };
}

export async function grantBillingTerm(store: Store, order: EntitlementOrder, now: number) {
  const { field, revision, entitlements, filter } = ownerFor(store, order);
  const options = { session: store.session };
  const target = await entitlements.findOne(filter, options);
  if (!target) {
    if (order.plan !== 'team') throw new Error('Billing account missing');
    return { paidUntil: null };
  }
  const before = expiry(target[field]);
  const legacyFloor = order.plan === 'individual' ? expiry(target.paidUntil) : null;
  const paidUntil = termExpiry(order, Math.max(milliseconds(before), milliseconds(legacyFloor), now));
  const sequence = (target[revision] ?? 0) + 1;
  await entitlements.updateOne(filter, { $set: { [field]: paidUntil, [revision]: sequence } }, options);
  return { paidUntil, entitlement: { sequence, before, after: paidUntil, legacyFloor } satisfies Term };
}

function historicalTerm(order: EntitlementOrder, precedingExpiry: string | null): Term | null {
  const confirmed = milliseconds(order.confirmedAt);
  const after = expiry(order.paidUntil);
  if (!confirmed || !after) return null;
  if (termExpiry(order, Math.max(confirmed, milliseconds(precedingExpiry))) === after) {
    return { sequence: null, before: precedingExpiry, after, legacyFloor: null };
  }
  return null;
}

export async function refundBillingTerm(store: Store, order: EntitlementOrder, at: string) {
  const { field, entitlements, filter } = ownerFor(store, order);
  const options = { session: store.session };
  const target = await entitlements.findOne(filter, { ...options, projection: { [field]: 1 } });
  if (!target || (order.plan !== 'team' && order.plan !== 'individual') || !order.paidUntil) return null;

  const billingOrders = rows(store, 'billing_orders');
  const scope = order.plan === 'team' ? { workspaceId: order.workspaceId } : { userId: order.userId };
  const terms = await billingOrders.find<EntitlementOrder>({
    ...scope, plan: order.plan, status: 'paid', paidUntil: { $type: 'string' },
  }, options).sort({ 'entitlement.sequence': 1, paidUntil: 1, _id: 1 }).toArray();
  const start = terms.findIndex((term) => term._id === order._id);
  if (start < 0) return null;
  const previous = terms[start - 1];
  let expected = previous?.entitlement ? previous.entitlement.after : expiry(previous?.paidUntil);
  let recalculated = expected;
  const changes: { id: string; term: Term }[] = [];
  for (const term of terms.slice(start)) {
    const applied = term.entitlement ?? historicalTerm(term, expected);
    const confirmed = milliseconds(term.confirmedAt);
    if (!applied || !confirmed) return null;
    // A change made outside checkout starts a new baseline.
    if (changes.length === 0 || applied.before !== expected) recalculated = applied.before;
    const before = recalculated;
    if (term._id !== order._id && !term.refundAppliedAt) {
      recalculated = termExpiry(term, Math.max(confirmed, milliseconds(recalculated), milliseconds(applied.legacyFloor)));
    }
    expected = applied.after;
    changes.push({ id: term._id, term: { ...applied, before, after: recalculated } });
  }

  const refundExpiryBefore = expiry(target[field]);
  const refundExpiryAfter = refundExpiryBefore === expected ? recalculated : refundExpiryBefore;
  await entitlements.updateOne(filter, {
    $inc: { billingRefundRevision: 1 },
    ...(refundExpiryAfter ? { $set: { [field]: refundExpiryAfter } } : { $unset: { [field]: '' } }),
  }, options);
  await billingOrders.bulkWrite(changes.map(({ id, term }) => ({
    updateOne: { filter: { _id: id }, update: { $set: { entitlement: term } } },
  })), options);
  return { refundAppliedAt: at, refundExpiryBefore, refundExpiryAfter };
}
