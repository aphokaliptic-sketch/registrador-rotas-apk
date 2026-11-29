/* Nosso Caixa — importação automática via Open Finance (Pluggy / MeuPluggy).
 * Depende das funções globais de app.js (items, put, get, list, cats, members, render…). */
'use strict';

const OF = (() => {
  const KEY = 'nossocaixa.of';
  const API = 'https://api.pluggy.ai';
  let apiKeyCache = null, running = false, lastMsg = '';

  const conf = () => {
    try { return { mode: 'proxy', items: [], skipInternal: true, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; }
    catch { return { mode: 'proxy', items: [], skipInternal: true }; }
  };
  const save = (c) => localStorage.setItem(KEY, JSON.stringify(c));
  const ready = (c = conf()) => c.items.length > 0 && (c.mode === 'proxy' ? !!c.proxyUrl : !!(c.clientId && c.clientSecret));

  // ---------- chamadas à API ----------
  async function apiKey(c) {
    if (apiKeyCache && apiKeyCache.exp > Date.now()) return apiKeyCache.key;
    const r = await fetch(API + '/auth', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: c.clientId, clientSecret: c.clientSecret }),
    });
    if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'Client ID ou Client Secret inválidos.' : `Pluggy respondeu ${r.status} ao autenticar.`);
    apiKeyCache = { key: (await r.json()).apiKey, exp: Date.now() + 90 * 60 * 1000 };
    return apiKeyCache.key;
  }
  async function api(path) {
    const c = conf();
    let r;
    try {
      if (c.mode === 'proxy') {
        r = await fetch(c.proxyUrl.replace(/\/+$/, '') + path, { headers: { 'X-App-Token': c.proxyToken || '' } });
      } else {
        r = await fetch(API + path, { headers: { 'X-API-KEY': await apiKey(c) } });
      }
    } catch (e) {
      if (e instanceof TypeError) {
        throw new Error(c.mode === 'proxy'
          ? 'Não consegui falar com o intermediário. Confira o endereço do Worker e a internet.'
          : 'O navegador bloqueou a conexão direta com o Pluggy. Use o modo "Intermediário" (veja o README).');
      }
      throw e;
    }
    if (r.status === 401 && c.mode === 'proxy') throw new Error('Token do intermediário incorreto.');
    if (!r.ok) throw new Error(`Pluggy respondeu ${r.status}: ${(await r.text()).slice(0, 160)}`);
    return r.json();
  }
  // GET /v2/transactions — paginação por cursor: { results, next } (next = link com ?after=…, ou null)
  async function allTransactions(accountId, from) {
    const out = [];
    let after = null;
    for (let i = 0; i < 100; i++) {
      let q = `/v2/transactions?accountId=${encodeURIComponent(accountId)}&dateFrom=${from}`;
      if (after) q += `&after=${encodeURIComponent(after)}`;
      const res = await api(q);
      out.push(...(res.results || []));
      if (!res.next) break;
      after = new URL(res.next, 'https://api.pluggy.ai').searchParams.get('after');
      if (!after) break;
    }
    return out;
  }

  // ---------- classificação ----------
  // Categorias do Pluggy (em inglês) → categorias do app. A ordem importa: as mais específicas vêm primeiro.
  const MAP = [
    ['salary', 'salario'], ['retirement', 'salario'], ['entrepreneurial', 'extra'], ['non-recurring income', 'extra'],
    ['government aid', 'outras_rec'], ['interest', 'invest'], ['dividend', 'invest'], ['proceeds', 'invest'],
    ['groceries', 'mercado'], ['supermarket', 'mercado'],
    ['food delivery', 'fora'], ['eating out', 'fora'], ['restaurant', 'fora'], ['food and drinks', 'fora'],
    ['gas station', 'transporte'], ['parking', 'transporte'], ['toll', 'transporte'], ['taxi', 'transporte'], ['ride', 'transporte'],
    ['public transportation', 'transporte'], ['car rental', 'transporte'], ['vehicle', 'transporte'], ['automotive', 'transporte'], ['transportation', 'transporte'],
    ['rent', 'moradia'], ['urban land', 'moradia'], ['housing', 'moradia'],
    ['water', 'contas'], ['electricity', 'contas'], ['gas', 'contas'], ['utilities', 'contas'],
    ['telecommunications', 'contas'], ['internet', 'contas'], ['mobile', 'contas'],
    ['video streaming', 'assinaturas'], ['music streaming', 'assinaturas'], ['digital services', 'assinaturas'], ['tv', 'assinaturas'],
    ['pharmacy', 'saude'], ['dentist', 'saude'], ['hospital', 'saude'], ['optometry', 'saude'], ['health', 'saude'], ['gym', 'saude'], ['wellness', 'saude'],
    ['pet', 'pets'], ['kids', 'filhos'], ['toys', 'filhos'],
    ['school', 'educacao'], ['university', 'educacao'], ['course', 'educacao'], ['bookstore', 'educacao'], ['education', 'educacao'],
    ['travel', 'lazer'], ['airport', 'lazer'], ['accomodation', 'lazer'], ['accommodation', 'lazer'], ['cinema', 'lazer'], ['sporting', 'lazer'], ['museum', 'lazer'], ['leisure', 'lazer'],
    ['houseware', 'compras'], ['clothing', 'compras'], ['electronics', 'compras'], ['online shopping', 'compras'], ['shopping', 'compras'],
  ];
  // Movimentações que não são gasto nem renda de verdade (evitam contar em dobro)
  const INTERNAL_CATS = ['same person transfer', 'credit card payment', 'investments'];
  const INTERNAL_DESC = /(pagamento|pgto|pag)\.?\s*(de\s*)?fatura|aplica[cç][aã]o|resgate|transf.*mesma titularidade/i;

  const ruleKey = (desc) => norm(desc).replace(/[\d*#/.\-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  const pretty = (s) => {
    s = (s || '').replace(/\s+/g, ' ').trim();
    if (s && s === s.toUpperCase()) s = s.toLowerCase().replace(/(^|\s)\S/g, (m) => m.toUpperCase());
    return s;
  };

  function guessCat(t, type) {
    const valid = (id) => { const c = get('cat', id); return c && c.type === type ? id : null; };
    const rule = get('rule', ruleKey(t.description));
    if (rule && valid(rule.cat)) return rule.cat;
    const pc = (t.category || '').toLowerCase();
    for (const [k, id] of MAP) if (pc.includes(k) && valid(id)) return id;
    const n = norm(t.description);
    const byKey = cats(type).find((c) => c.keys?.some((k) => new RegExp(`\\b${k}\\b`).test(n)));
    if (byKey) return byKey.id;
    return type === 'receita' ? (valid('outras_rec') || cats('receita')[0]?.id) : (valid('outros') || cats('despesa')[0]?.id);
  }

  function toTx(t, account, item, bank) {
    // Pluggy: conta corrente → negativo é saída; cartão de crédito → positivo é compra
    // "type" do Pluggy diz a direção do dinheiro (DEBIT = saiu, CREDIT = entrou).
    // Sem ele, usa o sinal: conta corrente → negativo é saída; cartão → positivo é compra.
    const signed = account.type === 'CREDIT' ? -t.amount : t.amount;
    const type = t.type === 'DEBIT' ? 'despesa' : t.type === 'CREDIT' ? 'receita' : (signed < 0 ? 'despesa' : 'receita');
    let desc = pretty(t.description || t.descriptionRaw) || 'Lançamento do banco';
    const cc = t.creditCardMetadata;
    if (cc && cc.totalInstallments > 1 && !/\d+\s*\/\s*\d+/.test(desc)) desc += ` (${cc.installmentNumber}/${cc.totalInstallments})`;
    const method = account.type === 'CREDIT' ? 'Crédito'
      : /pix/i.test(t.description + ' ' + (t.paymentData?.paymentMethod || '') + ' ' + (t.category || '')) ? 'Pix'
      : /boleto/i.test(t.description) ? 'Boleto' : 'Débito';
    return {
      id: 'of_' + t.id, type, amount: Math.round(Math.abs(t.amount) * 100) / 100, desc,
      cat: guessCat(t, type), member: item.member || 'familia', date: (t.date || '').slice(0, 10), method,
      source: 'of', bank, account: account.name || account.marketingName || '', ofCategory: t.category || '',
    };
  }

  // ---------- sincronização ----------
  async function sync({ silent = false } = {}) {
    const c = conf();
    if (running) return;
    if (!ready(c)) { if (!silent) toast('Configure o Open Finance em Ajustes.'); return; }
    if (!navigator.onLine) { if (!silent) toast('Sem internet.'); return; }
    running = true; lastMsg = 'Atualizando…'; refreshUi();
    const from = c.lastSync
      ? new Date(c.lastSync - 10 * 864e5).toISOString().slice(0, 10)
      : (c.since || addMonths(todayISO(), -2));
    let added = 0, skipped = 0;
    try {
      for (const item of c.items) {
        let bank = item.label || 'Banco';
        try { const it = await api(`/items/${encodeURIComponent(item.id)}`); bank = item.label || it.connector?.name || bank; } catch { /* segue com o rótulo */ }
        const accs = (await api(`/accounts?itemId=${encodeURIComponent(item.id)}`)).results || [];
        for (const acc of accs) {
          for (const t of await allTransactions(acc.id, from)) {
            if (t.status === 'PENDING') continue;          // pendentes mudam de id ao compensar
            if (items['tx_of_' + t.id]) continue;          // já importado (ou excluído de propósito)
            if (c.skipInternal && (INTERNAL_CATS.some((k) => (t.category || '').toLowerCase() === k) || INTERNAL_DESC.test(t.description || ''))) { skipped++; continue; }
            if (!t.amount) continue;
            put('tx', toTx(t, acc, item, bank));
            added++;
          }
        }
      }
      c.lastSync = Date.now(); c.lastAdded = added; save(c);
      lastMsg = '';
      toast(added ? `🏦 ${added} lançamento(s) importado(s) dos bancos` : '🏦 Bancos em dia — nada novo');
    } catch (e) {
      console.error(e);
      lastMsg = 'Erro: ' + e.message;
      if (!silent) toast(e.message);
    } finally {
      running = false; render();
    }
    return { added, skipped };
  }

  function learn(oldTx, newCat) {
    if (!oldTx || oldTx.source !== 'of' || oldTx.cat === newCat) return;
    const k = ruleKey(oldTx.desc.replace(/\(\d+\/\d+\)/, ''));
    if (k) put('rule', { id: k, cat: newCat });
    // aplica a mesma correção aos outros importados com a mesma descrição
    for (const t of list('tx')) if (t.source === 'of' && t.id !== oldTx.id && ruleKey(t.desc.replace(/\(\d+\/\d+\)/, '')) === k && t.cat === oldTx.cat) put('tx', { ...t, cat: newCat });
  }

  // ---------- interface ----------
  const ago = (ms) => {
    const m = Math.round((Date.now() - ms) / 60000);
    return m < 1 ? 'agora' : m < 60 ? `há ${m} min` : m < 1440 ? `há ${Math.round(m / 60)} h` : `há ${Math.round(m / 1440)} dia(s)`;
  };
  function refreshUi() { const el = $('#ofStatus'); if (el) el.innerHTML = statusLine(); }
  function statusLine() {
    const c = conf();
    if (running) return '⏳ Atualizando bancos…';
    if (lastMsg) return `⚠️ ${esc(lastMsg)}`;
    return c.lastSync ? `🏦 Bancos atualizados ${ago(c.lastSync)}` : '🏦 Bancos ainda não sincronizados';
  }

  function homeHtml() {
    if (!ready()) return `<section class="card inline" style="justify-content:space-between"><span class="small">🏦 Conecte seus bancos pelo Open Finance para os gastos entrarem sozinhos.</span><button class="ghost" data-go="settings">Conectar</button></section>`;
    return `<section class="card inline" style="justify-content:space-between"><span class="small" id="ofStatus">${statusLine()}</span><button class="ghost" id="ofSyncHome" ${running ? 'disabled' : ''}>Atualizar</button></section>`;
  }

  function settingsHtml() {
    const c = conf();
    const memOpts = (sel) => members().map((m) => `<option value="${m.id}" ${sel === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('');
    return `
  <section class="card stack" id="ofCard">
    <h3>🏦 Open Finance: importar gastos dos bancos</h3>
    <p class="small">Puxa automaticamente as transações das contas e cartões de vocês via <b>Pluggy / MeuPluggy</b> (gratuito para uso pessoal). Passo a passo no README.</p>
    <div class="small" id="ofStatus">${statusLine()}</div>
    <label>Modo de conexão
      <select id="ofMode">
        <option value="proxy" ${c.mode === 'proxy' ? 'selected' : ''}>Intermediário (recomendado)</option>
        <option value="direct" ${c.mode === 'direct' ? 'selected' : ''}>Direto (credenciais no aparelho)</option>
      </select>
    </label>
    <div id="ofProxy" class="stack" ${c.mode === 'proxy' ? '' : 'hidden'}>
      <label>Endereço do Worker <input id="ofProxyUrl" value="${esc(c.proxyUrl || '')}" placeholder="https://nosso-caixa-of.SEU-USUARIO.workers.dev"></label>
      <label>Token do Worker (APP_TOKEN) <input id="ofProxyToken" type="password" value="${esc(c.proxyToken || '')}" autocomplete="off"></label>
    </div>
    <div id="ofDirect" class="stack" ${c.mode === 'direct' ? '' : 'hidden'}>
      <label>Client ID <input id="ofClientId" value="${esc(c.clientId || '')}" autocomplete="off"></label>
      <label>Client Secret <input id="ofClientSecret" type="password" value="${esc(c.clientSecret || '')}" autocomplete="off"></label>
      <p class="small">As credenciais ficam só neste aparelho e não vão para a sincronização da família.</p>
    </div>

    <b style="margin-top:6px">Bancos conectados (Item IDs)</b>
    ${c.items.length ? c.items.map((it, i) => `
      <div class="inline">
        <input class="grow" value="${esc(it.label || '')}" data-of-label="${i}" placeholder="Nome (ex.: Nubank dela)">
        <select data-of-member="${i}">${memOpts(it.member)}</select>
        <button class="ghost danger" data-of-del="${i}">✕</button>
      </div>
      <small class="small">ID: ${esc(it.id)}</small>`).join('') : '<p class="small">Nenhum banco ainda.</p>'}
    <form id="ofAdd" class="inline">
      <input name="id" class="grow" placeholder="Item ID (ex.: 3f1c…)" required>
      <input name="label" style="width:120px" placeholder="Nome">
      <select name="member">${memOpts('eu')}</select>
      <button class="ghost">Adicionar</button>
    </form>

    <div class="row">
      <label>Na 1ª vez, importar desde <input type="date" id="ofSince" value="${esc(c.since || addMonths(todayISO(), -2))}"></label>
      <label class="check"><input type="checkbox" id="ofSkip" ${c.skipInternal ? 'checked' : ''}> Ignorar pagamento de fatura, transferências entre contas próprias e aplicações</label>
    </div>
    <div class="inline">
      <button class="primary" id="ofSave">Salvar</button>
      <button class="ghost" id="ofSyncNow" ${running ? 'disabled' : ''}>Sincronizar agora</button>
      <button class="ghost danger" id="ofReset" title="Volta a buscar desde a data inicial">Reimportar período</button>
    </div>
    <p class="small">Quando você corrigir a categoria de um gasto importado, o app aprende e usa a mesma categoria nas próximas importações.</p>
  </section>`;
  }

  function bind(v) {
    $$('[data-go]', v).forEach((b) => b.onclick = () => { tab = b.dataset.go; render(); setTimeout(() => $('#ofCard')?.scrollIntoView({ behavior: 'smooth' }), 50); });
    const h = $('#ofSyncHome', v); if (h) h.onclick = () => sync();
    if (!$('#ofCard', v)) return;
    const read = () => {
      const c = conf();
      c.mode = $('#ofMode').value;
      c.proxyUrl = $('#ofProxyUrl').value.trim(); c.proxyToken = $('#ofProxyToken').value.trim();
      c.clientId = $('#ofClientId').value.trim(); c.clientSecret = $('#ofClientSecret').value.trim();
      c.since = $('#ofSince').value; c.skipInternal = $('#ofSkip').checked;
      $$('[data-of-label]').forEach((el) => c.items[+el.dataset.ofLabel].label = el.value.trim());
      $$('[data-of-member]').forEach((el) => c.items[+el.dataset.ofMember].member = el.value);
      apiKeyCache = null; save(c); return c;
    };
    $('#ofMode').onchange = (e) => { $('#ofProxy').hidden = e.target.value !== 'proxy'; $('#ofDirect').hidden = e.target.value !== 'direct'; };
    $('#ofAdd').onsubmit = (e) => {
      e.preventDefault();
      const c = read(), f = new FormData(e.target), id = f.get('id').trim();
      if (c.items.some((i) => i.id === id)) { toast('Este Item ID já está na lista.'); return; }
      c.items.push({ id, label: f.get('label').trim(), member: f.get('member') }); save(c); render();
    };
    $$('[data-of-del]').forEach((b) => b.onclick = () => { const c = read(); c.items.splice(+b.dataset.ofDel, 1); save(c); render(); });
    $('#ofSave').onclick = () => { read(); toast('Configuração salva.'); render(); };
    $('#ofSyncNow').onclick = () => { read(); sync(); };
    $('#ofReset').onclick = () => {
      if (!confirm('Buscar de novo desde a data inicial? Lançamentos já importados (ou que você excluiu) não são duplicados.')) return;
      const c = read(); delete c.lastSync; save(c); sync();
    };
  }

  // sincroniza sozinho ao abrir o app (no máximo a cada 4 horas)
  function auto() {
    const c = conf();
    if (ready(c) && navigator.onLine && (!c.lastSync || Date.now() - c.lastSync > 4 * 3600e3)) sync({ silent: true });
  }

  return { sync, learn, homeHtml, settingsHtml, bind, auto, ready, _toTx: toTx };
})();

window.OF = OF;
render();
setTimeout(OF.auto, 1500);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') OF.auto(); });
