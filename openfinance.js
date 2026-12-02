/* Nosso Caixa — importação automática via Open Finance (Pluggy / MeuPluggy).
 * Depende das funções globais de app.js (items, put, get, list, cats, members, render…). */
'use strict';

const OF = (() => {
  const KEY = 'nossocaixa.of';
  const SKIP_KEY = 'nossocaixa.of.skipped';
  // Lançamentos que a importação deixou de fora, com o motivo — para o usuário conferir e importar se quiser
  const skippedMap = () => { try { return JSON.parse(localStorage.getItem(SKIP_KEY) || '{}'); } catch { return {}; } };
  const saveSkipped = (m) => {
    const arr = Object.values(m).sort((a, b) => b.tx.date.localeCompare(a.tx.date)).slice(0, 300);
    try { localStorage.setItem(SKIP_KEY, JSON.stringify(Object.fromEntries(arr.map((x) => [x.tx.id, x])))); } catch { /* cheio */ }
  };
  // Nomes/CPFs de vocês: digitados em Ajustes + titulares das contas conectadas (vindos do Pluggy).
  // Ficam só neste aparelho (não vão para a sincronização da família).
  function familyIds() {
    const c = conf();
    const names = [...(c.familyNames || '').split(','), ...(c.owners || [])]
      .map((n) => norm(n).replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim())
      .filter((n) => n.length >= 3);
    // "ana angelica souza" → procura "ana angelica" (primeiro + segundo nome) para tolerar nomes cortados
    const patterns = [...new Set(names.map((n) => n.split(' ').filter((w) => w.length >= 2).slice(0, 2).join(' ')))]
      .filter((n) => n.length >= 3)
      .map((n) => new RegExp(`(^|[^a-z])${n.replace(/ /g, '\\s+')}([^a-z]|$)`));
    const docs = new Set((c.ownerDocs || []).map((d) => String(d).replace(/\D/g, '')).filter((d) => d.length >= 11));
    return { patterns, docs };
  }
  function coupleMatchText(text, ids = familyIds()) {
    const n = norm(text || '');
    return ids.patterns.some((re) => re.test(n));
  }
  // Olha só a OUTRA PONTA da movimentação: numa saída, quem recebeu; numa entrada, quem pagou.
  // (O pagador de uma compra é sempre o próprio titular — não pode contar como "casal".)
  function coupleMatch(t, ids = familyIds()) {
    const out = t.type ? t.type === 'DEBIT' : t.amount < 0;
    const other = out ? t.paymentData?.receiver : t.paymentData?.payer;
    if (other) {
      const doc = String(other.documentNumber?.value || '').replace(/\D/g, '');
      if (doc && ids.docs.has(doc)) return true;
      if (other.name) return coupleMatchText(other.name, ids);
      if (doc) return false;
    }
    // sem dados da outra ponta: usa a descrição (ex.: "Pix enviado para Ana Angélica")
    return coupleMatchText([t.description, t.descriptionRaw].filter(Boolean).join(' | '), ids);
  }

  function internalReason(t) {
    const cat = (t.category || '').toLowerCase();
    if (cat === 'credit card payment') return 'pagamento de fatura';
    if (cat === 'same person transfer') return 'transferência entre contas próprias';
    if (cat === 'investments') return 'investimento / aplicação';
    const m = (t.description || '').match(INTERNAL_DESC);
    if (m) return /fatura/i.test(m[0]) ? 'pagamento de fatura' : /resgate/i.test(m[0]) ? 'resgate de aplicação' : /aplica/i.test(m[0]) ? 'aplicação' : 'transferência entre contas próprias';
    return null;
  }
  const API = 'https://api.pluggy.ai';
  let apiKeyCache = null, running = false, lastMsg = '';

  const conf = () => {
    try { return { mode: 'proxy', items: [], skipInternal: true, incomeKeys: 'portabilidade, salário, BRB', ...JSON.parse(localStorage.getItem(KEY) || '{}') }; }
    catch { return { mode: 'proxy', items: [], skipInternal: true, incomeKeys: 'portabilidade, salário, BRB' }; }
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
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  const TEMPORARY = [429, 500, 502, 503, 504];
  async function api(path) {
    const waits = [2000, 5000, 10000];
    for (let attempt = 0; ; attempt++) {
      try {
        return await apiOnce(path);
      } catch (e) {
        if (!e.temporary || attempt >= waits.length) throw e;
        lastMsg = `O Pluggy está lento, tentando de novo (${attempt + 1}/${waits.length})…`; refreshUi();
        await sleep(waits[attempt]);
      }
    }
  }
  async function apiOnce(path) {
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
    if (!r.ok) {
      const body = (await r.text()).slice(0, 160);
      const err = new Error(TEMPORARY.includes(r.status)
        ? `O Pluggy não respondeu a tempo (erro ${r.status}${body ? ': ' + body.replace(/[{}"]/g, ' ').trim().slice(0, 90) : ''}). Tente de novo em alguns minutos.`
        : `Pluggy respondeu ${r.status}: ${body}`);
      err.temporary = TEMPORARY.includes(r.status);
      throw err;
    }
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
    ['interest', 'juros'], ['bank fees', 'juros'], ['taxes', 'juros'], ['loans', 'emprestimo'], ['financing', 'emprestimo'],
    ['travel', 'lazer'], ['airport', 'lazer'], ['accomodation', 'lazer'], ['accommodation', 'lazer'], ['cinema', 'lazer'], ['sporting', 'lazer'], ['museum', 'lazer'], ['leisure', 'lazer'],
    ['houseware', 'compras'], ['clothing', 'compras'], ['electronics', 'compras'], ['online shopping', 'compras'], ['shopping', 'compras'],
  ];
  // Movimentações que não são gasto nem renda de verdade (evitam contar em dobro)
  const INTERNAL_CATS = ['same person transfer', 'credit card payment', 'investments'];
  const INTERNAL_DESC = /(pagamento|pgto|pag)\.?\s*(de\s*)?fatura|aplica[cç][aã]o|resgate|transf.*mesma titularidade/i;
  const REFUND_DESC = /estorno|reembolso|devolu[cç][aã]o|cancelamento de compra|chargeback/i;
  const cardCreditReason = (desc) => REFUND_DESC.test(desc || '') ? null
    : CARD_PAYMENT_DESC.test(desc || '') ? 'pagamento de fatura' : 'crédito no cartão (ajuste, não é renda)';
  const CARD_PAYMENT_DESC = /inclus[aã]o de pagamento|pagamento (recebido|efetuado|ciclo)|pgto\.? (recebido|cart)|pagamento de cart[aã]o|credito de pagamento/i;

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
    // "Mercado Pago"/"Mercado Livre" não é supermercado: tira esses nomes antes de procurar palavras-chave
    const n = norm(t.description).replace(/mercado\s*(pago|livre)|mercadopago|mercadolivre|\bmp\s*\*/g, ' ');
    const byKey = cats(type).find((c) => c.keys?.some((k) => new RegExp(`\\b${k}\\b`).test(n)));
    if (byKey) return byKey.id;
    return type === 'receita' ? (valid('outras_rec') || cats('receita')[0]?.id) : (valid('outros') || cats('despesa')[0]?.id);
  }

  // Entradas que sempre contam como receita (ex.: salário que chega por portabilidade de outro banco,
  // que o Pluggy marca como "transferência entre contas próprias" por ser do mesmo CPF).
  // Códigos dos bancos (COMPE e ISPB) para reconhecer quem enviou mesmo quando a descrição não traz o nome
  const BANK_CODES = { brb: ['070', '00000208'] };
  const stripZeros = (v) => String(v || '').replace(/\D/g, '').replace(/^0+/, '');
  function incomeMatch(t) {
    const keys = (conf().incomeKeys || '').split(',').map((k) => norm(k).trim()).filter(Boolean);
    if (!keys.length) return false;
    const p = t.paymentData?.payer || {};
    const codes = [stripZeros(p.routingNumber), stripZeros(p.routingNumberISPB)].filter(Boolean);
    for (const k of keys) {
      const wanted = /^\d+$/.test(k) ? [k] : (BANK_CODES[k] || []);
      if (wanted.some((w) => codes.includes(stripZeros(w)))) return true;
    }
    const hay = norm([t.description, t.descriptionRaw, p.name, p.institution, p.bankName, t.merchant?.name].filter(Boolean).join(' '));
    return keys.some((k) => new RegExp(`(^|[^a-z0-9])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`).test(hay));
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
      cat: type === 'receita' && incomeMatch(t) && !get('rule', ruleKey(t.description)) && get('cat', 'salario') ? 'salario' : guessCat(t, type), member: item.member || 'familia', date: (t.date || '').slice(0, 10), method,
      source: 'of', bank, account: account.name || account.marketingName || '', accountId: account.id, ofCategory: t.category || '',
    };
  }

  const dayDiff = (a, b) => Math.round((new Date(a + 'T12:00:00') - new Date(b + 'T12:00:00')) / 864e5);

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
    let added = 0, skipped = 0, cleaned = 0;
    const skipMap = skippedMap();
    const failed = [];
    const isConfigError = (e) => e.temporary === undefined && !/Pluggy respondeu/.test(e.message);
    try {
      // Fase 1: contas de todos os bancos (descobre os titulares antes de classificar as transferências)
      const work = [];
      const owners = new Set(c.owners || []), docs = new Set(c.ownerDocs || []);
      for (const item of c.items) {
        let bank = item.label || 'Banco';
        try {
          try { const it = await api(`/items/${encodeURIComponent(item.id)}`); bank = item.label || it.connector?.name || bank; } catch (e) { if (isConfigError(e)) throw e; }
          const accs = (await api(`/accounts?itemId=${encodeURIComponent(item.id)}`)).results || [];
          for (const acc of accs) {
            if (acc.owner) owners.add(String(acc.owner).trim());
            if (acc.taxNumber) docs.add(String(acc.taxNumber).replace(/\D/g, ''));
            const cd = acc.creditData || {};
            put('acct', {
              id: acc.id, bank, member: item.member || 'familia', name: acc.marketingName || acc.name || '', type: acc.type,
              subtype: acc.subtype || '', number: String(acc.number || '').slice(-4), balance: Number(acc.balance) || 0,
              creditLimit: cd.creditLimit ?? null, available: cd.availableCreditLimit ?? null,
              dueDate: cd.balanceDueDate ? String(cd.balanceDueDate).slice(0, 10) : null,
              closeDate: cd.balanceCloseDate ? String(cd.balanceCloseDate).slice(0, 10) : null,
              minimumPayment: cd.minimumPayment ?? null, seenAt: Date.now(),
            });
            work.push({ item, bank, acc });
          }
        } catch (e) {
          if (isConfigError(e)) throw e;
          console.error(bank, e); failed.push(bank);
        }
      }
      c.owners = [...owners]; c.ownerDocs = [...docs]; save(c);
      const ids = familyIds();

      // Fase 2: transações
      const keyDesc = (d) => norm(d || '').replace(/\(\d+\/\d+\)/, '').replace(/[^a-z0-9]/g, '').slice(0, 12);
      for (const { item, bank, acc } of work) {
        if (failed.includes(bank)) continue;
        try {
          const seen = new Set();
          const fetched = await allTransactions(acc.id, from);
          for (const t of fetched) {
            seen.add('of_' + t.id);
            const prev = items['tx_of_' + t.id];
            // pendente que o banco confirmou com o MESMO código: só tira a marca de pendente (mantém suas edições)
            if (prev && !prev.deleted && prev.pending && t.status !== 'PENDING') { put('tx', { ...prev, pending: false }); continue; }
            // já importado, ou excluído por você → não mexe. Se foi escondido pelo app (está nos ignorados), reavalia.
            if (prev && !(prev.deleted && skipMap['of_' + t.id])) continue;
            if (!t.amount) continue;
            const tx = toTx(t, acc, item, bank);
            const pending = t.status === 'PENDING';
            if (pending) tx.pending = true;
            // confirmado com código NOVO: procura o pendente equivalente (mesma conta, valor, data ±3 dias, nome) e troca
            if (!pending) {
              const twin = list('tx').find((x) => x.pending && x.accountId === acc.id && Math.abs(x.amount - tx.amount) < 0.01
                && Math.abs(dayDiff(x.date, tx.date)) <= 3 && keyDesc(x.desc) === keyDesc(tx.desc));
              if (twin) {
                const keep = twin.cat !== tx.cat || twin.forced ? { cat: twin.cat, member: twin.member } : {};
                remove('tx', twin.id);
                put('tx', { ...tx, ...keep, forced: twin.forced });
                delete skipMap[tx.id];
                continue;
              }
            }
            // lado do cartão: entrada no cartão NÃO é renda (pagamento da fatura, ajuste, renegociação, crédito de atraso).
            // Só estorno/reembolso de compra fica, como "Outras receitas".
            if (acc.type === 'CREDIT' && tx.type === 'receita' && c.skipInternal) {
              const reason = cardCreditReason(t.description);
              if (reason) { skipMap[tx.id] = { tx, reason }; skipped++; continue; }
            }
            const forcedIncome = tx.type === 'receita' && incomeMatch(t);   // ex.: tudo que vem do BRB
            const internal = c.skipInternal ? internalReason(t) : null;
            // Pagar fatura é despesa (no saldo), mesmo que o destinatário tenha o nome de vocês
            const billPay = internal === 'pagamento de fatura' && tx.type === 'despesa' && acc.type !== 'CREDIT';
            const why = forcedIncome || billPay ? (billPay ? internal : null)
              : coupleMatch(t, ids) ? 'transferência entre o casal'
              : internal;
            if (billPay && get('cat', 'fatura')) {
              delete skipMap[tx.id];
              put('tx', { ...tx, cat: 'fatura' });
              added++;
              continue;
            }
            if (why) {
              skipMap[tx.id] = { tx, reason: why }; skipped++;
              // pagamento de fatura saindo da conta: não é gasto novo, mas guardamos para o quadro dos cartões
              if (why === 'pagamento de fatura' && tx.type === 'despesa' && acc.type !== 'CREDIT' && !items['billpay_' + tx.id]) {
                put('billpay', { id: tx.id, date: tx.date, amount: tx.amount, bank, member: tx.member, desc: tx.desc });
              }
              continue;
            }
            delete skipMap[tx.id];
            put('tx', tx);
            added++;
          }
          // pendentes desta conta que o banco não devolve mais (cancelados ou já trocados): saem
          for (const x of list('tx')) {
            if (x.pending && x.accountId === acc.id && x.date >= from && !seen.has(x.id)) remove('tx', x.id);
          }
        } catch (e) {
          if (isConfigError(e)) throw e;
          console.error(bank, e); if (!failed.includes(bank)) failed.push(bank);
        }
      }

      // Limpeza: transferências entre o casal importadas antes desta regra (exceto as que você importou à mão)
      cleaned = cleanupCouple(skipMap, ids) + cleanupCardCredits(skipMap);

      // retrato do dia: quanto há nas contas e quanto se deve nos cartões (para ver a tendência)
      const accts = list('acct').filter((a) => Date.now() - (a.seenAt || 0) < 3 * 864e5);
      put('snap', {
        id: todayISO(),
        cash: accts.filter((a) => a.type !== 'CREDIT').reduce((s, a) => s + a.balance, 0),
        card: accts.filter((a) => a.type === 'CREDIT').reduce((s, a) => s + Math.max(0, a.balance), 0),
      });
      // os que já viraram lançamento saem da lista
      for (const id of Object.keys(skipMap)) if (items['tx_' + id] && !items['tx_' + id].deleted) delete skipMap[id];
      saveSkipped(skipMap);
      c.lastAdded = added;
      const extra = cleaned ? ` · ${cleaned} transferência(s) entre vocês retirada(s)` : '';
      if (failed.length) {
        // não avança a data da última sincronização: na próxima, o período destes bancos é buscado de novo
        save(c);
        lastMsg = `Não consegui atualizar: ${failed.join(', ')} (Pluggy instável). Os outros bancos foram atualizados; tente "Sincronizar agora" de novo em alguns minutos.`;
        toast(`🏦 ${added} importado(s)${extra}. Falhou: ${failed.join(', ')}. Tente de novo mais tarde.`);
      } else {
        c.lastSync = Date.now(); save(c);
        lastMsg = '';
        toast((added ? `🏦 ${added} lançamento(s) importado(s) dos bancos` : '🏦 Bancos em dia — nada novo') + extra);
      }
    } catch (e) {
      console.error(e);
      lastMsg = 'Erro: ' + e.message;
      if (!silent) toast(e.message);
    } finally {
      running = false; render();
    }
    return { added, skipped, cleaned };
  }

  // Entradas antigas vindas do cartão de crédito (método "Crédito"), importadas antes desta regra
  function cleanupCardCredits(skipMap) {
    if (!conf().skipInternal) return 0;
    let n = 0;
    for (const t of list('tx')) {
      if (t.source !== 'of' || t.forced || t.type !== 'receita' || t.method !== 'Crédito') continue;
      const reason = cardCreditReason(t.desc);
      if (!reason) continue;
      skipMap[t.id] = { tx: { ...t }, reason }; remove('tx', t.id); n++;
    }
    return n;
  }

  function cleanupCouple(skipMap, ids = familyIds()) {
    if (!ids.patterns.length) return 0;
    const keys = (conf().incomeKeys || '').split(',').map((k) => norm(k).trim()).filter((k) => k && !/^\d+$/.test(k));
    let n = 0;
    for (const t of list('tx')) {
      if (t.source !== 'of' || t.forced || t.cat === 'fatura') continue;
      if (!coupleMatchText(t.desc, ids)) continue;
      if (t.type === 'receita' && keys.some((k) => norm(t.desc).includes(k))) continue;  // ex.: veio do BRB
      if (t.type === 'receita' && t.cat === 'salario' && get('cat', 'salario')) continue; // marcado como salário (BRB)
      skipMap[t.id] = { tx: { ...t }, reason: 'transferência entre o casal' };
      remove('tx', t.id);
      n++;
    }
    return n;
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

  function skippedItems({ ym, member, q } = {}) {
    return Object.values(skippedMap())
      .filter((x) => !get('tx', x.tx.id))
      .filter((x) => !ym || monthOf(x.tx.date) === ym)
      .filter((x) => !member || x.tx.member === member)
      .filter((x) => !q || norm(x.tx.desc + ' ' + x.reason).includes(q))
      .sort((a, b) => b.tx.date.localeCompare(a.tx.date));
  }
  function skippedRows(list) {
    return `<ul class="tx-list wrap">${list.map((x) => `<li class="tx" style="cursor:default">
        <div class="info"><b>${esc(x.tx.desc)}</b><small>${x.tx.date.split('-').reverse().join('/')} · ${esc(memberOf(x.tx.member).name)} · ${esc(x.tx.bank || '')} · <i>${esc(x.reason)}</i></small></div>
        <div class="val ${x.tx.type === 'receita' ? 'in' : 'out'}">${x.tx.type === 'receita' ? '+' : '−'}${money(x.tx.amount)}</div>
        ${x.pending ? '<small class="small">aguarde</small>' : `<button class="ghost" data-of-import="${esc(x.tx.id)}">Importar</button>`}
      </li>`).join('')}</ul>`;
  }
  function skippedHtml() {
    const list = skippedItems();
    if (!list.length) return '';
    return `<details class="skipped"><summary class="small">🔎 Ignorados na importação (${list.length}): toque para conferir</summary>
      <p class="small">Movimentações que o app deixou de fora para não contar em dobro. Se alguma for gasto ou receita de verdade, toque em <b>Importar</b>.</p>
      <ul class="tx-list">${list.map((x) => `<li class="tx" style="cursor:default">
        <div class="info"><b>${esc(x.tx.desc)}</b><small>${x.tx.date.split('-').reverse().join('/')} · ${esc(x.tx.bank || '')} · ${esc(x.reason)}</small></div>
        <div class="val ${x.tx.type === 'receita' ? 'in' : 'out'}">${x.tx.type === 'receita' ? '+' : '−'}${money(x.tx.amount)}</div>
        ${x.pending ? '<small class="small">aguarde</small>' : `<button class="ghost" data-of-import="${esc(x.tx.id)}">Importar</button>`}
      </li>`).join('')}</ul></details>`;
  }

  function settingsHtml() {
    const c = conf();
    const memOpts = (sel) => members().map((m) => `<option value="${m.id}" ${sel === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('');
    return `
  <section class="card stack" id="ofCard">
    <h3>🏦 Open Finance: importar gastos dos bancos</h3>
    <p class="small">Puxa automaticamente as transações das contas e cartões de vocês via <b>Pluggy / MeuPluggy</b> (gratuito para uso pessoal). Passo a passo no README.</p>
    <div class="small" id="ofStatus">${statusLine()}</div>
    ${skippedHtml()}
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
    <label>Entradas que sempre contam como receita (palavras separadas por vírgula)
      <input id="ofIncome" value="${esc(c.incomeKeys || '')}" placeholder="portabilidade, salário, BRB">
    </label>
    <p class="small">Use para dinheiro que vem de uma conta <b>que não está conectada</b>, como o salário por portabilidade. Mesmo sendo do seu CPF, ele entra como receita (Salário).</p>
    <label>Nomes de vocês dois (transferências entre vocês não contam)
      <input id="ofNames" value="${esc(c.familyNames || '')}" placeholder="Ex.: Willian Santiago, Ana Angélica">
    </label>
    <p class="small">Pix/TED entre as contas de vocês não é receita nem despesa: o dinheiro só mudou de bolso. ${(c.owners || []).length ? `Titulares encontrados nos bancos: <b>${(c.owners || []).map(esc).join(', ')}</b>.` : 'Os titulares das contas também são reconhecidos automaticamente na próxima sincronização.'} Exceção: entradas da lista acima (ex.: BRB).</p>
    <div>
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
    $$('[data-of-import]', v).forEach((b) => b.onclick = () => {
      const m = skippedMap(), x = m[b.dataset.ofImport]; if (!x) return;
      put('tx', { ...x.tx, forced: true }); delete m[x.tx.id]; saveSkipped(m);
      toast(`Importado: ${x.tx.desc} (${money(x.tx.amount)})`); render();
    });
    if (!$('#ofCard', v)) return;
    const read = () => {
      const c = conf();
      c.mode = $('#ofMode').value;
      c.proxyUrl = $('#ofProxyUrl').value.trim(); c.proxyToken = $('#ofProxyToken').value.trim();
      c.clientId = $('#ofClientId').value.trim(); c.clientSecret = $('#ofClientSecret').value.trim();
      c.since = $('#ofSince').value; c.skipInternal = $('#ofSkip').checked; c.incomeKeys = $('#ofIncome').value; c.familyNames = $('#ofNames').value;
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
    $('#ofSave').onclick = () => {
      read();
      const m = skippedMap(); const n = cleanupCouple(m); saveSkipped(m);
      toast(n ? `Configuração salva · ${n} transferência(s) entre vocês retirada(s)` : 'Configuração salva.'); render();
    };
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

  const fmtDate = (iso) => iso ? iso.split('-').reverse().slice(0, 2).join('/') : '—';
  function cardsHtml(ym) {
    const accts = list('acct');
    if (!accts.length) return '';
    const cards = accts.filter((a) => a.type === 'CREDIT');
    const banks = accts.filter((a) => a.type !== 'CREDIT');
    const cash = banks.reduce((s, a) => s + a.balance, 0);
    const debt = cards.reduce((s, a) => s + Math.max(0, a.balance), 0);
    const limit = cards.reduce((s, a) => s + (a.creditLimit || 0), 0);
    const avail = cards.reduce((s, a) => s + (a.available ?? 0), 0);
    const usedPct = limit ? Math.min(100, (limit - avail) / limit * 100) : 0;

    // no mês: compras no cartão x pagamentos de fatura
    const buys = list('tx').filter((t) => t.source === 'of' && t.method === 'Crédito' && t.type === 'despesa' && monthOf(t.date) === ym).reduce((s, t) => s + t.amount, 0);
    const paid = list('tx').filter((t) => t.type === 'despesa' && t.cat === 'fatura' && monthOf(t.date) === ym).reduce((s, t) => s + t.amount, 0);

    // tendência: retrato de ~30 dias atrás
    const snaps = list('snap').sort((a, b) => a.id.localeCompare(b.id));
    const ref = [...snaps].reverse().find((s) => s.id <= addDays(todayISO(), -25));
    const trend = ref ? debt - ref.card : null;

    const notes = [];
    if (buys || paid) {
      notes.push(buys > paid
        ? `🔺 Neste mês vocês compraram <b>${money(buys)}</b> no cartão e pagaram <b>${money(paid)}</b> de faturas: a dívida do cartão está <b>crescendo</b> ${money(buys - paid)}.`
        : `✅ Neste mês vocês pagaram <b>${money(paid)}</b> de faturas e compraram <b>${money(buys)}</b> no cartão: a dívida está <b>diminuindo</b>.`);
    }
    if (trend !== null && Math.abs(trend) >= 1) notes.push(`${trend > 0 ? '📈' : '📉'} Desde ${fmtDate(ref.id)}, o saldo devedor nos cartões ${trend > 0 ? 'subiu' : 'caiu'} <b>${money(Math.abs(trend))}</b>.`);
    if (limit && usedPct >= 80) notes.push(`⚠️ Vocês estão usando <b>${usedPct.toFixed(0)}%</b> do limite total dos cartões.`);

    return `<section class="card">
      <h3>Cartões e contas</h3>
      <div class="inline" style="justify-content:space-between;margin-bottom:10px">
        <span>Dinheiro nas contas<br><b class="val in">${money(cash)}</b></span>
        <span style="text-align:right">Devendo nos cartões<br><b class="val out">${money(debt)}</b></span>
      </div>
      ${limit ? `<div class="brow"><div class="top"><span>Limite usado</span><span>${money(limit - avail)} <small>de ${money(limit)}</small></span></div>
        <div class="bar ${usedPct > 80 ? 'over' : usedPct > 60 ? 'warn' : ''}"><div style="width:${usedPct}%"></div></div>
        <small class="small">Disponível: ${money(avail)}</small></div>` : ''}
      ${notes.map((n) => `<div class="insight"><span>${n}</span></div>`).join('')}
      <details class="skipped"><summary class="small">Ver cada cartão e conta</summary>
        <ul class="tx-list">${[...cards, ...banks].map((a) => `<li class="tx" style="cursor:default">
          <div class="info"><b>${esc(a.bank)} · ${esc(a.name)}${a.number ? ' ••' + esc(a.number) : ''}</b>
          <small><span class="dot" style="background:${memberOf(a.member).color}"></span>${esc(memberOf(a.member).name)}${a.type === 'CREDIT'
            ? ` · vence ${fmtDate(a.dueDate)}${a.minimumPayment ? ' · mínimo ' + money(a.minimumPayment) : ''}${a.available != null ? ' · disponível ' + money(a.available) : ''}`
            : ' · conta'}</small></div>
          <div class="val ${a.type === 'CREDIT' ? 'out' : 'in'}">${money(a.type === 'CREDIT' ? Math.max(0, a.balance) : a.balance)}</div>
        </li>`).join('')}</ul>
      </details>
    </section>`;
  }

  return { sync, learn, homeHtml, settingsHtml, bind, auto, ready, cardsHtml, skippedItems, skippedRows, _toTx: toTx, _skipped: skippedMap, _saveSkipped: saveSkipped, _cleanCards: cleanupCardCredits, _conf: conf };
})();

window.OF = OF;
try { const m = OF._skipped(); if (OF._cleanCards(m)) OF._saveSkipped(m); } catch (e) { console.error(e); }
try {
  if (!localStorage.getItem('nossocaixa.of.fix-casal-v2')) {
    const c = OF._conf();
    if (c.lastSync) { delete c.lastSync; localStorage.setItem('nossocaixa.of', JSON.stringify(c)); }
    localStorage.setItem('nossocaixa.of.fix-casal-v2', '1');
  }
} catch (e) { console.error(e); }
render();
setTimeout(OF.auto, 1500);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') OF.auto(); });
