import test from 'node:test';
import assert from 'node:assert/strict';
import { publishToGuild } from '../dist/publish.js';

test('publishToGuild sends only exported skills with scoped token', async () => {
  let request;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    request = { url, init };
    return new Response(JSON.stringify({ ok: true, results: [{ status: 'created' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const result = await publishToGuild(
      { ok: true, exported: [{ slug: 'demo', name: 'Demo', version: '1.0.0', license: 'MIT', visibility: 'public', manifest: {}, instructions: '# Demo' }], blocked: [] },
      'ing_test',
      'https://example.test/api/ingest/skills',
      'public',
    );
    assert.equal(result.created, 1);
    assert.equal(request.url, 'https://example.test/api/ingest/skills');
    assert.equal(request.init.headers.Authorization, 'Bearer ing_test');
    assert.deepEqual(JSON.parse(request.init.body).skills.map((s) => s.slug), ['demo']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('publishToGuild rejects missing token and blocked-only export', async () => {
  await assert.rejects(() => publishToGuild({ ok: false, exported: [], blocked: [] }, '', 'https://example.test'), /GUILD_INGEST_TOKEN/);
  await assert.rejects(() => publishToGuild({ ok: false, exported: [], blocked: [{ skill: 'x', reason: 'closed' }] }, 'ing_test', 'https://example.test'), /没有可发布/);
});
