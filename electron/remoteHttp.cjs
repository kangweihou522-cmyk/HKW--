const https = require('node:https');
const { Readable } = require('node:stream');
const { responseError } = require('./chatGptDiagnostics.cjs');

function request(url, { method = 'GET', headers = {}, body, signal, timeout = 120000, maxBytes = 4 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const address = new URL(url);
    if (address.protocol !== 'https:') return reject(new Error('远程服务必须使用 HTTPS。'));
    const req = https.request(address, { method, headers, signal, timeout, agent: new https.Agent({ proxyEnv: process.env }) }, res => {
      if (res.statusCode < 200 || res.statusCode >= 300) {
        const preview = [];
        let remaining = 32 * 1024;
        res.on('data', chunk => {
          if (remaining <= 0) return;
          const part = chunk.subarray(0, remaining);
          preview.push(part);
          remaining -= part.length;
        });
        res.once('end', () => reject(responseError(res.statusCode, res.headers, Buffer.concat(preview).toString('utf8'))));
        res.once('error', () => reject(responseError(res.statusCode, res.headers, '')));
        return;
      }
      // All callers use fixed official URLs; redirects never forward bearer credentials.
      res.pause();
      let received = 0;
      res.on('data', chunk => { received += chunk.length; if (received > maxBytes) res.destroy(new Error('服务响应超过大小限制。')); });
      res.on('error', reject);
      resolve(res);
    });
    req.on('timeout', () => req.destroy(new Error('服务连接超时，请重试。')));
    req.on('error', reject); req.end(body);
  });
}
async function readJson(res) {
  const chunks = [];
  for await (const chunk of res) chunks.push(chunk);
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('服务未返回有效 JSON。'); }
}
async function jsonRequest(url, options) {
  return readJson(await request(url, options));
}

async function* limitedFetchBody(body, maxBytes, truncate = false) {
  if (!body) return;
  const reader = body.getReader();
  let remaining = maxBytes;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      if (!truncate && value.byteLength > remaining) throw new Error('服务响应超过大小限制。');
      const chunk = value.subarray(0, remaining);
      if (chunk.byteLength) yield Buffer.from(chunk);
      remaining -= chunk.byteLength;
      if (truncate && !remaining) return;
    }
  } finally { await reader.cancel().catch(() => {}); }
}

// Electron's net.fetch uses Chromium and reads the desktop's system proxy configuration.
function createFetchTransport(fetch) {
  async function fetchRequest(url, {
    method = 'GET', headers = {}, body, signal, timeout = 25000, maxBytes = 4 * 1024 * 1024,
  } = {}) {
    const address = new URL(url);
    if (address.protocol !== 'https:' || address.username || address.password) throw new Error('远程服务必须使用 HTTPS。');
    const deadline = AbortSignal.timeout(timeout);
    const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let response;
    try {
      response = await fetch(address.href, {
        method, headers, body, signal: requestSignal,
        credentials: 'omit', redirect: 'error', cache: 'no-store',
      });
    } catch (error) {
      if (requestSignal.aborted) throw requestSignal.reason;
      const code = error.message?.match(/\bnet::(ERR_[A-Z0-9_]{1,80})\b/)?.[1];
      throw Object.assign(new Error('无法连接 OpenAI 官方服务，请检查本机网络后重试。'), { code });
    }
    const responseHeaders = Object.fromEntries(response.headers);
    const webpage = /^text\/html\b/i.test(responseHeaders['content-type'] || '');
    if (!response.ok || webpage) {
      const chunks = [];
      try {
        for await (const chunk of limitedFetchBody(response.body, 32 * 1024, true)) chunks.push(chunk);
      } catch (error) {
        if (requestSignal.aborted) throw requestSignal.reason;
      }
      const failure = responseError(response.status, responseHeaders, Buffer.concat(chunks).toString('utf8'));
      if (webpage) failure.webpage = true;
      throw failure;
    }
    const stream = Readable.from(limitedFetchBody(response.body, maxBytes));
    stream.headers = responseHeaders;
    return stream;
  }
  return {
    request: fetchRequest,
    jsonRequest: async (url, options = {}) => readJson(await fetchRequest(url, {
      ...options, headers: { Accept: 'application/json', ...options.headers },
    })),
  };
}
async function consumeSse(stream, onEvent) {
  const decoder = new TextDecoder(); let pending = '';
  async function lines() {
    let boundary;
    while ((boundary = pending.indexOf('\n\n')) >= 0) {
      const frame = pending.slice(0, boundary); pending = pending.slice(boundary + 2);
      const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      if (data && data !== '[DONE]') { let event; try { event = JSON.parse(data); } catch { throw new Error('模型流式响应格式无效。'); } await onEvent(event); }
    }
    if (pending.length > 4 * 1024 * 1024) throw new Error('模型响应事件过大。');
  }
  for await (const chunk of stream) { pending += decoder.decode(chunk, { stream: true }); pending = pending.replace(/\r\n/g, '\n'); await lines(); }
  pending += decoder.decode(); if (pending.trim()) { pending += '\n\n'; await lines(); }
}
module.exports = { request, jsonRequest, createFetchTransport, consumeSse };
