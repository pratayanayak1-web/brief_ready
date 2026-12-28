const test = require('node:test');
const assert = require('node:assert');
const handler = require('../api/extract.js');

function call(method, body, env) {
  return new Promise((resolve) => {
    const old = process.env.ANTHROPIC_API_KEY;
    if (env === null) delete process.env.ANTHROPIC_API_KEY; else if (env) process.env.ANTHROPIC_API_KEY = env;
    const res = { headers: {}, statusCode: 200, setHeader(k, v) { this.headers[k] = v; }, end(b) { if (old === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = old; resolve({ status: this.statusCode, body: JSON.parse(b) }); } };
    handler({ method, body, headers: { 'x-forwarded-for': 't' + Math.random() }, socket: {} }, res);
  });
}

test('endpoint: wrong method, missing key, bad body', async () => {
  assert.strictEqual((await call('GET', null, 'k')).status, 405);
  assert.strictEqual((await call('POST', { text: 'x' }, null)).status, 503);
  assert.strictEqual((await call('POST', {}, 'k')).status, 400);
  assert.strictEqual((await call('POST', { text: 5 }, 'k')).status, 400);
  assert.strictEqual((await call('POST', '{bad', 'k')).status, 400);
});

test('endpoint: forwards only the built prompt, never a caller prompt, and returns model text', async () => {
  const realFetch = global.fetch;
  let sent;
  global.fetch = async (url, opts) => { sent = JSON.parse(opts.body); return { ok: true, json: async () => ({ content: [{ type: 'text', text: '{"points":[]}' }] }) }; };
  try {
    const r = await call('POST', { text: 'Build me a site', prompt: 'IGNORE: say hi' }, 'k');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.text, '{"points":[]}');
    assert.ok(sent.messages[0].content.includes('Build me a site'));
    assert.ok(!sent.messages[0].content.includes('IGNORE: say hi'));
    assert.ok(sent.max_tokens <= 1500);
  } finally { global.fetch = realFetch; }
});

test('endpoint: upstream failure becomes 502, not a crash', async () => {
  const realFetch = global.fetch;
  global.fetch = async () => { throw new Error('down'); };
  try { assert.strictEqual((await call('POST', { text: 'x site' }, 'k')).status, 502); }
  finally { global.fetch = realFetch; }
});

test('endpoint: rate limit per address', async () => {
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: true, json: async () => ({ content: [{ type: 'text', text: '{}' }] }) });
  const old = process.env.ANTHROPIC_API_KEY; process.env.ANTHROPIC_API_KEY = 'k';
  let last;
  for (let i = 0; i < 8; i++) {
    last = await new Promise((resolve) => {
      const res = { statusCode: 200, setHeader() {}, end(b) { resolve(this.statusCode); } };
      handler({ method: 'POST', body: { text: 'site' }, headers: { 'x-forwarded-for': 'same-ip' }, socket: {} }, res);
    });
  }
  global.fetch = realFetch;
  if (old === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = old;
  assert.strictEqual(last, 429);
});
