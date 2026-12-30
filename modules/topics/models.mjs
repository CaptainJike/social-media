// Public presets only. An editable base URL always belongs to the separate custom profile.
export const providers = {
  local: { label: '本地 Qwen', models: [], protocol: 'local', baseUrl: '' },
  openai: {
    label: 'OpenAI', models: ['gpt-4.1-mini', 'gpt-4.1', 'gpt-5-mini'],
    protocol: 'responses', baseUrl: 'https://api.openai.com/v1',
  },
  deepseek: {
    label: 'DeepSeek', models: ['deepseek-flash', 'deepseek-v4-pro'],
    protocol: 'chat', baseUrl: 'https://api.deepseek.com',
  },
  qwen: {
    label: '通义千问 · 百炼', models: ['qwen-plus', 'qwen-flash', 'qwen-max'],
    protocol: 'chat', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  },
  gemini: {
    label: 'Gemini', models: ['gemini-3.6-flash', 'gemini-3.5-flash-lite'],
    protocol: 'chat', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
  },
  custom: { label: '自定义 API', models: [], protocol: 'chat', baseUrl: '' },
}

export function target({ provider, protocol, baseUrl }) {
  if (provider === 'local') return { endpoint: '', requiresKey: false }
  const path = protocol === 'responses' ? '/responses' : '/chat/completions'
  if (provider !== 'custom') return { endpoint: providers[provider].baseUrl + path, requiresKey: true }
  const input = typeof baseUrl === 'string' ? baseUrl.trim() : ''
  if (!/^https?:\/\//i.test(input) || input.length > 512 || /[\s\\?#@%]/.test(input) ||
    /\/\.{1,2}(\/|$)/.test(input) || !URL.canParse(input))
    throw Error('请填写 API 地址，勿包含密钥、登录信息、查询参数或片段。')
  const url = new URL(input)
  const loopback = ['localhost', '127.0.0.1'].includes(url.hostname)
  if (loopback) {
    if (!/^https?:\/\/(?:127\.0\.0\.1|localhost):\d+(?:\/|$)/i.test(input) || !url.port || +url.port < 1024)
      throw Error('本机模型请明确指定 1024 以上的服务端口。')
  } else if (url.protocol !== 'https:' || !/^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/i.test(url.hostname) ||
    /(?:^|\.)(localhost|local|internal|lan)$/i.test(url.hostname)) {
    throw Error('请使用公网 HTTPS 域名，或填写本机地址 http://127.0.0.1:端口/v1。')
  }
  let base = url.pathname.replace(/\/+$/, '')
  if (/\/(chat\/completions|responses)$/i.test(base)) {
    if (!base.endsWith(path)) throw Error('地址的接口路径与选定协议不一致。')
    base = base.slice(0, -path.length)
  } else if (!base) base = '/v1'
  if (loopback && base !== '/v1') throw Error('本机模型只支持 /v1 下的标准接口。')
  if (!/^[/a-zA-Z0-9._~-]*$/.test(base)) throw Error('API 地址路径包含不支持的字符。')
  return { endpoint: url.origin + base + path, requiresKey: !loopback, baseUrl: url.origin + (base || path) }
}

export function modelLabel(config) {
  if (config.provider === 'local') return '本地 Qwen'
  return (config.name || providers[config.provider].label) + ' · ' + config.model
}

export const validModel = (text) => typeof text === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,159}$/.test(text)

export function catalogUrl(profile) {
  const { endpoint } = target(profile)
  return endpoint.replace(/\/(?:chat\/completions|responses)$/, '/models')
}

// Maximum calls per explicitly approved creative segment, including the initial plan.
export const loopLimits = { planner: 7, writer: 2 }
