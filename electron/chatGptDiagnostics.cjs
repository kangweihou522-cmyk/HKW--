const labels = {
  'authorization': '浏览器授权',
  'callback': '授权回调',
  'token': '交换授权令牌',
  'identity': '验证 OpenAI 身份',
  'refresh': '刷新授权令牌',
  'models': '读取模型列表',
  'responses': '测试或运行推理',
  'web-search': '运行联网检索',
};
const safeToken = value => typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_.-]{0,120}$/.test(value) ? value : '';
const safeRequestId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,120}$/.test(value) ? value : '';
const anyString = value => typeof value === 'string' ? value : '';

function responseError(status, headers, body) {
  let details;
  try { details = JSON.parse(body); } catch { details = {}; }
  const code = safeToken(details?.error?.code || details?.code || details?.error);
  const region = [code, details?.detail, details?.error?.message, details?.error_description]
    .some(value => /unsupported[_ ](?:country|region|territory)|(?:country|region|territory).{0,35}(?:not supported|not available|not permitted)/i.test(anyString(value)));
  return Object.assign(new Error(`OpenAI 服务请求失败（HTTP ${status}）。`), {
    status, serviceCode: code, serviceParam: safeToken(details?.error?.param || details?.param),
    requestId: safeRequestId(headers['x-request-id'] || headers['request-id'] || headers['x-openai-request-id'] || details?.request_id),
    region,
  });
}

function diagnose(stage, error) {
  const status = Number.isInteger(error.status) ? error.status : null;
  const code = safeToken(error.serviceCode || error.code);
  const requestId = safeRequestId(error.requestId);
  const step = labels[stage] || 'ChatGPT 请求';
  const known = {
    subscription_sharing_user_not_eligible: '此账户或工作区当前没有获准通过应用使用 ChatGPT 套餐。可在 ChatGPT 检查账户及工作区权限。',
    subscription_sharing_route_not_supported: 'OpenAI 拒绝了当前套餐接口路径。',
    chatpass_v2_scope_not_authorized: '该操作未获当前账户的套餐授权，请检查授权范围。',
    chatpass_v2_invalid_authorization_context: '当前授权上下文不允许该操作，请检查账户与工作区。',
    subscription_sharing_usage_limit_exceeded: 'ChatGPT 套餐用量已达上限，请在 ChatGPT 设置查看用量。',
    subscription_sharing_usage_unavailable: 'ChatGPT 套餐用量暂不可用，请稍后再试。',
    subscription_sharing_unsupported_capability: '所选模型或账户不支持这项请求功能，请检查模型和工具。',
    invalid_grant: '授权已失效或被撤销，请用当前账户重新授权。',
    access_denied: '未获得账户授权，请在浏览器核对授权选择。',
  };
  let guidance = Object.hasOwn(known, code) ? known[code] : '';
  if (error.region) guidance = 'OpenAI 返回了服务地区限制，请核对官方支持的服务地区及账户工作区设置。';
  if (error.webpage && !error.region) guidance = '此次请求收到了网页响应。请检查知页使用的系统网络设置，并复制诊断。';
  if (/^ERR_[A-Z0-9_]+$/.test(code)) guidance = '连接 OpenAI 官方服务失败，请检查本机系统网络设置。';
  if (!guidance && status === 403) guidance = stage === 'web-search'
    ? '联网工具的权限或模型能力可能受限。可先测试普通对话，或使用「网页继续」。'
    : 'OpenAI 拒绝了此步骤。请核对当前账户、工作区及套餐授权，并保留诊断信息。';
  if (!guidance && status === 401) guidance = 'OpenAI 未接受当前授权，请检查所选账户与授权。';
  if (!guidance && status === 429) guidance = '请求受限，请检查账户用量或稍后重试。';
  if (!guidance && status === 503) guidance = 'OpenAI 服务暂不可用，请稍后再试。';
  if (!guidance && status) guidance = '请求未完成，请检查该步骤并保留诊断信息。';
  if (!guidance) guidance = code
    ? (stage === 'responses' || stage === 'web-search' ? '服务未完成本次响应。' : '连接请求失败，请检查网络与账户授权。')
    : error.message;
  const message = `${step}失败${status ? `（HTTP ${status}）` : ''}。${guidance}`;
  return { stage, step, status, code, param: safeToken(error.serviceParam), requestId, message, at: Date.now() };
}

module.exports = { responseError, diagnose };
