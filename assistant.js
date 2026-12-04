/* Nosso Caixa — assistente financeiro com IA (Claude Opus 5.5) + medição de custo.
 *
 * - A chamada à IA passa pelo mesmo intermediário (Cloudflare Worker) do Open Finance:
 *   a chave da Anthropic fica no Worker (Secret ANTHROPIC_API_KEY), nunca no celular.
 * - Usa o SDK oficial (@anthropic-ai/sdk) carregado do CDN, apontado para o Worker.
 * - Ferramentas executadas aqui no app: buscar/resumir dados, corrigir, criar e excluir
 *   lançamentos, orçamento e metas. Mudanças grandes pedem confirmação; tudo pode ser desfeito.
 * - Cada mensagem registra tokens e custo (sincroniza entre os celulares da família).
 * Depende das funções globais de app.js e de OF (openfinance.js) para o endereço do Worker. */
'use strict';

const AI = (() => {
  const SDK_URL = window.AI_SDK_URL || 'https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.8.0/+esm';
  const MODEL = 'claude-opus-5-5';
  // US$ por milhão de tokens: entrada, saída, gravação no cache, leitura do cache
  const PRICES = [
    ['claude-opus-5-5', { in: 4, out: 20, cw: 5, cr: 0.2 }],
    ['claude-opus-5', { in: 5, out: 25, cw: 6.25, cr: 0.5 }],
    ['claude-opus-4', { in: 5, out: 25, cw: 6.25, cr: 0.5 }],
    ['claude-sonnet-5', { in: 2, out: 10, cw: 2.5, cr: 0.2 }],
  ];
  const priceOf = (model) => (PRICES.find(([p]) => (model || '').startsWith(p)) || PRICES[0])[1];
  const CONV_KEY = 'nossocaixa.ai.conv';
  const PREF_KEY = 'nossocaixa.ai.prefs';
  const PLAN_RE = /plano|planej|d[ií]vida|quitar|estrat[eé]g|analis|diagn[oó]st|economiz|cortar|reserva|investir|or[cç]amento|meta/i;

  let busy = false, draft = '', listening = false, recog = null;
  const waiting = {};   // confirmações pendentes: id → resolver

  // ---------- preferências ----------
  const prefs = () => { try { return { voice: false, rate: 5.5, ...JSON.parse(localStorage.getItem(PREF_KEY) || '{}') }; } catch { return { voice: false, rate: 5.5 }; } };
  const savePrefs = (p) => { try { localStorage.setItem(PREF_KEY, JSON.stringify(p)); } catch { /* */ } };

  // ---------- conversa (fica neste aparelho; só cresce, nunca é editada) ----------
  function loadConv() { try { return JSON.parse(localStorage.getItem(CONV_KEY) || 'null'); } catch { return null; } }
  function saveConv(c) { try { localStorage.setItem(CONV_KEY, JSON.stringify(c)); } catch (e) { console.warn('conversa grande demais', e); } }
  function newConv() { const c = { id: uid(), startedAt: Date.now(), day: todayISO(), snapshot: snapshot(), messages: [], display: [] }; saveConv(c); return c; }
  function conv() {
    let c = loadConv();
    if (!c || c.day !== todayISO()) c = newConv();           // conversa nova a cada dia (dados frescos e mais barata)
    fixDangling(c);
    return c;
  }
  // Se o app fechou no meio de uma confirmação, responde as ferramentas pendentes para a conversa continuar válida
  function fixDangling(c) {
    const last = c.messages[c.messages.length - 1];
    if (!last || last.role !== 'assistant' || !Array.isArray(last.content)) return;
    const uses = last.content.filter((b) => b.type === 'tool_use');
    if (!uses.length) return;
    c.messages.push({ role: 'user', content: uses.map((u) => ({ type: 'tool_result', tool_use_id: u.id, content: 'Não aplicado: o app foi fechado antes da confirmação.', is_error: true })) });
    for (const d of c.display) if (d.kind === 'change' && d.status === 'pending') d.status = 'expired';
    saveConv(c);
  }

  // ---------- contexto financeiro ----------
  const brl = (v) => money(v).replace(/ /g, ' ');
  const pessoa = (id) => memberOf(id).name;
  function monthBlock(ym) {
    const txs = txOfMonth(ym);
    const t = totals(txs);
    const byCat = {}, byMem = {};
    for (const x of spendOf(txs)) { byCat[x.cat] = (byCat[x.cat] || 0) + x.amount; byMem[x.member] = (byMem[x.member] || 0) + x.amount; }
    const inCat = {};
    for (const x of txs.filter((y) => y.type === 'receita')) inCat[x.cat] = (inCat[x.cat] || 0) + x.amount;
    const fmt = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${catOf(k).name} ${brl(v)}`).join('; ') || '—';
    const bills = txs.filter((x) => x.cat === 'fatura' && x.type === 'despesa').reduce((s, x) => s + x.amount, 0);
    const pend = txs.filter((x) => x.pending).length;
    return `${ym}: entradas ${brl(t.inc)} | saídas das contas ${brl(t.out)} (faturas pagas ${brl(bills)}) | compras no cartão ${brl(t.card)} | saldo ${brl(t.bal)} | ${txs.length} lançamentos${pend ? `, ${pend} pendentes` : ''}
  entradas por categoria: ${fmt(inCat)}
  gastos por categoria (inclui cartão, sem fatura): ${fmt(byCat)}
  gastos por pessoa: ${Object.entries(byMem).map(([k, v]) => `${pessoa(k)} ${brl(v)}`).join('; ') || '—'}`;
  }
  function snapshot() {
    const ym = monthOf(todayISO());
    const ms = members().map((m) => `${m.name} (id ${m.id})`).join(', ');
    const catLine = cats().map((c) => `${c.id}=${c.name}[${c.type === 'receita' ? 'entrada' : 'saída'}${c.budget ? `, limite ${brl(c.budget)}` : ''}]`).join('; ');
    const accts = list('acct');
    const cards = accts.filter((a) => a.type === 'CREDIT').map((a) => `${a.bank} ${a.name} de ${pessoa(a.member)}: devendo ${brl(Math.max(0, a.balance))}${a.creditLimit ? `, limite ${brl(a.creditLimit)}, disponível ${brl(a.available ?? 0)}` : ''}${a.dueDate ? `, vence ${a.dueDate}` : ''}${a.minimumPayment ? `, mínimo ${brl(a.minimumPayment)}` : ''}`).join('\n  ') || 'nenhum conectado';
    const banks = accts.filter((a) => a.type !== 'CREDIT').map((a) => `${a.bank} de ${pessoa(a.member)}: saldo ${brl(a.balance)}`).join('; ') || 'nenhuma conectada';
    const goals = list('goal').map((g) => `${g.name}: ${brl(g.saved)} de ${brl(g.target)}`).join('; ') || 'nenhuma';
    const skipped = window.OF && OF.skippedItems ? OF.skippedItems({ ym }) : [];
    return `DADOS DA FAMÍLIA (retrato de ${todayISO()}, ${new Date().toLocaleDateString('pt-BR', { weekday: 'long' })})
Pessoas: ${ms}
Categorias (id=nome): ${catLine}
Meses (mais recente primeiro):
- ${monthBlock(ym)}
- ${monthBlock(shiftMonth(ym, -1))}
- ${monthBlock(shiftMonth(ym, -2))}
Cartões de crédito:
  ${cards}
Contas: ${banks}
Metas: ${goals}
Ignorados pelo app neste mês (transferências do casal, aplicações, pagamentos no cartão): ${skipped.length} itens`;
  }

  const SYSTEM = `Você é o assistente financeiro do app "Nosso Caixa", usado por um casal para controlar o orçamento da família em uma conta só. Fale em português do Brasil, de forma direta, calorosa e prática.

Como o app conta o dinheiro (siga estas regras ao explicar e ao corrigir):
- Saldo do mês = entradas − saídas das contas. "Saídas" = Pix, débito, boletos e faturas de cartão pagas.
- Compras no cartão de crédito entram nas CATEGORIAS (com o que gastaram) na data da compra, mas NÃO no saldo; no saldo entra o pagamento da fatura (categoria fatura). Assim nada conta duas vezes.
- Transferências entre o casal e entre contas próprias são ignoradas (não são entrada nem saída). Exceção: dinheiro vindo do BRB conta como entrada.
- Créditos dentro do cartão (pagamento da fatura, ajustes, renegociação) não são renda.
- Lançamentos "pendentes" são compras da fatura aberta, ainda não confirmadas pelo banco.

Como trabalhar:
- Nunca invente números. Use os dados abaixo e as ferramentas (buscar_lancamentos, resumo_mes) para conferir antes de afirmar algo específico.
- Respostas curtas por padrão (até ~120 palavras), com os números que importam. Detalhe só quando pedirem um plano ou uma análise.
- Para planos (sair das dívidas, cortar gastos, reserva): passos numerados, valores mensais concretos e prazos. Priorize dívidas com juros mais altos (rotativo do cartão, cheque especial, Pix parcelado no crédito).
- Para corrigir algo no app, use as ferramentas. Ao alterar valor, data, descrição, criar ou excluir, explique o motivo no campo "motivo": o usuário vai confirmar na tela. Trocar categoria, criar categoria, definir limite de orçamento e criar meta são aplicados direto. Se nenhuma categoria existente servir, crie uma com criar_categoria em vez de forçar uma parecida.
- Se faltar informação para corrigir com segurança (qual lançamento, qual valor), pergunte antes.
- Você não é consultor financeiro certificado: em decisões grandes (empréstimos, renegociações, investimentos), recomende confirmar condições com o banco ou um profissional.
- Não use tabelas largas; prefira listas curtas, que cabem na tela do celular.`;

  // ---------- ferramentas ----------
  const TOOLS = [
    { name: 'resumo_mes', description: 'Resumo de um mês: entradas, saídas, compras no cartão, saldo, gastos por categoria e por pessoa.',
      input_schema: { type: 'object', properties: { mes: { type: 'string', description: 'Mês no formato AAAA-MM' } }, required: ['mes'] } },
    { name: 'buscar_lancamentos', description: 'Busca lançamentos (todos os meses ou um mês). Retorna id, data, descrição, valor, categoria, pessoa e origem. Use antes de corrigir qualquer coisa.',
      input_schema: { type: 'object', properties: {
        texto: { type: 'string', description: 'Parte da descrição, categoria, banco ou um valor (ex.: "3500")' },
        mes: { type: 'string', description: 'AAAA-MM (opcional)' },
        categoria: { type: 'string', description: 'id da categoria (opcional)' },
        tipo: { type: 'string', enum: ['entrada', 'saida', 'cartao', 'todos'] },
        limite: { type: 'integer', description: 'Máximo de itens (padrão 30, máximo 60)' },
      } } },
    { name: 'alterar_lancamento', description: 'Altera um lançamento existente. Só a categoria = aplicado na hora; valor, data, descrição ou pessoa = o usuário confirma.',
      input_schema: { type: 'object', properties: {
        id: { type: 'string' }, categoria: { type: 'string', description: 'id da categoria' }, valor: { type: 'number' },
        descricao: { type: 'string' }, data: { type: 'string', description: 'AAAA-MM-DD' }, pessoa: { type: 'string', description: 'id da pessoa' },
        motivo: { type: 'string', description: 'Por que esta mudança (mostrado ao usuário)' },
      }, required: ['id', 'motivo'] } },
    { name: 'criar_lancamento', description: 'Cria um lançamento manual (ex.: taxa, juros, gasto em dinheiro). O usuário confirma.',
      input_schema: { type: 'object', properties: {
        tipo: { type: 'string', enum: ['entrada', 'saida'] }, valor: { type: 'number' }, descricao: { type: 'string' },
        categoria: { type: 'string', description: 'id da categoria' }, data: { type: 'string', description: 'AAAA-MM-DD (padrão: hoje)' },
        pessoa: { type: 'string', description: 'id da pessoa (padrão: eu)' },
        pagamento: { type: 'string', enum: ['Pix', 'Débito', 'Crédito', 'Dinheiro', 'Boleto', 'Transferência'] },
        motivo: { type: 'string' },
      }, required: ['tipo', 'valor', 'descricao', 'categoria', 'motivo'] } },
    { name: 'excluir_lancamento', description: 'Exclui um lançamento (ex.: repetido ou que não é gasto/renda de verdade). O usuário confirma.',
      input_schema: { type: 'object', properties: { id: { type: 'string' }, motivo: { type: 'string' } }, required: ['id', 'motivo'] } },
    { name: 'criar_categoria', description: 'Cria uma categoria nova (quando nenhuma existente serve). Retorna o id para usar em alterar_lancamento/criar_lancamento.',
      input_schema: { type: 'object', properties: { nome: { type: 'string' }, tipo: { type: 'string', enum: ['entrada', 'saida'] }, icone: { type: 'string', description: 'Um emoji (opcional)' } }, required: ['nome', 'tipo'] } },
    { name: 'definir_orcamento', description: 'Define o limite mensal de uma categoria de saída (0 remove o limite).',
      input_schema: { type: 'object', properties: { categoria: { type: 'string' }, limite: { type: 'number' } }, required: ['categoria', 'limite'] } },
    { name: 'criar_meta', description: 'Cria uma meta de economia da família.',
      input_schema: { type: 'object', properties: { nome: { type: 'string' }, valor_alvo: { type: 'number' } }, required: ['nome', 'valor_alvo'] } },
  ];

  const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const isNum = (n) => typeof n === 'number' && isFinite(n);
  const txLine = (t) => `${t.id} | ${t.date} | ${t.desc} | ${t.type === 'receita' ? '+' : '-'}${t.amount.toFixed(2)} | ${t.cat} | ${pessoa(t.member)} | ${t.source === 'of' ? (t.bank || 'banco') : 'manual'}${isCardBuy(t) ? ' | cartão' : ''}${t.pending ? ' | pendente' : ''}`;

  function describeChange(name, inp, t) {
    if (name === 'excluir_lancamento') return `Excluir “${t.desc}” (${brl(t.amount)}, ${t.date})`;
    if (name === 'criar_lancamento') return `Lançar ${inp.tipo === 'entrada' ? 'entrada' : 'saída'} “${inp.descricao}” de ${brl(inp.valor)} em ${catOf(inp.categoria).name}${inp.data ? ` (${inp.data})` : ''}`;
    const parts = [];
    if (inp.categoria && inp.categoria !== t.cat) parts.push(`categoria ${catOf(t.cat).name} → ${catOf(inp.categoria).name}`);
    if (isNum(inp.valor) && inp.valor !== t.amount) parts.push(`valor ${brl(t.amount)} → ${brl(inp.valor)}`);
    if (inp.descricao && inp.descricao !== t.desc) parts.push(`descrição → “${inp.descricao}”`);
    if (inp.data && inp.data !== t.date) parts.push(`data ${t.date} → ${inp.data}`);
    if (inp.pessoa && inp.pessoa !== t.member) parts.push(`pessoa ${pessoa(t.member)} → ${pessoa(inp.pessoa)}`);
    return `Alterar “${t.desc}”: ${parts.join(', ') || 'sem mudanças'}`;
  }

  // Executa uma ferramenta. Pode esperar o usuário confirmar (retorna quando ele decide).
  async function runTool(c, use, stats) {
    const inp = use.input || {};
    const ok = (content) => ({ type: 'tool_result', tool_use_id: use.id, content: String(content) });
    const err = (content) => ({ type: 'tool_result', tool_use_id: use.id, content: String(content), is_error: true });
    try {
      switch (use.name) {
        case 'resumo_mes': {
          if (!/^\d{4}-\d{2}$/.test(inp.mes || '')) return err('mes deve ser AAAA-MM');
          return ok(monthBlock(inp.mes));
        }
        case 'buscar_lancamentos': {
          let txs = list('tx');
          if (inp.mes) txs = txs.filter((t) => monthOf(t.date) === inp.mes);
          if (inp.categoria) txs = txs.filter((t) => t.cat === inp.categoria);
          if (inp.tipo === 'entrada') txs = txs.filter((t) => t.type === 'receita');
          if (inp.tipo === 'saida') txs = txs.filter((t) => t.type === 'despesa' && !isCardBuy(t));
          if (inp.tipo === 'cartao') txs = txs.filter(isCardBuy);
          if (inp.texto) txs = txs.filter((t) => matchQuery(t, inp.texto));
          const lim = Math.max(1, Math.min(60, parseInt(inp.limite, 10) || 30));
          txs.sort((a, b) => b.date.localeCompare(a.date));
          return ok(txs.length ? `${txs.length} encontrado(s)${txs.length > lim ? `, mostrando ${lim}` : ''}\nid | data | descrição | valor | categoria | pessoa | origem\n${txs.slice(0, lim).map(txLine).join('\n')}` : 'Nenhum lançamento encontrado.');
        }
        case 'criar_categoria': {
          if (!inp.nome || !['entrada', 'saida'].includes(inp.tipo)) return err('nome e tipo (entrada/saida) são obrigatórios');
          const type = inp.tipo === 'entrada' ? 'receita' : 'despesa';
          const existed = cats(type).find((x) => norm(x.name) === norm(inp.nome));
          const cat = createCategory(inp.nome, type, inp.icone);
          if (!cat) return err('nome inválido');
          if (!existed) {
            logChange(c, { label: `Categoria criada: ${cat.icon} ${cat.name}`, undo: { kind: 'newcat', id: cat.id }, status: 'applied' });
            stats.changed = true;
          }
          return ok(`${existed ? 'Já existia' : 'Criada'}: id=${cat.id} (${cat.name}).`);
        }
        case 'definir_orcamento': {
          const cat = get('cat', inp.categoria);
          if (!cat || cat.type !== 'despesa') return err('categoria de saída inválida');
          if (!isNum(inp.limite) || inp.limite < 0) return err('limite inválido');
          const before = { ...cat };
          put('cat', { ...cat, budget: Math.round(inp.limite * 100) / 100 });
          logChange(c, { label: `Limite de ${cat.name}: ${inp.limite ? brl(inp.limite) : 'sem limite'}`, undo: { kind: 'cat', before }, status: 'applied' });
          stats.changed = true;
          return ok(`Limite de ${cat.name} definido em ${brl(inp.limite)}.`);
        }
        case 'criar_meta': {
          if (!inp.nome || !isNum(inp.valor_alvo) || inp.valor_alvo <= 0) return err('nome e valor_alvo são obrigatórios');
          const id = uid();
          put('goal', { id, name: String(inp.nome).slice(0, 60), target: inp.valor_alvo, saved: 0, createdAt: Date.now() });
          logChange(c, { label: `Meta criada: ${inp.nome} (${brl(inp.valor_alvo)})`, undo: { kind: 'goal', id }, status: 'applied' });
          stats.changed = true;
          return ok('Meta criada.');
        }
        case 'alterar_lancamento': case 'excluir_lancamento': case 'criar_lancamento': {
          let t = null;
          if (use.name !== 'criar_lancamento') { t = get('tx', inp.id); if (!t) return err('lançamento não encontrado: use buscar_lancamentos para pegar o id'); }
          if (inp.categoria && !get('cat', inp.categoria)) return err('categoria inválida: ' + inp.categoria);
          if (inp.pessoa && !get('member', inp.pessoa)) return err('pessoa inválida: ' + inp.pessoa);
          if (inp.data && !isDate(inp.data)) return err('data deve ser AAAA-MM-DD');
          if (inp.valor !== undefined && (!isNum(inp.valor) || inp.valor <= 0)) return err('valor inválido');
          if (use.name === 'criar_lancamento') {
            if (!['entrada', 'saida'].includes(inp.tipo) || !inp.descricao || !isNum(inp.valor)) return err('tipo, valor e descricao são obrigatórios');
            const cat = get('cat', inp.categoria);
            if (cat.type !== (inp.tipo === 'entrada' ? 'receita' : 'despesa')) return err('categoria não combina com o tipo');
          }
          const onlyCategory = use.name === 'alterar_lancamento' && inp.categoria
            && ['valor', 'descricao', 'data', 'pessoa'].every((k) => inp[k] === undefined || inp[k] === t[{ valor: 'amount', descricao: 'desc', data: 'date', pessoa: 'member' }[k]]);
          const label = describeChange(use.name, inp, t);
          const approved = onlyCategory ? true : await confirm(c, label, inp.motivo);
          if (!approved) return ok('O usuário NÃO aprovou esta mudança. Não tente de novo sem ele pedir.');
          stats.changed = true;
          if (use.name === 'excluir_lancamento') {
            const before = { ...t }; remove('tx', t.id);
            markApplied(c, label, { kind: 'tx', before }, onlyCategory);
            return ok('Excluído.');
          }
          if (use.name === 'criar_lancamento') {
            const id = uid();
            put('tx', { id, type: inp.tipo === 'entrada' ? 'receita' : 'despesa', amount: Math.round(inp.valor * 100) / 100, desc: String(inp.descricao).slice(0, 80),
              cat: inp.categoria, member: inp.pessoa || 'eu', date: inp.data || todayISO(), method: inp.pagamento || 'Pix', ai: true });
            markApplied(c, label, { kind: 'new', id }, false);
            return ok('Criado com id ' + id);
          }
          const before = { ...t };
          const next = { ...t };
          if (inp.categoria) next.cat = inp.categoria;
          if (isNum(inp.valor)) next.amount = Math.round(inp.valor * 100) / 100;
          if (inp.descricao) next.desc = String(inp.descricao).slice(0, 80);
          if (inp.data) next.date = inp.data;
          if (inp.pessoa) next.member = inp.pessoa;
          if (inp.categoria && t.source === 'of' && window.OF) OF.learn(t, inp.categoria);   // o app aprende a categoria
          put('tx', next);
          markApplied(c, label, { kind: 'tx', before }, onlyCategory);
          return ok('Alterado.' + (onlyCategory && t.source === 'of' ? ' O app aprendeu a regra para lançamentos com essa descrição.' : ''));
        }
        default: return err('ferramenta desconhecida');
      }
    } catch (e) {
      console.error(e);
      return err('Falha ao executar: ' + e.message);
    }
  }

  // ---------- confirmações e desfazer ----------
  function logChange(c, item) { c.display.push({ kind: 'change', id: uid(), ...item }); saveConv(c); paint(); }
  function markApplied(c, label, undo, auto) {
    const pending = [...c.display].reverse().find((d) => d.kind === 'change' && d.status === 'approved' && d.label === label);
    if (pending) { pending.status = 'applied'; pending.undo = undo; saveConv(c); paint(); return; }
    logChange(c, { label, undo, status: 'applied', auto });
  }
  function confirm(c, label, motivo) {
    const id = uid();
    c.display.push({ kind: 'change', id, label, motivo: motivo || '', status: 'pending' });
    saveConv(c); paint();
    if (navigator.vibrate) navigator.vibrate(15);
    return new Promise((resolve) => { waiting[id] = (yes) => {
      const d = c.display.find((x) => x.id === id);
      if (d) d.status = yes ? 'approved' : 'declined';
      saveConv(c); delete waiting[id]; paint(); resolve(yes);
    }; });
  }
  function undo(changeId) {
    if (busy) { toast('Espere a IA terminar para desfazer.'); return; }
    const c = loadConv(); const d = c && c.display.find((x) => x.id === changeId);
    if (!d || d.status !== 'applied' || !d.undo) return;
    const u = d.undo;
    if (u.kind === 'tx') put('tx', u.before);
    if (u.kind === 'new') remove('tx', u.id);
    if (u.kind === 'cat') put('cat', u.before);
    if (u.kind === 'goal') remove('goal', u.id);
    if (u.kind === 'newcat') {
      if (list('tx').some((t) => t.cat === u.id)) { toast('Há lançamentos nessa categoria: troque-os antes de desfazer.'); return; }
      remove('cat', u.id);
    }
    d.status = 'undone'; saveConv(c);
    toast('Desfeito ✔'); render();
  }

  // ---------- custo ----------
  function addUsage(stats, resp) {
    const u = resp.usage || {}, p = priceOf(resp.model);
    const inp = u.input_tokens || 0, out = u.output_tokens || 0, cw = u.cache_creation_input_tokens || 0, cr = u.cache_read_input_tokens || 0;
    stats.calls++; stats.input += inp; stats.output += out; stats.cw += cw; stats.cr += cr; stats.model = resp.model || stats.model;
    stats.usd += (inp * p.in + out * p.out + cw * p.cw + cr * p.cr) / 1e6;
    stats.saved += (cr * (p.in - p.cr)) / 1e6;
  }
  function recordUsage(stats, text) {
    if (!stats.calls) return;
    const kind = stats.changed ? 'correcao' : PLAN_RE.test(text) ? 'planejamento' : 'pergunta';
    put('aiuse', { id: uid(), ts: Date.now(), date: todayISO(), who: localStorage.getItem('nossocaixa.lastMember') || 'eu', tipo: kind,
      calls: stats.calls, input: stats.input, output: stats.output, cw: stats.cw, cr: stats.cr,
      usd: Math.round(stats.usd * 1e5) / 1e5, saved: Math.round(stats.saved * 1e5) / 1e5, model: stats.model });
  }
  const KIND_NAME = { pergunta: 'Perguntas', correcao: 'Correções', planejamento: 'Planejamento' };
  function costHtml() {
    const ym = month, rate = prefs().rate || 5.5;
    const rows = list('aiuse').filter((u) => monthOf(u.date) === ym);
    const usd = rows.reduce((s, u) => s + u.usd, 0), saved = rows.reduce((s, u) => s + (u.saved || 0), 0);
    const r = (v) => money(v * rate);
    const isCur = ym === monthOf(todayISO());
    const days = new Date(+ym.slice(0, 4), +ym.slice(5), 0).getDate();
    const proj = isCur && rows.length ? usd / new Date().getDate() * days : usd;
    const byKind = {};
    for (const u of rows) { const k = byKind[u.tipo] = byKind[u.tipo] || { n: 0, usd: 0 }; k.n++; k.usd += u.usd; }
    const byWho = {};
    for (const u of rows) byWho[u.who] = (byWho[u.who] || 0) + u.usd;
    return `<section class="card ai-cost">
      <div class="inline" style="justify-content:space-between;align-items:flex-start">
        <div><h3 style="margin-bottom:4px">Custo da IA · ${esc(monthName(ym))}</h3>
          <div class="cost-big">${r(usd)} <small>US$ ${usd.toFixed(2)}</small></div></div>
        <div style="text-align:right"><small class="small">${rows.length} mensagem(ns)</small><br><small class="small">média ${rows.length ? r(usd / rows.length) : '—'}</small></div>
      </div>
      <details class="skipped"><summary>Detalhes e projeção</summary>
        <div class="xp-list" style="margin-top:8px">
          ${isCur ? `<div><span>Projeção para o mês</span><b>${r(proj)}</b></div>` : ''}
          ${Object.entries(byKind).map(([k, v]) => `<div><span>${KIND_NAME[k] || k} (${v.n})</span><b>${r(v.usd)} · ${r(v.usd / v.n)}/msg</b></div>`).join('')}
          ${Object.entries(byWho).map(([k, v]) => `<div><span>${esc(pessoa(k))}</span><b>${r(v)}</b></div>`).join('')}
          <div><span>Economia do cache</span><b>${r(saved)}</b></div>
          <div><span>Tokens (entrada / saída / cache lido)</span><b>${fmtK(rows.reduce((s, u) => s + u.input + u.cw, 0))} / ${fmtK(rows.reduce((s, u) => s + u.output, 0))} / ${fmtK(rows.reduce((s, u) => s + u.cr, 0))}</b></div>
          <label style="margin-top:6px">Cotação do dólar (R$)<input id="aiRate" inputmode="decimal" value="${String(rate).replace('.', ',')}"></label>
        </div>
        <p class="small">Custo calculado pelos tokens que a Anthropic informa em cada resposta (Opus 5.5: US$ 4 entrada, US$ 20 saída, US$ 5 gravação e US$ 0,20 leitura de cache por milhão). Soma os dois celulares.</p>
      </details>
    </section>`;
  }
  const fmtK = (n) => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n);

  // ---------- envio ----------
  async function client() {
    const c = window.OF && OF._conf ? OF._conf() : {};
    if (!c.proxyUrl || c.mode !== 'proxy') throw new Error('SETUP');
    const mod = await import(SDK_URL);
    const Anthropic = mod.default || mod.Anthropic;
    return { Anthropic, api: new Anthropic({ apiKey: 'via-intermediario', baseURL: c.proxyUrl.replace(/\/+$/, '') + '/ai', dangerouslyAllowBrowser: true,
      defaultHeaders: { 'X-App-Token': c.proxyToken || '' }, maxRetries: 2, timeout: 120000 }) };
  }

  async function send(text) {
    text = (text || '').trim();
    if (!text || busy) return;
    busy = true; draft = '';
    const box = $('#aiInput'); if (box) box.value = '';
    const c = conv();
    c.messages.push({ role: 'user', content: text });
    c.display.push({ kind: 'user', text });
    saveConv(c); paint();
    const stats = { calls: 0, input: 0, output: 0, cw: 0, cr: 0, usd: 0, saved: 0, model: MODEL, changed: false };
    let Anthropic = null;
    try {
      const cl = await client(); Anthropic = cl.Anthropic;
      for (let i = 0; i < 8; i++) {
        const resp = await cl.api.beta.messages.create({
          model: MODEL,
          max_tokens: 16000,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',                         // se o Opus recusar por engano, outro modelo continua
          output_config: { effort: 'medium' },
          cache_control: { type: 'ephemeral' },         // reaproveita a conversa (cache)
          system: [
            { type: 'text', text: SYSTEM },
            { type: 'text', text: c.snapshot, cache_control: { type: 'ephemeral' } },
          ],
          tools: TOOLS,
          messages: c.messages,
        });
        addUsage(stats, resp);
        c.messages.push({ role: 'assistant', content: resp.content });   // conteúdo completo, sem editar
        const said = resp.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
        if (said) c.display.push({ kind: 'ai', text: said });
        saveConv(c); paint();
        if (said && prefs().voice) speak(said);
        if (resp.stop_reason === 'refusal') { c.display.push({ kind: 'note', text: 'A IA não pôde responder a esse pedido. Tente reformular.' }); break; }
        if (resp.stop_reason === 'pause_turn') continue;
        if (resp.stop_reason === 'max_tokens') { c.display.push({ kind: 'note', text: 'A resposta ficou longa demais e foi cortada. Peça um resumo.' }); break; }
        const uses = resp.content.filter((b) => b.type === 'tool_use');
        if (resp.stop_reason !== 'tool_use' || !uses.length) break;
        const results = [];
        for (const u of uses) results.push(await runTool(c, u, stats));
        c.messages.push({ role: 'user', content: results });
        saveConv(c);
      }
    } catch (e) {
      console.error(e);
      c.display.push({ kind: 'note', text: errorText(e, Anthropic) });
      const last = c.messages[c.messages.length - 1];
      if (last && last.role === 'user' && typeof last.content === 'string') c.messages.pop();   // tira a pergunta sem resposta
      saveConv(c);
    } finally {
      recordUsage(stats, text);
      busy = false; saveConv(c);
      if (stats.changed) render(); else paint();
    }
  }
  function errorText(e, Anthropic) {
    if (e && e.message === 'SETUP') return 'O assistente precisa do intermediário (Cloudflare Worker) configurado em Ajustes → Bancos, com a chave da Anthropic. Veja o passo a passo no README.';
    if (Anthropic && e instanceof Anthropic.AuthenticationError) return 'O intermediário recusou o acesso: confira o Token do Worker em Ajustes.';
    if (Anthropic && e instanceof Anthropic.RateLimitError) return 'Muitas mensagens em pouco tempo. Espere um minuto e tente de novo.';
    if (Anthropic && e instanceof Anthropic.APIError) {
      const m = (e.error && e.error.error && e.error.error.message) || e.message || '';
      if (/ANTHROPIC_API_KEY/.test(m)) return 'Falta cadastrar a chave da Anthropic no Worker (Secret ANTHROPIC_API_KEY).';
      if (/credit|billing|balance/i.test(m)) return 'A conta da Anthropic está sem créditos ou atingiu o limite de gasto.';
      if (e.status === 404) return 'O intermediário ainda não tem a função de IA: atualize o código do Worker (README).';
      return `Erro da IA (${e.status || '?'}): ${m.slice(0, 140)}`;
    }
    if (e instanceof TypeError) return 'Sem conexão com o intermediário. Confira a internet e o endereço do Worker.';
    return 'Não foi possível falar com a IA: ' + (e.message || e);
  }

  // ---------- voz ----------
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  function listen() {
    if (!SR) { toast('Este navegador não reconhece voz. Use o Chrome.'); return; }
    if (listening) { recog && recog.stop(); return; }
    recog = new SR(); recog.lang = 'pt-BR'; recog.interimResults = true; recog.continuous = false;
    let finalText = '';
    recog.onresult = (e) => {
      const txt = Array.from(e.results).map((r) => r[0].transcript).join('');
      finalText = txt; const inp = $('#aiInput'); if (inp) inp.value = txt; draft = txt;
    };
    recog.onerror = (e) => { if (e.error === 'not-allowed') toast('Permita o microfone para o app.'); };
    recog.onend = () => { listening = false; paint(); if (finalText.trim()) send(finalText); };
    listening = true; paint();
    try { recog.start(); } catch { listening = false; paint(); }
  }
  const plain = (md) => md.replace(/[*_#`>]/g, '').replace(/\n+/g, '. ');
  function speak(text) {
    if (!('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(plain(text));
    u.lang = 'pt-BR';
    const v = speechSynthesis.getVoices().find((x) => /pt[-_]BR/i.test(x.lang));
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  }

  // ---------- tela ----------
  function md(text) {
    const lines = esc(text).split('\n');
    let html = '', inList = false;
    for (let l of lines) {
      l = l.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/^#{1,4}\s*(.+)$/, '<b>$1</b>');
      const li = l.match(/^\s*(?:[-•*]|\d+[.)])\s+(.*)$/);
      if (li) { if (!inList) { html += '<ul>'; inList = true; } html += `<li>${li[1]}</li>`; continue; }
      if (inList) { html += '</ul>'; inList = false; }
      html += l.trim() ? `<p>${l}</p>` : '';
    }
    return html + (inList ? '</ul>' : '');
  }
  const SUGGEST = ['Como estão nossas finanças este mês?', 'Monta um plano para quitar o cartão', 'Onde podemos economizar?', 'Tem algum lançamento com categoria errada?'];
  function bubbles() {
    const c = loadConv();
    const items = c && c.day === todayISO() ? c.display : [];
    if (!items.length) return `<div class="ai-empty"><div class="ai-orb"><svg><use href="#i-spark"/></svg></div>
      <h2>Seu assistente financeiro</h2><p class="small">Pergunte, peça um plano ou mande corrigir algo. Pode falar pelo microfone.</p>
      <button class="ghost sm" id="aiCheck" style="margin-top:10px">Verificar conexão</button><p class="small" id="aiCheckMsg"></p>
      <div class="chips">${SUGGEST.map((s) => `<button class="chip" data-ai-suggest="${esc(s)}">${esc(s)}</button>`).join('')}</div></div>`;
    return items.map((d) => {
      if (d.kind === 'user') return `<div class="msg me">${esc(d.text)}</div>`;
      if (d.kind === 'ai') return `<div class="msg ai">${md(d.text)}<button class="speak" data-ai-speak="${esc(d.text)}" aria-label="Ouvir">🔊</button></div>`;
      if (d.kind === 'note') return `<div class="msg note">${esc(d.text)}</div>`;
      if (d.kind === 'change') {
        const st = { pending: 'Aguardando você', approved: 'Aplicando…', applied: d.auto ? 'Aplicado' : 'Aplicado', declined: 'Recusado', undone: 'Desfeito', expired: 'Não aplicado' }[d.status] || d.status;
        return `<div class="change ${d.status}"><div><b>${esc(d.label)}</b>${d.motivo ? `<small>${esc(d.motivo)}</small>` : ''}<span class="st">${st}</span></div>
          ${d.status === 'pending' ? `<div class="inline"><button class="ghost" data-ai-no="${d.id}">Recusar</button><button class="primary" data-ai-ok="${d.id}">Aplicar</button></div>` : ''}
          ${d.status === 'applied' && d.undo ? `<button class="ghost" data-ai-undo="${d.id}">Desfazer</button>` : ''}</div>`;
      }
      return '';
    }).join('') + (busy ? '<div class="msg ai typing"><i></i><i></i><i></i></div>' : '');
  }
  function view() {
    const c = loadConv();
    const long = c && c.day === todayISO() && c.messages.length > 40;
    return `${costHtml()}
    <section class="card chat-card">
      <div class="inline" style="justify-content:space-between;margin-bottom:6px">
        <h3 style="margin:0">Assistente <span class="small" style="text-transform:none;letter-spacing:0">· Claude Opus 5.5</span></h3>
        <div class="inline"><button class="ghost sm ${prefs().voice ? 'on' : ''}" id="aiVoice" title="Ler respostas em voz alta">${prefs().voice ? '🔊 voz' : '🔈 voz'}</button>
        <button class="ghost sm" id="aiNew">Nova conversa</button></div>
      </div>
      ${long ? '<p class="small">Conversa longa: cada mensagem fica mais cara. Toque em <b>Nova conversa</b>.</p>' : ''}
      <div class="chat" id="aiChat">${bubbles()}</div>
    </section>
    <form class="chat-input" id="aiForm">
      <button type="button" class="mic ${listening ? 'rec' : ''}" id="aiMic" aria-label="Falar">${listening ? '■' : '🎤'}</button>
      <input id="aiInput" placeholder="${listening ? 'Ouvindo…' : 'Pergunte ou peça uma correção'}" autocomplete="off" value="${esc(draft)}" ${busy ? 'disabled' : ''}>
      <button class="send" aria-label="Enviar" ${busy ? 'disabled' : ''}><svg><use href="#i-up"/></svg></button>
    </form>`;
  }
  // Atualiza só a conversa (sem redesenhar a tela toda e perder o que está sendo digitado)
  function paint() {
    if (tab !== 'ai') return;
    const box = $('#aiChat');
    if (!box) return;
    box.innerHTML = bubbles();
    bindChat(box);
    const mic = $('#aiMic'); if (mic) { mic.classList.toggle('rec', listening); mic.textContent = listening ? '■' : '🎤'; }
    const inp = $('#aiInput'); if (inp) { inp.disabled = busy; inp.placeholder = listening ? 'Ouvindo…' : 'Pergunte ou peça uma correção'; }
    const sendBtn = $('#aiForm .send'); if (sendBtn) sendBtn.disabled = busy;
    setTimeout(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }), 30);
  }
  function bindChat(root) {
    $$('[data-ai-ok]', root).forEach((b) => b.onclick = () => waiting[b.dataset.aiOk] ? waiting[b.dataset.aiOk](true) : toast('Essa confirmação expirou.'));
    $$('[data-ai-no]', root).forEach((b) => b.onclick = () => waiting[b.dataset.aiNo] ? waiting[b.dataset.aiNo](false) : toast('Essa confirmação expirou.'));
    $$('[data-ai-undo]', root).forEach((b) => b.onclick = () => undo(b.dataset.aiUndo));
    $$('[data-ai-speak]', root).forEach((b) => b.onclick = () => speak(b.dataset.aiSpeak));
    $$('[data-ai-suggest]', root).forEach((b) => b.onclick = () => send(b.dataset.aiSuggest));
  }
  function bind(v) {
    if (!$('#aiForm', v)) return;
    bindChat(v);
    $('#aiForm', v).onsubmit = (e) => { e.preventDefault(); send($('#aiInput').value); };
    $('#aiInput', v).oninput = (e) => { draft = e.target.value; };
    $('#aiMic', v).onclick = listen;
    $('#aiNew', v).onclick = () => { if (busy) return; newConv(); render(); };
    const chk = $('#aiCheck', v);
    if (chk) chk.onclick = async () => {
      const out = $('#aiCheckMsg'); out.textContent = 'Verificando…';
      out.textContent = await checkConnection();
    };
    $('#aiVoice', v).onclick = () => { const p = prefs(); p.voice = !p.voice; savePrefs(p); if (!p.voice && 'speechSynthesis' in window) speechSynthesis.cancel(); render(); };
    const rate = $('#aiRate', v);
    if (rate) rate.onchange = () => { const p = prefs(); p.rate = parseMoney(rate.value) || 5.5; savePrefs(p); render(); };
    setTimeout(() => window.scrollTo({ top: document.body.scrollHeight }), 30);
  }

  // Diz em português o que falta para o assistente funcionar
  async function checkConnection() {
    const c = window.OF && OF._conf ? OF._conf() : {};
    if (!c.proxyUrl || c.mode !== 'proxy') return '❌ Falta o intermediário: em Ajustes → Bancos, preencha o endereço do Worker e o token.';
    let r;
    try { r = await fetch(c.proxyUrl.replace(/\/+$/, '') + '/ai/status', { headers: { 'X-App-Token': c.proxyToken || '' } }); }
    catch { return '❌ Não consegui falar com o Worker. Confira a internet e o endereço em Ajustes → Bancos.'; }
    if (r.status === 401) return '❌ O Worker recusou o token: confira o Token do Worker em Ajustes → Bancos.';
    if (r.status === 404) return '❌ O Worker está com o código antigo: cole o código novo no Cloudflare (Edit code → Deploy).';
    let j = {}; try { j = await r.json(); } catch { /* */ }
    if (!j.chaveAnthropic) return '❌ Falta a chave: no Cloudflare, Settings → Variables and Secrets → ANTHROPIC_API_KEY (Secret).';
    try { await import(SDK_URL); } catch { return '❌ Não consegui baixar a biblioteca da IA. Confira a internet e tente de novo.'; }
    return '✅ Tudo pronto! Pode conversar com o assistente.';
  }

  return { view, bind, send, costHtml, checkConnection, _snapshot: snapshot, _priceOf: priceOf };
})();
window.AI = AI;
