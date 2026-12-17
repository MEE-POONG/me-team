import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { readBytes } from './request.ts';
import { ApiError } from './task-validation.ts';

const reference = z.string().regex(/^PAY_[a-zA-Z0-9_]{1,120}$/);
const satang = z.string().regex(/^\d{1,12}$/).transform(Number);
const payment = z.object({
  reference,
  externalReference: z.string().uuid(),
  amountSatang: satang,
  currency: z.literal('thb'),
  status: z.enum(['CREATED', 'REQUIRES_ACTION', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'CANCELLED',
    'EXPIRED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED']),
  checkoutSessionId: z.string().regex(/^cs_test_[a-zA-Z0-9]{1,200}$/).nullish(),
  checkoutUrl: z.string().nullish(),
  completedAt: z.iso.datetime().nullish(),
  reconciliation: z.object({
    observedAt: z.iso.datetime({ precision: 3 }),
    paymentIntentId: z.string().regex(/^pi_[a-zA-Z0-9]{1,200}$/),
    chargeId: z.string().regex(/^(?:ch|py)_[a-zA-Z0-9]{1,200}$/),
    paymentMethod: z.string().regex(/^[a-z0-9_]{1,40}$/).nullable(),
    processingFeeSatang: satang.nullable(),
    balanceTransactionId: z.string().regex(/^txn_[a-zA-Z0-9]{1,200}$/).nullable(),
    confirmedRefundedSatang: satang,
    refundPending: z.boolean(),
    refundFailed: z.boolean(),
    disputeStatus: z.string().regex(/^[a-z_]{1,40}$/).nullable(),
  }).nullish(),
});
const service = z.object({
  service: z.object({ code: z.string(), environment: z.literal('SANDBOX'), status: z.literal('ACTIVE') }),
  scopes: z.array(z.string()),
});
const webhookEvent = z.object({
  id: z.string().min(1).max(255),
  type: z.string().min(1).max(100),
  data: z.object({ payment: z.object({ reference }) }),
});

export type MeCoinPayment = z.infer<typeof payment>;
export type MeCoinConfig = {
  apiOrigin: string;
  origin: string;
  checkoutEnabled: boolean;
  serviceCode: string;
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
};

function configuredOrigin(value: string | undefined) {
  const url = URL.parse(value?.trim() ?? '');
  if (!url || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
  const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return url.protocol === 'https:' || loopback ? url.origin : null;
}

export function meCoinConfig(): MeCoinConfig | null {
  const mode = process.env.ME_COIN_CHECKOUT_MODE?.trim();
  if (!mode) return null;
  const apiOrigin = configuredOrigin(process.env.ME_COIN_API_ORIGIN);
  const origin = configuredOrigin(process.env.APP_BASE_URL);
  const serviceCode = process.env.ME_COIN_SERVICE_CODE?.trim();
  const clientId = process.env.ME_COIN_CLIENT_ID?.trim();
  const clientSecret = process.env.ME_COIN_CLIENT_SECRET?.trim();
  const webhookSecret = process.env.ME_COIN_WEBHOOK_SECRET?.trim();
  if ((mode !== 'test' && mode !== 'paused') || !apiOrigin || !origin || !serviceCode ||
      !clientId || clientId.includes(':') || !clientSecret || !webhookSecret) {
    throw new ApiError(503, 'การตั้งค่า MeCoin Test Mode ไม่พร้อมใช้งาน');
  }
  return { apiOrigin, origin, checkoutEnabled: mode === 'test', serviceCode, clientId, clientSecret, webhookSecret };
}

export function meCoinClient(config: MeCoinConfig) {
  const authorization = 'Basic ' + Buffer.from(config.clientId + ':' + config.clientSecret).toString('base64');
  let sandbox: Promise<void> | undefined;

  async function request(path: string, init?: RequestInit, optional = false): Promise<unknown> {
    const headers = new Headers(init?.headers);
    headers.set('Authorization', authorization);
    headers.set('Accept', 'application/json');
    const response = await fetch(config.apiOrigin + '/v1/integrations' + path, {
      ...init, headers, redirect: 'error', signal: AbortSignal.timeout(6000),
    });
    if (optional && response.status === 404) return null;
    if (!response.ok) throw new Error('MeCoin Partner API returned HTTP ' + response.status);
    return response.json();
  }

  async function verifySandbox() {
    const connected = service.parse(await request('/service'));
    const required = ['service:read', 'payments:create', 'payments:read'];
    if (connected.service.code !== config.serviceCode || !required.every(scope => connected.scopes.includes(scope))) {
      throw new Error('MeCoin service configuration does not match MeTeam');
    }
  }

  const requireSandbox = () => sandbox ??= verifySandbox();
  const result = z.object({ payment });
  return {
    async findCheckout(orderId: string) {
      const [, response] = await Promise.all([
        requireSandbox(), request('/checkout-sessions/by-idempotency/' + encodeURIComponent(orderId), undefined, true),
      ]);
      return response === null ? null : result.parse(response).payment;
    },
    async readPayment(paymentReference: string, reconcile = false) {
      const path = '/payments/' + encodeURIComponent(paymentReference) + (reconcile ? '?reconciliation=1' : '');
      const [, response] = await Promise.all([requireSandbox(), request(path)]);
      return result.parse(response).payment;
    },
    async createCheckout(orderId: string, checkout: {
      amountSatang: number;
      description: string;
      successUrl: string;
      cancelUrl: string;
      checkoutExpiresAt: string;
    }) {
      await requireSandbox();
      return result.parse(await request('/checkout-sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': orderId },
        body: JSON.stringify({ ...checkout, externalReference: orderId }),
      })).payment;
    },
  };
}

export function hostedTestCheckoutUrl(value: string | null | undefined) {
  const url = URL.parse(value ?? '');
  if (url?.origin !== 'https://checkout.stripe.com' || url.username || url.password) return null;
  return url.href;
}

export async function readMeCoinEvent(req: IncomingMessage, secret: string) {
  const timestamp = req.headers['x-me-webhook-timestamp'];
  const signature = req.headers['x-me-webhook-signature'];
  const invalid = () => new ApiError(400, 'ลายเซ็นการชำระเงินไม่ถูกต้อง');
  if (typeof timestamp !== 'string' || !/^\d{10}$/.test(timestamp) ||
      Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 ||
      typeof signature !== 'string' || !/^v1=[a-f0-9]{64}$/.test(signature)) throw invalid();
  const payload = await readBytes(req, 256 * 1024);
  const expected = createHmac('sha256', secret).update(timestamp + '.').update(payload).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature.slice(3), 'hex'))) throw invalid();
  try {
    const event = webhookEvent.parse(JSON.parse(payload.toString('utf8')));
    if (req.headers['x-me-event-id'] !== event.id || req.headers['x-me-event-type'] !== event.type) throw invalid();
    return event;
  } catch {
    throw invalid();
  }
}
