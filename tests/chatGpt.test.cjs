const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync, sign } = require('node:crypto');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { ChatGptPlan, validateIdToken, ISSUER, RESOURCE } = require('../electron/chatGptPlan.cjs');
const { createFetchTransport } = require('../electron/remoteHttp.cjs');

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' }] };
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
function idToken(nonce, claims = {}) {
  const payload = {
    iss: ISSUER, aud: 'oaiapp_test', sub: 'test-user', nonce, email: 'fictional@example.invalid',
    exp: Math.floor(Date.now() / 1000) + 3600, ...claims,
  };
  const pair = `${encode({ alg: 'RS256', kid: 'test-key' })}.${encode(payload)}`;
  return `${pair}.${sign('RSA-SHA256', Buffer.from(pair), privateKey).toString('base64url')}`;
}
const sse = (...events) => new Response(events.map(event => `data: ${JSON.stringify(event)}\r\n\r\n`).join(''), {
  headers: { 'Content-Type': 'text/event-stream' },
});
const delta = { type: 'response.output_text.delta', delta: '测试回复' };

async function setup(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'zhiye-oauth-test-'));
  let authorize;
  let responses = [{ type: 'response.completed', response: { output: [] } }];
  let tokenFailure;
  const calls = [];
  const network = createFetchTransport(async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/.well-known/openid-configuration')) return Response.json({ issuer: ISSUER, jwks_uri: `${ISSUER}/jwks` });
    if (url.endsWith('/jwks')) return Response.json(jwks);
    if (url.endsWith('/oauth/token')) return tokenFailure || Response.json({
      access_token: 'fixture-access', refresh_token: 'fixture-refresh', id_token: idToken(authorize.searchParams.get('nonce')),
      token_type: 'Bearer', expires_in: 3600, scope: 'email openid profile offline_access resource.invoke chatgpt.tokens.use.direct',
    });
    if (url === `${RESOURCE}/models`) return Response.json({
      models: [{ slug: 'account-model', display_name: 'Test model', visibility: 'list' }, { slug: 'hidden', visibility: 'hidden' }],
    });
    if (url === `${RESOURCE}/responses`) return sse(delta, ...responses);
    throw Error('Unexpected request');
  });
  const plan = new ChatGptPlan({
    appPaths: { dataDir: dir },
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: text => Buffer.from(text, 'utf8'),
      decryptString: value => value.toString('utf8'),
    },
    planJsonRequest: network.jsonRequest,
    planRequest: network.request,
  });
  t.after(async () => { plan.close(); await rm(dir, { recursive: true, force: true }); });
  const start = () => plan.login({ openExternal(url) { authorize = new URL(url); } });
  const callback = (...params) => {
    const target = new URL(authorize.searchParams.get('redirect_uri'));
    for (const [key, value] of params) target.searchParams.set(key, value);
    return fetch(target);
  };
  return {
    plan, calls, start, callback, authorize: () => authorize,
    respond: (...events) => { responses = events; },
    rejectToken: response => { tokenFailure = response; },
  };
}

test('SIWC verifies token issuer, audience, signature, expiry, nonce and subject', () => {
  const options = { jwks, clientId: 'oaiapp_test', nonce: 'expected', subject: 'test-user' };
  assert.equal(validateIdToken(idToken('expected'), options).sub, 'test-user');
  for (const invalid of [{ iss: 'https://example.invalid' }, { aud: 'other' }, { exp: 1 }, { nonce: 'other' }, { sub: 'other' }]) {
    assert.throws(() => validateIdToken(idToken('expected', invalid), options), /身份验证失败/);
  }
  assert.throws(() => validateIdToken(idToken('expected').slice(0, -10) + 'bad', options), /身份验证失败/);
});

test('account registration checks loopback state and PKCE, then uses the account model catalog and streaming Responses API', async t => {
  const fixture = await setup(t);
  assert.equal((await fixture.plan.account()).connected, false);
  await fixture.start();
  const authorization = fixture.authorize();
  assert.equal(authorization.hostname, 'auth.openai.com');
  assert.equal(authorization.searchParams.get('client_id'), 'dynamic_agent_client');
  assert.match(authorization.searchParams.get('agent_name_hint'), /知页/);
  const rejected = await fixture.callback(['state', 'wrong'], ['code', 'bad']);
  assert.equal(rejected.status, 400);
  await rejected.text();
  assert.equal(fixture.calls.length, 0);
  const succeeded = await fixture.callback(['state', authorization.searchParams.get('state')], ['code', 'test-code'], ['client_id', 'oaiapp_test']);
  assert.equal(succeeded.status, 200);
  assert.equal(succeeded.headers.get('referrer-policy'), 'no-referrer');
  const page = await succeeded.text();
  assert.match(page, /history\.replaceState.*auth\/received/);
  assert.doesNotMatch(page, /test-code/);
  const form = new URLSearchParams(fixture.calls.find(call => call.url.endsWith('/oauth/token')).options.body);
  assert.equal(form.get('client_id'), 'oaiapp_test');
  assert.equal(form.get('redirect_uri'), authorization.searchParams.get('redirect_uri'));
  assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'), authorization.searchParams.get('code_challenge'));
  assert.equal((await fixture.plan.account()).connected, true);
  assert.deepEqual(await fixture.plan.models(), [{ id: 'account-model', label: 'Test model' }]);
  assert.deepEqual(await fixture.plan.complete('prompt'), { text: '测试回复', webSources: [] });
  const request = fixture.calls.find(call => call.url === `${RESOURCE}/responses`).options;
  assert.equal(request.headers.Authorization, 'Bearer fixture-access');
  const body = JSON.parse(request.body);
  assert.equal(body.model, 'account-model');
  assert.equal(body.store, false);
  assert.equal(body.stream, true);
  assert.equal(body.tools, undefined);
  assert.equal(request.headers.Accept, 'text/event-stream');
  assert.ok(fixture.calls.every(({ options }) => options.redirect === 'error'
    && options.credentials === 'omit' && options.cache === 'no-store'));
  assert.equal((await fixture.plan.account()).inferenceVerified, true);
  await fixture.start();
  assert.equal(fixture.authorize().searchParams.get('client_id'), 'oaiapp_test');
  assert.equal(fixture.authorize().searchParams.get('ext_agent_host_id'), authorization.searchParams.get('ext_agent_host_id'));
});

test('a token-exchange 403 retains its stage and reference ID without replaying the authorization code', async t => {
  const fixture = await setup(t);
  await fixture.start();
  fixture.rejectToken(Response.json({ error: { code: 'unsupported_country_region_territory' } }, {
    status: 403, headers: { 'x-request-id': 'req_token_policy' },
  }));
  const response = await fixture.callback(['state', fixture.authorize().searchParams.get('state')],
    ['code', 'one-time-fixture-code'], ['client_id', 'oaiapp_test']);
  assert.equal(response.status, 400);
  assert.match(await response.text(), /auth\/received/);
  const status = await fixture.plan.account();
  assert.equal(status.connected, false);
  assert.equal(status.diagnostic.stage, 'token');
  assert.equal(status.diagnostic.status, 403);
  assert.equal(status.diagnostic.code, 'unsupported_country_region_territory');
  assert.equal(status.diagnostic.requestId, 'req_token_policy');
  assert.doesNotMatch(JSON.stringify(status.diagnostic), /one-time-fixture-code/);
  assert.equal(fixture.calls.length, 1);
});

test('fetch transport rejects an HTML gateway reply, limits streams, and only sends HTTPS requests', async () => {
  let reply = new Response('<!doctype html><p>gateway page</p>', {
    headers: { 'Content-Type': 'text/html', 'x-request-id': 'req_gateway' },
  });
  const network = createFetchTransport(async () => reply);
  await assert.rejects(network.jsonRequest(`${ISSUER}/models`), error => error.webpage && error.requestId === 'req_gateway');
  reply = new Response('123456');
  await assert.rejects(network.jsonRequest(`${ISSUER}/models`, { maxBytes: 5 }), /超过大小限制/);
  await assert.rejects(network.request('http://example.invalid/'), /HTTPS/);
});

test('web responses require completed search and genuine source annotations; incomplete results and usage errors fail', async t => {
  const fixture = await setup(t);
  await fixture.start();
  const result = await fixture.callback(['state', fixture.authorize().searchParams.get('state')], ['code', 'test-code'], ['client_id', 'oaiapp_test']);
  await result.text();
  fixture.respond();
  await assert.rejects(fixture.plan.complete('prompt'), /中断/);
  fixture.respond({ type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } } });
  await assert.rejects(fixture.plan.complete('prompt'), /用量已达上限/);
  fixture.respond({ type: 'response.completed', response: { output: [] } });
  await assert.rejects(fixture.plan.complete('search', { webSearch: true }), /没有返回可核对/);
  fixture.respond({
    type: 'response.completed', response: { output: [
      { type: 'web_search_call', status: 'completed' },
      { type: 'message', content: [{ type: 'output_text', annotations: [
        { type: 'url_citation', url: 'https://example.com/news', title: '来源' },
        { type: 'url_citation', url: 'javascript:bad', title: 'Rejected' },
      ] }] },
    ] },
  });
  assert.deepEqual(await fixture.plan.complete('search', { webSearch: true }), {
    text: '测试回复', webSources: [{ url: 'https://example.com/news', title: '来源' }],
  });
  assert.deepEqual(JSON.parse(fixture.calls.at(-1).options.body).tools, [{ type: 'web_search' }]);
});
