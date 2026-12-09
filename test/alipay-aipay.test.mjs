import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { createAipayRouter } from '../dist/alipay-aipay.js';

function projectRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'skillhub-aipay-test-'));
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs1', format: 'pem' } });
  const rawPrivate = privateKey.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  writeFileSync(join(dir, '.alipay-sandbox.json'), JSON.stringify({
    appIds: [{ appId: 'app', appPrivatePkcsKey: rawPrivate, alipayPublicKey: 'dummy' }],
    sandboxAccounts: { partner: { userId: '2088000000000001' } },
  }));
  return dir;
}

test('AI 按量付费无 Payment-Proof 返回 402 与 Payment-Needed', async () => {
  const app = createAipayRouter({ projectRoot: projectRoot() });
  const res = await app.request('/api/aipay/resource');
  assert.equal(res.status, 402);
  const header = res.headers.get('payment-needed');
  assert.ok(header);
  const bill = JSON.parse(Buffer.from(header.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  assert.equal(bill.protocol.currency, 'CNY');
  assert.equal(bill.protocol.resource_id, '/api/aipay/resource');
  assert.equal(bill.method.service_id, 'api_mock_service_id');
});
