/**
 * Intermediário do Nosso Caixa para a API do Pluggy e para o assistente de IA (Cloudflare Workers — plano gratuito).
 *
 * Por que existe: o Client Secret do Pluggy não deve ficar no navegador, e a API do Pluggy
 * não é feita para ser chamada direto de páginas web. Este Worker guarda o segredo e repassa
 * apenas consultas de LEITURA (itens, contas e transações).
 *
 * Variáveis (Settings → Variables and Secrets do Worker, todas como "Secret"):
 *   PLUGGY_CLIENT_ID      — Client ID da sua aplicação no Pluggy
 *   PLUGGY_CLIENT_SECRET  — Client Secret
 *   APP_TOKEN             — uma senha longa que você inventa; o app envia no cabeçalho X-App-Token
 *   ALLOWED_ORIGIN        — (opcional) ex.: https://seuusuario.github.io — restringe quem pode chamar
 *   ANTHROPIC_API_KEY     — (assistente de IA) chave da API da Anthropic (console.anthropic.com)
 *
 * Rota da IA: POST /ai/v1/messages → api.anthropic.com/v1/messages, com a chave guardada aqui.
 * Só aceita os modelos de AI_MODELS e limita o tamanho da resposta, para a chave não ser usada para outra coisa.
 */
const API = 'https://api.pluggy.ai';
const ALLOWED = [/^\/items\/[\w-]+$/, /^\/accounts$/, /^\/transactions$/, /^\/v2\/transactions$/];
let cached = null; // { key, exp }
const AI_MODELS = ['claude-opus-5-5'];
const AI_MAX_TOKENS = 16000;

async function apiKey(env) {
  if (cached && cached.exp > Date.now()) return cached.key;
  const r = await fetch(API + '/auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: env.PLUGGY_CLIENT_ID, clientSecret: env.PLUGGY_CLIENT_SECRET }),
  });
  if (!r.ok) throw new Error('auth ' + r.status);
  cached = { key: (await r.json()).apiKey, exp: Date.now() + 90 * 60 * 1000 };
  return cached.key;
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// Repassa a conversa do assistente para a Anthropic, com a chave guardada no Worker
async function aiProxy(req, env, url, json, cors) {
  const fail = (status, type, message) => json(status, { type: 'error', error: { type, message } });
  if (!env.ANTHROPIC_API_KEY) return fail(500, 'api_error', 'Falta o Secret ANTHROPIC_API_KEY no Worker');
  let body;
  try { body = await req.json(); } catch { return fail(400, 'invalid_request_error', 'JSON inválido'); }
  if (!AI_MODELS.includes(body.model)) return fail(400, 'invalid_request_error', 'Modelo não permitido neste intermediário');
  body.max_tokens = Math.min(Number(body.max_tokens) || 4096, AI_MAX_TOKENS);
  const headers = {
    'Content-Type': 'application/json',
    'x-api-key': env.ANTHROPIC_API_KEY,
    'anthropic-version': req.headers.get('anthropic-version') || '2023-06-01',
  };
  const beta = req.headers.get('anthropic-beta');
  if (beta) headers['anthropic-beta'] = beta;
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages' + url.search, { method: 'POST', headers, body: JSON.stringify(body) });
    return new Response(r.body, { status: r.status, headers: { ...cors, 'Content-Type': r.headers.get('Content-Type') || 'application/json' } });
  } catch (e) {
    return fail(502, 'api_error', 'Falha ao falar com a Anthropic: ' + e.message);
  }
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const allowOrigin = env.ALLOWED_ORIGIN ? (origin === env.ALLOWED_ORIGIN ? origin : 'null') : '*';
    const cors = {
      'Access-Control-Allow-Origin': allowOrigin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      // o SDK da Anthropic envia vários cabeçalhos próprios: libera os que o navegador pedir
      'Access-Control-Allow-Headers': req.headers.get('Access-Control-Request-Headers') || 'X-App-Token, Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
    const url = new URL(req.url);
    const isAI = req.method === 'POST' && url.pathname === '/ai/v1/messages';
    if (req.method !== 'GET' && !isAI) return json(405, { error: 'Somente leitura' });
    if (!env.APP_TOKEN || !safeEqual(req.headers.get('X-App-Token') || '', env.APP_TOKEN)) {
      return isAI ? json(401, { type: 'error', error: { type: 'authentication_error', message: 'Token do app inválido' } }) : json(401, { error: 'Token inválido' });
    }
    if (isAI) return aiProxy(req, env, url, json, cors);
    // diagnóstico para o botão "Verificar conexão" do app (não revela a chave)
    if (req.method === 'GET' && url.pathname === '/ai/status') return json(200, { ok: true, versao: 2, chaveAnthropic: !!env.ANTHROPIC_API_KEY });

    if (!ALLOWED.some((re) => re.test(url.pathname))) return json(404, { error: 'Rota não permitida' });

    try {
      let r = await fetch(API + url.pathname + url.search, { headers: { 'X-API-KEY': await apiKey(env) } });
      if (r.status === 401 || r.status === 403) { // chave expirou antes do previsto
        cached = null;
        r = await fetch(API + url.pathname + url.search, { headers: { 'X-API-KEY': await apiKey(env) } });
      }
      return new Response(r.body, { status: r.status, headers: { ...cors, 'Content-Type': 'application/json' } });
    } catch (e) {
      return json(502, { error: 'Falha ao falar com o Pluggy: ' + e.message });
    }
  },
};
