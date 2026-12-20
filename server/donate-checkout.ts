import { randomUUID } from 'node:crypto';
import { MongoServerError } from 'mongodb';
import { z } from 'zod';
import { hostedCheckoutUrl, meCoinClient, type MeCoinConfig, type MeCoinPayment } from './me-coin-billing.ts';
import { atomic, rows, type Store } from './mongo.ts';
import { projectAudience } from './project-permissions.ts';
import { ApiError, noAccess } from './task-validation.ts';

const checkoutInput = z.object({
  requestId: z.uuid(),
  amountBaht: z.number().int().min(10).max(10000),
  projectKey: z.string().regex(/^[\w-]{1,128}$/).optional(),
});
const settings = () => new Set(process.env.METEAM_DONATE_PROJECT_IDS?.split(',').map(value => value.trim()).filter(Boolean));

export function isDonateTestProject(projectId: string) {
  return process.env.METEAM_DONATE_MODE === 'test' && settings().has(projectId);
}

type Donation = {
  _id: string;
  requestId: string;
  amountSatang: number;
  label: string;
  projectId: string | null;
  workspaceId: string | null;
  createdAt: string;
  expiresAt: string;
  status: MeCoinPayment['status'];
  reference?: string;
  sessionId?: string;
  observedAt?: string;
  confirmedAt?: string;
  receivedAt?: string;
  refundedSatang?: number;
};

const donations = (store: Store) => store.db.collection<Donation>('donations');

export function donateSandboxEnabled(config: MeCoinConfig | null) {
  return process.env.METEAM_DONATE_MODE === 'test' && config?.environment === 'SANDBOX' && config.checkoutEnabled;
}

async function recipient(store: Store, projectKey?: string) {
  if (!projectKey) return { label: 'MeTeam', projectId: null, workspaceId: null };
  const project = await rows(store, 'projects').findOne({
    'publication.key': projectKey, 'publication.status': 'published', demoSeed: { $ne: true },
  }, { projection: { workspaceId: 1, 'publication.snapshot.title': 1 }, session: store.session });
  if (!project || !settings().has(project._id) || !project.publication?.snapshot?.title ||
      !await rows(store, 'workspaces').findOne({ _id: project.workspaceId, type: 'group' }, { session: store.session })) {
    throw new ApiError(404, 'โปรเจกต์นี้ยังไม่ได้เปิดรับ Donate ผ่าน MeTeam');
  }
  return { label: project.publication.snapshot.title as string, projectId: project._id as string, workspaceId: project.workspaceId as string };
}

export async function getDonateOption(store: Store, config: MeCoinConfig | null, key: string | null) {
  if (!donateSandboxEnabled(config)) return { enabled: false };
  const projectKey = checkoutInput.shape.projectKey.safeParse(key ?? undefined);
  if (!projectKey.success) throw new ApiError(400, 'ลิงก์โปรเจกต์ไม่ถูกต้อง');
  const { label } = await recipient(store, projectKey.data);
  return { enabled: true, label };
}

export async function startDonation(store: Store, config: MeCoinConfig | null, input: unknown) {
  if (!config || !donateSandboxEnabled(config)) throw new ApiError(503, 'ระบบ Donate ยังไม่เปิดให้ชำระเงิน');
  const parsed = checkoutInput.safeParse(input);
  if (!parsed.success) throw new ApiError(400, 'กรุณาตรวจผู้รับและจำนวนเงิน 10 ถึง 10,000 บาท');
  const { requestId, amountBaht, projectKey } = parsed.data;
  const target = await recipient(store, projectKey);
  const pending: Donation = {
    _id: randomUUID(), requestId, amountSatang: amountBaht * 100, ...target, status: 'CREATED',
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 45 * 60_000).toISOString().replace(/\.\d+Z$/, 'Z'),
  };
  const collection = donations(store);
  const order = await collection.findOneAndUpdate({ requestId }, { $setOnInsert: pending },
    { upsert: true, returnDocument: 'after' }).catch(error => {
      if (error instanceof MongoServerError && error.code === 11000) return collection.findOne({ requestId });
      throw error;
    });
  if (!order || order.projectId !== target.projectId || order.workspaceId !== target.workspaceId || order.amountSatang !== pending.amountSatang) {
    throw new ApiError(409, 'รายละเอียด Donate เปลี่ยนแล้ว กรุณาเริ่มรายการใหม่');
  }
  const client = meCoinClient(config);
  try {
    const returnUrl = new URL('/donate', config.origin);
    returnUrl.searchParams.set('receipt', order._id);
    const existing = await client.findCheckout(order._id);
    const shouldCreate = !existing || (!existing.checkoutSessionId && ['CREATED', 'FAILED'].includes(existing.status));
    const payment = shouldCreate ? await client.createCheckout(order._id, {
      amountSatang: order.amountSatang, description: ('สนับสนุน ' + order.label).slice(0, 200),
      successUrl: returnUrl.href, cancelUrl: returnUrl.href, checkoutExpiresAt: order.expiresAt,
    }) : existing;
    await recordDonationPayment(store, config, payment);
    const url = payment.checkoutSessionId && hostedCheckoutUrl(payment.checkoutUrl, payment.checkoutSessionId);
    if (url && ['CREATED', 'REQUIRES_ACTION', 'PROCESSING'].includes(payment.status) && Date.parse(order.expiresAt) > Date.now()) return { url };
    throw new ApiError(409, 'รายการ Donate นี้เปิดชำระซ้ำไม่ได้');
  } catch (error) {
    if (error instanceof ApiError) throw error;
    console.warn('MeTeam Donate checkout failed', error instanceof Error ? error.name : 'UnknownError');
    throw new ApiError(503, 'เปิดหน้าชำระเงินไม่สำเร็จ กรุณาลองอีกครั้ง');
  }
}

export async function recordDonationPayment(store: Store, config: MeCoinConfig, payment: MeCoinPayment, webhook = false) {
  if (config.environment !== 'SANDBOX') return;
  await atomic(store, async tx => {
    const order = await donations(tx).findOne({ _id: payment.externalReference }, { session: tx.session });
    if (!order) return;
    const proof = payment.reconciliation;
    if (payment.amountSatang !== order.amountSatang || (proof?.confirmedRefundedSatang ?? 0) > order.amountSatang ||
        (order.reference && order.reference !== payment.reference) ||
        (order.sessionId && payment.checkoutSessionId && order.sessionId !== payment.checkoutSessionId)) {
      throw new Error('Donate payment does not match its order');
    }
    const moneyChanged = ['SUCCEEDED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED'].includes(payment.status);
    const verified = moneyChanged && proof && payment.checkoutSessionId && payment.completedAt;
    if (webhook && moneyChanged && !verified) throw new Error('Unable to verify Donate payment');
    if (proof && order.observedAt && proof.observedAt <= order.observedAt) return;
    const fields: Partial<Donation> = {
      reference: payment.reference,
      ...(payment.checkoutSessionId ? { sessionId: payment.checkoutSessionId } : {}),
    };
    if (verified) {
      fields.status = payment.status;
      fields.observedAt = proof.observedAt;
      fields.confirmedAt = order.confirmedAt ?? new Date(payment.completedAt!).toISOString();
      fields.receivedAt = order.receivedAt ?? new Date().toISOString();
      fields.refundedSatang = proof.confirmedRefundedSatang;
    } else if (!order.confirmedAt && ['CANCELLED', 'EXPIRED', 'FAILED'].includes(payment.status)) {
      fields.status = payment.status;
    }
    await donations(tx).updateOne({ _id: order._id }, { $set: fields }, { session: tx.session });
  });
}

export async function donationReceipt(store: Store, requestId: string) {
  if (!checkoutInput.shape.requestId.safeParse(requestId).success) throw new ApiError(404, 'ไม่พบรายการ Donate');
  const order = await donations(store).findOne({ _id: requestId }, { projection: { label: 1, amountSatang: 1, status: 1, expiresAt: 1 } });
  if (!order) throw new ApiError(404, 'ไม่พบรายการ Donate');
  return { label: order.label, amountSatang: order.amountSatang, status: order.status, expiresAt: order.expiresAt };
}

export async function teamDonationReport(store: Store, actor: { id: string; demo: boolean }, workspaceId: string) {
  if (actor.demo) throw noAccess();
  const member = await rows(store, 'members').findOne({ userId: actor.id, workspaceId }, { session: store.session });
  if (!member) throw noAccess();
  if (process.env.METEAM_DONATE_MODE !== 'test') return { enabled: false, projects: [] };
  const projects = await rows(store, 'projects').find({ workspaceId, demoSeed: { $ne: true } },
    { session: store.session, projection: { name: 1, creatorId: 1, memberIds: 1, managerIds: 1, assigneeIds: 1, 'publication.status': 1 } }).toArray();
  const visible = new Map(projects.filter(project => project.publication?.status === 'published' ||
    projectAudience(project, actor.id, member.role, 'group') === 'member').map(project => [project._id, project.name]));
  const grouped = await donations(store).aggregate([
    { $match: { workspaceId, projectId: { $in: [...visible.keys()] }, receivedAt: { $type: 'string' } } },
    { $group: { _id: '$projectId', payments: { $sum: 1 }, amountSatang: { $sum: { $cond: [
      { $in: ['$status', ['SUCCEEDED', 'PARTIALLY_REFUNDED']] }, { $subtract: ['$amountSatang', { $ifNull: ['$refundedSatang', 0] }] }, 0,
    ] } },
      transferredSatang: { $sum: { $ifNull: ['$manualTransfer.amountSatang', 0] } } } },
    { $sort: { amountSatang: -1, _id: 1 } },
  ], { session: store.session }).toArray();
  return { enabled: true, projects: grouped.map(project => ({ projectId: project._id, name: visible.get(project._id),
    payments: project.payments, amountSatang: project.amountSatang, transferredSatang: project.transferredSatang })) };
}
