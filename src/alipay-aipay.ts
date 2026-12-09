import { createPrivateKey, randomUUID, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Hono } from 'hono';
import { AlipaySdk } from 'alipay-sdk';

const SANDBOX_GATEWAY = 'https://openapi-sandbox.dl.alipaydev.com/gateway.do';
const SANDBOX_SERVICE_ID = 'api_mock_service_id';
const RESOURCE_PATH = '/api/aipay/resource';
const GOODS_NAME = 'SkillHub skill usage';
const PAY_WINDOW_MS = 30 * 60 * 1000;

interface SandboxConfig {
  appIds: Array<{
    appId: string;
    appPrivatePkcsKey: string;
    alipayPublicKey: string;
  }>;
  sandboxAccounts: {
    partner: { userId: string };
  };
}

interface Order {
  outTradeNo: string;
  amount: string;
  currency: 'CNY';
  resourceId: string;
  goodsName: string;
  payBefore: string;
  orderStatus: 'PENDING_PAYMENT' | 'PAID' | 'FULFILLED';
  fulfillStatus: 'UNFULFILLED' | 'PENDING_CONFIRM' | 'FULFILLED';
  tradeNo?: string;
  serviceResult?: string;
}

export interface OrderRepository {
  createPending(order: Order): Promise<void>;
  findByOutTradeNo(outTradeNo: string): Promise<Order | null>;
  prepareFulfillment(input: {
    outTradeNo: string;
    tradeNo: string;
    expectedAmount: string;
    expectedResourceId: string;
    createResource: () => string;
  }): Promise<Order | null>;
  markFulfilled(outTradeNo: string, tradeNo: string): Promise<void>;
}

export class MemoryOrderRepository implements OrderRepository {
  private readonly orders = new Map<string, Order>();

  async createPending(order: Order): Promise<void> {
    this.orders.set(order.outTradeNo, { ...order });
  }

  async findByOutTradeNo(outTradeNo: string): Promise<Order | null> {
    const order = this.orders.get(outTradeNo);
    return order ? { ...order } : null;
  }

  async prepareFulfillment(input: {
    outTradeNo: string;
    tradeNo: string;
    expectedAmount: string;
    expectedResourceId: string;
    createResource: () => string;
  }): Promise<Order | null> {
    const order = this.orders.get(input.outTradeNo);
    if (!order || order.amount !== input.expectedAmount || order.resourceId !== input.expectedResourceId) return null;
    if (order.fulfillStatus === 'PENDING_CONFIRM' || order.fulfillStatus === 'FULFILLED') return { ...order };
    const updated: Order = {
      ...order,
      orderStatus: 'PAID',
      fulfillStatus: 'PENDING_CONFIRM',
      tradeNo: input.tradeNo,
      serviceResult: input.createResource(),
    };
    this.orders.set(order.outTradeNo, updated);
    return { ...updated };
  }

  async markFulfilled(outTradeNo: string, tradeNo: string): Promise<void> {
    const order = this.orders.get(outTradeNo);
    if (!order || order.tradeNo !== tradeNo) return;
    this.orders.set(outTradeNo, { ...order, orderStatus: 'FULFILLED', fulfillStatus: 'FULFILLED' });
  }
}

function base64UrlEncode(value: string | Buffer): string {
  return Buffer.from(value).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(value: string): string {
  let input = value.replace(/-/g, '+').replace(/_/g, '/');
  while (input.length % 4) input += '=';
  return Buffer.from(input, 'base64').toString('utf8');
}

function normalizeAmount(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value).trim());
  if (!match) return null;
  return `${BigInt(match[1]).toString()}.${(match[2] ?? '').padEnd(2, '0')}`;
}

function isoWithOffset(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(Math.abs(offsetMinutes) / 60))}:${pad(Math.abs(offsetMinutes) % 60)}`;
}

export interface AipayConfig {
  projectRoot: string;
  sellerId?: string;
  serviceId?: string;
  gateway?: string;
  repository?: OrderRepository;
}

export function createAipayRouter(config: AipayConfig): Hono {
  const gateway = config.gateway ?? process.env.ALIPAY_GATEWAY ?? SANDBOX_GATEWAY;
  const serviceId = config.serviceId ?? SANDBOX_SERVICE_ID;
  const exactSandbox = gateway === SANDBOX_GATEWAY && serviceId === SANDBOX_SERVICE_ID;
  const repository = config.repository ?? new MemoryOrderRepository();
  const app = new Hono();
  let runtime: {
    sandbox: SandboxConfig;
    appConfig: SandboxConfig['appIds'][number];
    sellerId: string;
    sdk: AlipaySdk;
  } | null = null;

  const getRuntime = () => {
    if (!runtime) {
      const sandbox = JSON.parse(readFileSync(resolve(config.projectRoot, '.alipay-sandbox.json'), 'utf8')) as SandboxConfig;
      const appConfig = sandbox.appIds[0];
      runtime = {
        sandbox,
        appConfig,
        sellerId: config.sellerId ?? sandbox.sandboxAccounts.partner.userId,
        sdk: new AlipaySdk({
          appId: appConfig.appId,
          privateKey: appConfig.appPrivatePkcsKey,
          alipayPublicKey: appConfig.alipayPublicKey,
          gateway,
          timeout: 30_000,
        }),
      };
    }
    return runtime;
  };

  const paymentRequired = async (c: any) => {
    const { appConfig, sellerId } = getRuntime();
    const outTradeNo = `SH_${Date.now()}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const amount = '0.01';
    const payBefore = isoWithOffset(new Date(Date.now() + PAY_WINDOW_MS));
    const signInput = {
      amount,
      currency: 'CNY',
      goods_name: GOODS_NAME,
      out_trade_no: outTradeNo,
      pay_before: payBefore,
      resource_id: RESOURCE_PATH,
      seller_id: sellerId,
      service_id: serviceId,
    };
    await repository.createPending({
      outTradeNo,
      amount,
      currency: 'CNY',
      resourceId: RESOURCE_PATH,
      goodsName: GOODS_NAME,
      payBefore,
      orderStatus: 'PENDING_PAYMENT',
      fulfillStatus: 'UNFULFILLED',
    });
    const signContent = Object.keys(signInput).sort().map((key) => `${key}=${signInput[key as keyof typeof signInput]}`).join('&');
    const key = createPrivateKey({ key: Buffer.from(appConfig.appPrivatePkcsKey, 'base64'), format: 'der', type: 'pkcs1' });
    const signature = sign('RSA-SHA256', Buffer.from(signContent), key).toString('base64');
    const paymentNeeded = {
      protocol: {
        out_trade_no: outTradeNo,
        amount,
        currency: 'CNY',
        resource_id: RESOURCE_PATH,
        pay_before: payBefore,
        seller_signature: signature,
        seller_sign_type: 'RSA2',
        seller_unique_id: sellerId,
      },
      method: {
        seller_name: 'SkillHub',
        seller_id: sellerId,
        seller_app_id: appConfig.appId,
        goods_name: GOODS_NAME,
        seller_unique_id_key: 'seller_id',
        service_id: serviceId,
      },
    };
    c.header('Payment-Needed', base64UrlEncode(JSON.stringify(paymentNeeded)));
    return c.json({ code: 'Payment-Needed', message: '需要支付' }, 402);
  };

  app.get(RESOURCE_PATH, async (c) => {
    const proofHeader = c.req.header('Payment-Proof');
    if (!proofHeader?.trim()) return paymentRequired(c);
    const { sdk } = getRuntime();
    let decoded: any;
    try { decoded = JSON.parse(base64UrlDecode(proofHeader)); } catch { return paymentRequired(c); }
    const paymentProof = decoded?.protocol?.payment_proof;
    const tradeNo = decoded?.protocol?.trade_no;
    const clientSession = decoded?.method?.client_session;
    if (!paymentProof || !tradeNo) return paymentRequired(c);
    const verifyBizContent: Record<string, string> = { payment_proof: paymentProof, trade_no: tradeNo };
    if (clientSession) verifyBizContent.client_session = clientSession;
    const verify = await sdk.exec('alipay.aipay.agent.payment.verify', { bizContent: verifyBizContent });
    const nested = (verify as any).alipay_aipay_agent_payment_verify_response
      ?? (verify as any).alipayAipayAgentPaymentVerifyResponse;
    const response = nested ?? verify;
    if (String(response.code) !== '10000') return paymentRequired(c);
    const outTradeNo = response.out_trade_no ?? response.outTradeNo;
    const order = outTradeNo ? await repository.findByOutTradeNo(String(outTradeNo)) : null;
    const returnedAmount = response.amount;
    const amount = normalizeAmount(returnedAmount) ?? (exactSandbox ? order?.amount ?? null : null);
    const resourceId = response.resource_id ?? response.resourceId ?? (exactSandbox ? order?.resourceId : null);
    const responseTradeNo = response.trade_no ?? response.tradeNo;
    if (response.active !== true || !order || amount !== order.amount || resourceId !== order.resourceId || (responseTradeNo && tradeNo !== responseTradeNo)) {
      return paymentRequired(c);
    }
    const fulfillment = await repository.prepareFulfillment({
      outTradeNo: order.outTradeNo,
      tradeNo,
      expectedAmount: amount,
      expectedResourceId: resourceId,
      createResource: () => JSON.stringify({ status: 'success', service: 'skillhub', skill: 'metered-access', generated_at: new Date().toISOString() }),
    });
    if (!fulfillment?.serviceResult) return c.json({ code: 'FULFILLMENT_PREPARE_FAILED' }, 502);
    if (fulfillment.fulfillStatus !== 'FULFILLED') {
      const confirm = await sdk.exec('alipay.aipay.agent.fulfillment.confirm', { bizContent: { trade_no: tradeNo } });
      const confirmNested = (confirm as any).alipay_aipay_agent_fulfillment_confirm_response
        ?? (confirm as any).alipayAipayAgentFulfillmentConfirmResponse;
      const confirmResponse = confirmNested ?? confirm;
      if (String(confirmResponse.code) !== '10000') return c.json({ code: 'FULFILLMENT_CONFIRM_FAILED' }, 502);
      await repository.markFulfilled(order.outTradeNo, tradeNo);
    }
    c.header('Payment-Validation', base64UrlEncode(JSON.stringify({ trade_no: tradeNo, out_trade_no: order.outTradeNo, validated: true, resource_id: resourceId })));
    return c.json({ resource_id: resourceId, content: fulfillment.serviceResult, trade_no: tradeNo, out_trade_no: order.outTradeNo, fulfillment_confirmed: true });
  });

  return app;
}
