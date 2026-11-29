/**
 * Intermediário do Nosso Caixa para a API do Pluggy (Cloudflare Workers — plano gratuito).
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
 */
const API = 'https://api.pluggy.ai';
const ALLOWED = [/^\/items\/[\w-]+$/, /^\/accounts$/, /^\/transactions$/, /^\/v2\/transactions$/];
let cached = null; // { key, exp }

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

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const allowOrigin = env.ALLOWED_ORIGIN ? (origin === env.ALLOWED_ORIGIN ? origin : 'null') : '*';
    const cors = {
      'Access-Control-Allow-Origin': allowOrigin,
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'X-App-Token',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
    if (req.method !== 'GET') return json(405, { error: 'Somente leitura' });
    if (!env.APP_TOKEN || !safeEqual(req.headers.get('X-App-Token') || '', env.APP_TOKEN)) return json(401, { error: 'Token inválido' });

    const url = new URL(req.url);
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
