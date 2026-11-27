// Official SIWC public-client flow. No browser cookies, Codex process, API key or client secret.
const http = require('node:http');
const { randomUUID, randomBytes, createHash, createPublicKey, verify, timingSafeEqual } = require('node:crypto');
const { jsonRequest, request, consumeSse } = require('./remoteHttp.cjs');
const { diagnose } = require('./chatGptDiagnostics.cjs');
const { ProtectedSettings } = require('./protectedSettings.cjs');
const ISSUER = 'https://auth.openai.com';
const RESOURCE = 'https://api.openai.com/v1';
const APP_NAME = '知页 Zhiye';
const scopes = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const empty = () => ({ hostId: `urn:uuid:${randomUUID()}`, accounts: [], selectedId: null });
function same(a, b) { if (typeof a !== 'string' || typeof b !== 'string') return false; const left = Buffer.from(a); const right = Buffer.from(b); return left.length === right.length && timingSafeEqual(left, right); }
function sendCallbackResult(response, status) {
  const nonce = randomBytes(18).toString('base64');
  const message = status === 200
    ? '知页授权已完成。请回到应用选择模型并测试连接。'
    : '知页未能完成授权。请回到应用查看失败步骤或复制诊断。';
  response.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`,
  });
  response.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>知页 ChatGPT 授权</title>
<script nonce="${nonce}">history.replaceState(null, '', '/auth/received');</script><p>${message}</p></html>`);
}
function validateIdToken(token, { jwks, clientId, nonce, subject, now = Date.now() }) {
  try {
    const parts = token.split('.'); if (parts.length !== 3) throw new Error();
    const header = JSON.parse(Buffer.from(parts[0], 'base64url')); const claims = JSON.parse(Buffer.from(parts[1], 'base64url'));
    const key = jwks.keys.find(k => k.kid === header.kid && k.kty === 'RSA' && (!k.use || k.use === 'sig') && (!k.alg || k.alg === 'RS256'));
    if (header.alg !== 'RS256' || !key || !verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), createPublicKey({ key, format: 'jwk' }), Buffer.from(parts[2], 'base64url'))) throw new Error();
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== ISSUER || !audience.includes(clientId) || audience.length > 1 && claims.azp !== clientId || !Number.isFinite(claims.exp) || claims.exp * 1000 <= now || claims.nbf && claims.nbf * 1000 > now + 30000 || !claims.sub || nonce && !same(claims.nonce, nonce) || subject && claims.sub !== subject) throw new Error();
    return claims;
  } catch { throw new Error('ChatGPT 身份验证失败，未启用该连接。请重新授权。'); }
}
class ChatGptPlan {
  constructor(context) {
    this.vault = new ProtectedSettings(context, 'chatgpt-plan.enc'); this.json = context.planJsonRequest || jsonRequest; this.http = context.planRequest || request;
    this.pending = null; this.refreshing = null; this.lastError = ''; this.inferenceVerified = false; this.controllers = new Set(); this.sessionVersion = 0; this.loginVersion = 0;
    this.diagnostic = null; this.modelsReady = false; this.webVerified = false;
  }
  async data() { return this.vault.read({ accounts: [], selectedId: null }); }
  failure(stage, error) {
    if (!error.diagnostic) {
      this.diagnostic = diagnose(stage, error);
      error.diagnostic = this.diagnostic;
      error.message = this.diagnostic.message;
    }
    return error;
  }

  async atStage(stage, task) {
    try {
      const result = await task();
      if (this.diagnostic?.stage === stage) this.diagnostic = null;
      return result;
    } catch (error) {
      if (error.name === 'AbortError' || error.name === 'TimeoutError') throw error;
      throw this.failure(stage, error);
    }
  }

  async discovery() {
    const info = await this.json(`${ISSUER}/.well-known/openid-configuration`);
    if (info.issuer !== ISSUER || !info.jwks_uri || new URL(info.jwks_uri).origin !== ISSUER || info.revocation_endpoint && new URL(info.revocation_endpoint).origin !== ISSUER) throw new Error('OpenAI 发现文档无效。');
    return info;
  }
  async account() {
    const data = await this.data(); const selected = data.accounts.find(a => a.id === data.selectedId);
    return { connected: !!selected?.access_token, planEnabled: !!selected?.scopes?.includes('chatgpt.tokens.use.direct'), selectedId: data.selectedId, inferenceVerified: this.inferenceVerified,
      modelsReady: this.modelsReady, webVerified: this.webVerified, diagnostic: this.diagnostic,
      selectedModel: selected?.model || null, connecting: !!this.pending, error: this.lastError, accounts: data.accounts.map(a => ({ id: a.id, label: `${a.email || a.subject} · ${a.client_id.slice(-8)}`, signedIn: !!a.access_token })), email: selected?.email || null };
  }
  async login(shell, { accountId, newAccount = false } = {}) {
    this.cancelLogin(); this.lastError = ''; this.diagnostic = null;
    const attempt = this.loginVersion;
    const data = await this.vault.update(value => {
      if (!value.hostId) Object.assign(value, empty());
      return structuredClone(value);
    });
    if (attempt !== this.loginVersion) throw new Error('授权已取消。');
    const selected = !newAccount && data.accounts.find(a => a.id === (accountId || data.selectedId));
    const state = randomBytes(32).toString('base64url'); const nonce = randomBytes(32).toString('base64url'); const verifier = randomBytes(48).toString('base64url');
    const server = http.createServer({ requestTimeout: 15000, headersTimeout: 12000 });
    const pending = { server, controller: new AbortController(), processing: false };
    this.pending = pending;
    try { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); }); }
    catch { if (this.pending === pending) this.cancelLogin(); throw new Error('无法打开本机授权回调，请重新连接。'); }
    if (this.pending !== pending) { server.close(); throw new Error('授权已取消。'); }
    pending.redirectUri = `http://127.0.0.1:${server.address().port}/auth/callback`;
    const expectedUrl = new URL(pending.redirectUri);
    const timer = setTimeout(() => { if (this.pending === pending) { this.lastError = this.failure('authorization', new Error('授权等待超时，请重新连接。')).message; this.cancelLogin(); } }, 300000); timer.unref?.(); pending.timer = timer;
    server.on('request', async (req, res) => {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Connection', 'close');
      let url;
      try { url = new URL(req.url, pending.redirectUri); }
      catch { res.writeHead(400); res.end('授权回调无效。'); return; }
      if (req.method !== 'GET' || req.headers.host !== expectedUrl.host || url.origin !== expectedUrl.origin
        || url.pathname !== expectedUrl.pathname || !same(url.searchParams.get('state'), state)) {
        res.writeHead(400); res.end('授权回调无效。'); return;
      }
      if (pending.processing) { res.writeHead(409); res.end('授权处理中。'); return; } pending.processing = true;
      try {
        if (url.searchParams.has('error')) throw Object.assign(new Error('授权未获批准。'), { serviceCode: 'access_denied' });
        const clientId = url.searchParams.get('client_id') || selected?.client_id;
        if (!clientId || clientId === 'dynamic_agent_client' || selected && clientId !== selected.client_id || !url.searchParams.get('code')) throw new Error('授权注册未完成，未保存连接。');
        const tokens = await this.token({ grant_type: 'authorization_code', client_id: clientId, code: url.searchParams.get('code'), code_verifier: verifier, redirect_uri: pending.redirectUri }, pending.controller.signal);
        const claims = await this.atStage('identity', async () => {
          const info = await this.discovery();
          const jwks = await this.json(info.jwks_uri);
          return validateIdToken(tokens.id_token, { jwks, clientId, nonce, subject: selected?.subject });
        });
        const granted = String(tokens.scope || '').split(/\s+/);
        if (!tokens.access_token || !granted.includes('chatgpt.tokens.use.direct') || !granted.includes('resource.invoke')) throw new Error('已登录，但未获 ChatGPT 套餐推理权限。请重新授权并允许套餐使用。');
        if (this.pending !== pending || pending.controller.signal.aborted) throw new Error('授权已取消。');
        await this.vault.update(value => {
          if (this.pending !== pending || pending.controller.signal.aborted) throw new Error('授权已取消。');
          const id = `${clientId}:${claims.sub}`; const entry = { id, client_id: clientId, subject: claims.sub, email: claims.email || '', ...this.tokenRecord(tokens), scopes: granted };
          value.accounts = [...value.accounts.filter(a => a.id !== id), entry]; value.selectedId = id;
        });
        this.sessionVersion++; for (const controller of this.controllers) controller.abort(); this.inferenceVerified = false; this.modelsReady = false; this.webVerified = false; this.diagnostic = null; this.lastError = '';
        sendCallbackResult(res, 200);
      } catch (error) {
        if (this.pending === pending) this.lastError = this.failure('callback', error).message;
        sendCallbackResult(res, 400);
      }
      finally { if (this.pending === pending) this.cancelLogin(); }
    });
    const params = new URLSearchParams({ client_id: selected?.client_id || 'dynamic_agent_client', ext_agent_host_id: data.hostId, response_type: 'code', redirect_uri: pending.redirectUri, scope: scopes, resource: RESOURCE, state, nonce, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') });
    if (!selected) params.set('agent_name_hint', APP_NAME);
    if (selected?.id_token) params.set('id_token_hint', selected.id_token);
    if (selected?.email) params.set('login_hint', selected.email);
    try { await shell.openExternal(`${ISSUER}/api/accounts/authorize?${params}`); }
    catch { this.cancelLogin(); throw this.failure('authorization', new Error('无法打开默认浏览器，请重试。')); }
    return { started: true };
  }
  tokenRecord(tokens) {
    if (!tokens.access_token || !Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0 || String(tokens.token_type).toLowerCase() !== 'bearer') throw new Error('OpenAI 返回的凭据不完整，请重新授权。');
    return { access_token: tokens.access_token, refresh_token: tokens.refresh_token, id_token: tokens.id_token, expiresAt: Date.now() + tokens.expires_in * 1000 };
  }
  token(fields, signal) {
    return this.atStage(fields.grant_type === 'refresh_token' ? 'refresh' : 'token', () => this.json(`${ISSUER}/api/accounts/oauth/token`, {
      method: 'POST', signal, headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...fields, resource: RESOURCE }).toString(),
    }));
  }
  async credentials() {
    let data = await this.data(); let account = data.accounts.find(a => a.id === data.selectedId);
    if (!account?.access_token) throw new Error('请先连接 ChatGPT 套餐。');
    if (account.expiresAt <= Date.now() + 60000) {
      if (!account.refresh_token) throw new Error('ChatGPT 授权已到期，请重新连接。');
      if (!this.refreshing) this.refreshing = (async () => {
        const tokens = await this.token({ grant_type: 'refresh_token', client_id: account.client_id, refresh_token: account.refresh_token });
        if (tokens.id_token) await this.atStage('identity', async () => {
          const info = await this.discovery();
          validateIdToken(tokens.id_token, { jwks: await this.json(info.jwks_uri), clientId: account.client_id, subject: account.subject });
        });
        const granted = tokens.scope ? tokens.scope.split(/\s+/) : account.scopes;
        if (!granted.includes('chatgpt.tokens.use.direct')) throw new Error('ChatGPT 套餐权限已撤销，请重新授权。');
        const record = this.tokenRecord(tokens);
        await this.vault.update(value => { const current = value.accounts.find(a => a.id === account.id); if (!current?.access_token || current.refresh_token !== account.refresh_token) throw new Error('账户连接已变更，请重试。'); Object.assign(current, record, { refresh_token: tokens.refresh_token || current.refresh_token, id_token: tokens.id_token || current.id_token, scopes: granted }); });
      })().finally(() => { this.refreshing = null; });
      await this.refreshing; data = await this.data(); account = data.accounts.find(a => a.id === data.selectedId);
    }
    return account;
  }
  async select(accountId) { this.close(); await this.vault.update(value => { if (!value.accounts.some(a => a.id === accountId)) throw new Error('账户不存在。'); value.selectedId = accountId; }); this.inferenceVerified = false; this.modelsReady = false; this.webVerified = false;
    this.diagnostic = null; this.lastError = ''; return this.account(); }
  async models(accountOverride, signal) {
    this.modelsReady = false;
    return this.atStage('models', async () => {
      const account = accountOverride || await this.credentials();
      const result = await this.json(`${RESOURCE}/models`, { signal, headers: { Authorization: `Bearer ${account.access_token}` } });
      const models = (result.models || []).filter(m => m.visibility === 'list' && typeof m.slug === 'string').map(m => ({ id: m.slug, label: m.display_name || m.slug }));
      if (!models.length) throw new Error('账户没有返回可用模型，请检查授权范围和工作区。');
      this.modelsReady = true;
      return models;
    });
  }
  async complete(prompt, { signal, onDelta, webSearch = false, instructions, timeout = 180000 } = {}) {
    const version = this.sessionVersion;
    const controller = new AbortController();
    this.controllers.add(controller);
    const deadline = AbortSignal.timeout(timeout);
    const requestSignal = AbortSignal.any([controller.signal, deadline, ...(signal ? [signal] : [])]);
    let text = '';
    let response;
    const stage = webSearch ? 'web-search' : 'responses';
    let requestId;
    try {
      requestSignal.throwIfAborted();
      const account = await this.credentials();
      const models = await this.models(account, requestSignal);
      if (version !== this.sessionVersion) throw new Error('账户连接已切换，请重试。');
      const selected = account.model || models[0]?.id;
      if (!models.some(m => m.id === selected)) throw new Error('所选模型不在当前账户目录中，请刷新模型。');
      const res = await this.http(`${RESOURCE}/responses`, {
        method: 'POST', timeout, signal: requestSignal, maxBytes: 12 * 1024 * 1024,
        headers: { Authorization: `Bearer ${account.access_token}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({
          model: selected, instructions, input: [{ role: 'user', content: prompt }], store: false, stream: true,
          ...(webSearch ? { tools: [{ type: 'web_search' }], tool_choice: 'required' } : {}),
        }),
      });
      requestId = res.headers?.['x-request-id'];
      await consumeSse(res, event => {
        if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') { text += event.delta; onDelta?.(event.delta); }
        if (['response.failed', 'response.incomplete', 'error'].includes(event.type)) {
          const code = event.response?.error?.code || event.error?.code || event.code || event.type;
          throw Object.assign(new Error('模型未返回完整结果。'), { serviceCode: code, serviceParam: event.response?.error?.param || event.error?.param, requestId });
        }
        if (event.type === 'response.completed') response = event.response;
      });
      requestSignal.throwIfAborted();
      if (!response || !text.trim()) throw new Error('ChatGPT 响应中断或没有返回正文。');
      const webSources = webSearch ? collectWebSources(response) : [];
      if (webSearch && !webSources.length) throw new Error('这次请求没有返回可核对的网页来源，请重试或在 ChatGPT 网页使用搜索。');
      this.inferenceVerified = true;
      if (webSearch) this.webVerified = true;
      if (this.diagnostic?.stage === stage) this.diagnostic = null;
      return { text: text.trim(), webSources };
    } catch (error) {
      if (deadline.aborted) throw new Error('ChatGPT 响应超时，请重试或缩小资料范围。');
      if (requestSignal.aborted) throw new Error('ChatGPT 请求已取消。');
      if (webSearch) this.webVerified = false;
      if (requestId && !error.requestId) error.requestId = requestId;
      throw this.failure(stage, error);
    } finally { this.controllers.delete(controller); }
  }
  async setModel(model) { const models = await this.models(); if (!models.some(m => m.id === model)) throw new Error('模型不可用。'); await this.vault.update(value => { value.accounts.find(a => a.id === value.selectedId).model = model; }); return { model }; }
  async logout() {
    this.close(); const data = await this.data(); const account = data.accounts.find(a => a.id === data.selectedId); let revoked = !account?.refresh_token;
    if (account?.refresh_token) {
      try {
        const info = await this.discovery();
        if (info.revocation_endpoint) {
          const response = await this.http(info.revocation_endpoint, {
            method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10000,
            body: new URLSearchParams({ token: account.refresh_token, token_type_hint: 'refresh_token', client_id: account.client_id }).toString(),
          });
          for await (const _chunk of response) { /* Consume the bounded response before confirming revocation. */ }
          revoked = true;
        }
      } catch { /* Local sign-out still removes credentials. */ }
    }
    await this.vault.update(value => { const entry = value.accounts.find(a => a.id === data.selectedId); if (entry) for (const key of ['access_token', 'refresh_token', 'id_token', 'expiresAt']) delete entry[key]; });
    this.inferenceVerified = false; this.modelsReady = false; this.webVerified = false; this.diagnostic = null; this.lastError = '';
    return { connected: false, remoteRevocationConfirmed: revoked };
  }
  cancelLogin() { this.loginVersion++; if (this.pending) { clearTimeout(this.pending.timer); this.pending.controller.abort(); this.pending.server.close(); this.pending = null; } }
  close() { this.sessionVersion++; this.cancelLogin(); for (const controller of this.controllers) controller.abort(); }
}
function collectWebSources(response) {
  if (!response.output?.some(item => item.type === 'web_search_call' && item.status === 'completed')) return [];
  const sources = new Map();
  for (const item of response.output) {
    if (item.type !== 'message') continue;
    for (const part of item.content || []) {
      if (part.type !== 'output_text') continue;
      for (const citation of part.annotations || []) {
        if (citation.type !== 'url_citation') continue;
        try {
          const url = new URL(citation.url);
          if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) continue;
          if (!sources.has(url.href)) sources.set(url.href, { url: url.href, title: String(citation.title || url.hostname).slice(0, 300) });
        } catch { /* An unusable citation is not displayed. */ }
      }
    }
  }
  return [...sources.values()];
}
module.exports = { ChatGptPlan, validateIdToken, collectWebSources, ISSUER, RESOURCE };
