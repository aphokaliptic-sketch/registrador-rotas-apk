/* Nosso Caixa — orçamento da família (PWA, offline-first, sync opcional via Firebase) */
'use strict';

// ---------- utilidades ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const money = (v) => BRL.format(v || 0);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const norm = (s) => (s || '').toString().normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const esc = (s) => (s ?? '').toString().replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const monthOf = (iso) => iso.slice(0, 7);
function addMonths(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const base = new Date(y, m - 1 + n, 1);
  const last = new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate();
  return `${base.getFullYear()}-${pad(base.getMonth() + 1)}-${pad(Math.min(d, last))}`;
}
const shiftMonth = (ym, n) => addMonths(ym + '-01', n).slice(0, 7);
const monthName = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  const n = new Date(y, m - 1, 1).toLocaleDateString('pt-BR', { month: 'long' });
  return `${n.charAt(0).toUpperCase() + n.slice(1)} ${y}`;
};
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
function parseMoney(s) {
  if (typeof s === 'number') return s;
  s = (s || '').toString().replace(/[^\d,.-]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const v = parseFloat(s);
  return isNaN(v) ? 0 : Math.round(v * 100) / 100;
}
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2400);
}

// ---------- dados ----------
// Todas as entidades ficam num mapa único: chave = `${kind}_${id}`.
// Cada item tem updatedAt (para mesclar entre aparelhos) e deleted (exclusão sincronizável).
const STORE_KEY = 'nossocaixa.v1';
const CONF_KEY = 'nossocaixa.sync';

const DEFAULT_MEMBERS = [
  { id: 'eu', name: 'Eu', color: '#111111' },
  { id: 'esposa', name: 'Esposa', color: '#8c8c8c' },
  { id: 'familia', name: 'Família', color: '#c8c8c8' },
];
const DEFAULT_CATS = [
  ['mercado', 'Mercado', '🛒', 'despesa', ['mercado', 'supermercado', 'feira', 'padaria', 'acougue', 'hortifruti', 'atacadao', 'assai']],
  ['moradia', 'Moradia', '🏠', 'despesa', ['aluguel', 'condominio', 'iptu', 'financiamento', 'reforma']],
  ['contas', 'Contas da casa', '💡', 'despesa', ['luz', 'agua', 'internet', 'gas', 'energia', 'telefone', 'celular', 'conta']],
  ['transporte', 'Transporte', '🚗', 'despesa', ['uber', '99', 'gasolina', 'combustivel', 'posto', 'onibus', 'metro', 'estacionamento', 'pedagio', 'ipva', 'oficina']],
  ['fora', 'Comer fora', '🍔', 'despesa', ['restaurante', 'ifood', 'lanche', 'pizza', 'almoco', 'jantar', 'cafe', 'bar', 'sorvete']],
  ['saude', 'Saúde', '💊', 'despesa', ['farmacia', 'remedio', 'medico', 'consulta', 'plano', 'dentista', 'exame', 'academia']],
  ['educacao', 'Educação', '📚', 'despesa', ['escola', 'curso', 'livro', 'faculdade', 'material', 'mensalidade']],
  ['lazer', 'Lazer', '🎉', 'despesa', ['cinema', 'show', 'viagem', 'passeio', 'festa', 'hotel', 'ingresso']],
  ['compras', 'Compras', '🛍️', 'despesa', ['roupa', 'loja', 'shopping', 'amazon', 'shopee', 'presente', 'sapato', 'mercadolivre']],
  ['filhos', 'Filhos', '👶', 'despesa', ['fralda', 'creche', 'brinquedo', 'bebe']],
  ['pets', 'Pets', '🐾', 'despesa', ['racao', 'pet', 'veterinario', 'banho']],
  ['assinaturas', 'Assinaturas', '📺', 'despesa', ['netflix', 'spotify', 'streaming', 'assinatura', 'prime', 'disney', 'globoplay', 'max']],
  ['fatura', 'Fatura do cartão', '💳', 'despesa', ['fatura']],
  ['juros', 'Juros e taxas', '🧾', 'despesa', ['juros', 'taxa', 'tarifa', 'iof', 'encargo', 'encargos', 'multa', 'anuidade']],
  ['outros', 'Outros', '📦', 'despesa', []],
  ['salario', 'Salário', '💰', 'receita', ['salario', 'holerite', 'vencimentos', 'proventos']],
  ['extra', 'Renda extra', '🪙', 'receita', ['extra', 'freela', 'venda', 'bico', 'comissao']],
  ['invest', 'Rendimentos', '📈', 'receita', ['rendimento', 'dividendo', 'juros', 'cdb', 'tesouro']],
  ['emprestimo', 'Empréstimo recebido', '🏦', 'receita', ['emprestimo', 'refinanciamento', 'consignado', 'credito pessoal']],
  ['outras_rec', 'Outras receitas', '➕', 'receita', ['reembolso', 'presente', 'pix recebido']],
].map(([id, name, icon, type, keys]) => ({ id, name, icon, type, keys, budget: 0 }));
// cores antigas (versão colorida) → tons do tema preto e branco
const OLD_COLORS = { '#0f766e': '#111111', '#db2777': '#8c8c8c', '#6366f1': '#c8c8c8', '#fafafa': '#111111', '#9a9a9a': '#8c8c8c', '#555555': '#c8c8c8' };
const mono = (m) => (m && OLD_COLORS[(m.color || '').toLowerCase()] ? { ...m, color: OLD_COLORS[m.color.toLowerCase()] } : m);

let items = {};
try { items = JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); } catch { items = {}; }

function seedDefaults() {
  // updatedAt = 0 → qualquer edição (local ou remota) vence o padrão
  for (const m of DEFAULT_MEMBERS) if (!items['member_' + m.id]) items['member_' + m.id] = { kind: 'member', ...m, updatedAt: 0 };
  for (const c of DEFAULT_CATS) if (!items['cat_' + c.id]) items['cat_' + c.id] = { kind: 'cat', ...c, updatedAt: 0 };
}
seedDefaults();
// "pagamento" não indica salário (ex.: "Pagamento com saldo" do cartão) — remove de instalações antigas
if (items.cat_salario?.keys?.includes('pagamento')) items.cat_salario.keys = items.cat_salario.keys.filter((k) => k !== 'pagamento');

function persist() { try { localStorage.setItem(STORE_KEY, JSON.stringify(items)); } catch (e) { console.warn(e); } }
const list = (kind) => Object.values(items).filter((i) => i.kind === kind && !i.deleted);
const get = (kind, id) => { const i = items[`${kind}_${id}`]; return i && !i.deleted ? i : null; };

function put(kind, obj) {
  const it = { ...obj, kind, updatedAt: Date.now() };
  for (const k of Object.keys(it)) if (it[k] === undefined) delete it[k];
  items[`${kind}_${it.id}`] = it;
  persist(); Sync.push(it);
  return it;
}
function remove(kind, id) {
  const key = `${kind}_${id}`;
  if (!items[key]) return;
  const it = { kind, id, deleted: true, updatedAt: Date.now() };
  items[key] = it; persist(); Sync.push(it);
}
function mergeRemote(it) {
  const key = `${it.kind}_${it.id}`;
  const cur = items[key];
  if (!cur || (it.updatedAt || 0) > (cur.updatedAt || 0)) { items[key] = it; return true; }
  return false;
}

const members = () => list('member').map(mono).sort((a, b) => DEFAULT_MEMBERS.findIndex((m) => m.id === a.id) - DEFAULT_MEMBERS.findIndex((m) => m.id === b.id));
const cats = (type) => list('cat').filter((c) => !type || c.type === type);
const catOf = (id) => get('cat', id) || { name: 'Sem categoria', icon: '❔', type: 'despesa' };
const memberOf = (id) => mono(get('member', id)) || { name: '—', color: '#9b9b9b' };
const txOfMonth = (ym) => list('tx').filter((t) => monthOf(t.date) === ym);
// Cartão de crédito, sem contar duas vezes:
//  • a COMPRA no cartão entra nas categorias, no orçamento e em "quem gastou" (com o que vocês gastam);
//  • o PAGAMENTO DA FATURA (categoria "Fatura do cartão") entra no saldo do mês (o que saiu da conta).
const isCardBuy = (t) => t.type === 'despesa' && t.method === 'Crédito';
const isBill = (t) => t.type === 'despesa' && t.cat === 'fatura';
const spendOf = (txs) => txs.filter((t) => t.type === 'despesa' && !isBill(t));
function totals(txs) {
  let inc = 0, out = 0, card = 0;
  for (const t of txs) {
    if (t.type === 'receita') inc += t.amount;
    else if (isCardBuy(t)) card += t.amount;
    else out += t.amount;
  }
  return { inc, out, card, bal: inc - out };
}

// ---------- lançamentos repetidos ----------
// Mesmo tipo, valor, data, descrição, pessoa e categoria, lançados à mão (não vindos do banco).
function findDupes() {
  const groups = {};
  for (const t of list('tx')) {
    if (t.source === 'of') continue;
    const k = [t.type, t.amount, t.date, norm(t.desc), t.member, t.cat].join('|');
    (groups[k] = groups[k] || []).push(t);
  }
  return Object.values(groups).filter((g) => g.length > 1)
    .map((g) => g.sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0)));
}
function dupesBanner() {
  const g = findDupes();
  if (!g.length) return '';
  const extra = g.reduce((s, x) => s + x.length - 1, 0);
  return `<section class="card alert">
    <b>Encontramos ${extra} lançamento(s) repetido(s)</b>
    <ul class="small">${g.slice(0, 5).map((x) => `<li>${esc(x[0].desc)} · ${money(x[0].amount)} · ${x[0].date.split('-').reverse().join('/')} — <b>${x.length}×</b></li>`).join('')}</ul>
    <button class="primary" id="dedupe">Apagar repetidos e deixar só 1 de cada</button>
  </section>`;
}
function removeDupes() {
  let n = 0;
  for (const g of findDupes()) for (const t of g.slice(1)) { remove('tx', t.id); n++; }
  return n;
}

// ---------- sincronização (Firebase Firestore, opcional) ----------
const Sync = {
  db: null, ref: null, unsub: null, on: false,
  conf() { try { return JSON.parse(localStorage.getItem(CONF_KEY) || 'null'); } catch { return null; } },
  badge(text, on) { const b = $('#syncBadge'); b.textContent = text; b.title = 'Sincronização: ' + text; b.classList.toggle('on', !!on); },
  async loadSdk() {
    const v = '10.12.2';
    for (const m of ['app', 'auth', 'firestore']) {
      if (window.firebase && (m === 'app' || firebase[m])) continue;
      await new Promise((res, rej) => {
        const s = document.createElement('script');
        s.src = `https://www.gstatic.com/firebasejs/${v}/firebase-${m}-compat.js`;
        s.onload = res; s.onerror = () => rej(new Error('Falha ao carregar Firebase'));
        document.head.appendChild(s);
      });
    }
  },
  async start() {
    const c = this.conf();
    if (!c || !c.firebase || !c.family) { this.badge('local'); return; }
    if (!navigator.onLine) { this.badge('offline'); return; }
    try {
      this.badge('conectando…');
      await this.loadSdk();
      const app = firebase.apps.length ? firebase.app() : firebase.initializeApp(c.firebase);
      await firebase.auth(app).signInAnonymously();
      this.db = firebase.firestore(app);
      try { await this.db.enablePersistence({ synchronizeTabs: true }); } catch { /* já habilitado / não suportado */ }
      this.ref = this.db.collection('familias').doc(c.family).collection('itens');
      this.on = true;
      let first = true;
      this.unsub = this.ref.onSnapshot((snap) => {
        let changed = false;
        const remote = {};
        snap.docChanges().forEach((ch) => {
          const d = ch.doc.data(); remote[ch.doc.id] = d.updatedAt || 0;
          if (ch.type !== 'removed' && mergeRemote(d)) changed = true;
        });
        if (first) {
          // na primeira leitura, envia só o que este aparelho tem de mais novo que a nuvem
          first = false;
          for (const [key, it] of Object.entries(items)) if (it.updatedAt > (remote[key] || 0)) this.push(it);
        }
        if (changed) { persist(); render(); }
        this.badge('família', true);
      }, (err) => { console.error(err); this.badge('erro sync'); });
    } catch (e) {
      console.error(e); this.on = false; this.badge('erro sync');
      toast('Não foi possível sincronizar: ' + e.message);
    }
  },
  stop() { if (this.unsub) this.unsub(); this.unsub = null; this.on = false; this.badge('local'); },
  push(it) {
    if (!this.on || !this.ref) return;
    try {
      const clean = JSON.parse(JSON.stringify(it));   // remove campos undefined (o Firestore recusa)
      this.ref.doc(`${it.kind}_${it.id}`).set(clean).catch((e) => console.error(e));
    } catch (e) { console.error('sync push', e); }
  },
};

// ---------- lançamento rápido por texto ----------
// Ex.: "mercado 235,90 crédito esposa", "recebi salário 5000", "uber 23 ontem"
function parseQuick(text) {
  const words = text.trim().split(/\s+/);
  const n = norm(text);
  const out = { type: 'despesa', amount: 0, method: 'Pix', member: 'eu', date: todayISO(), cat: null, installments: 1 };
  const rest = [];
  for (const w of words) {
    const nw = norm(w);
    let m;
    if ((m = nw.match(/^(\d{1,2})x$/))) { out.installments = +m[1]; continue; }
    if (!out.amount && /\d/.test(nw) && /^r?\$?[\d.,]+$/.test(nw)) { out.amount = parseMoney(nw); continue; }
    if (['credito', 'cartao'].includes(nw)) { out.method = 'Crédito'; continue; }
    if (nw === 'debito') { out.method = 'Débito'; continue; }
    if (nw === 'pix') { out.method = 'Pix'; continue; }
    if (nw === 'dinheiro') { out.method = 'Dinheiro'; continue; }
    if (nw === 'boleto') { out.method = 'Boleto'; continue; }
    if (nw === 'ontem') { out.date = addDays(todayISO(), -1); continue; }
    if (nw === 'hoje') continue;
    if (['recebi', 'ganhei', 'entrou'].includes(nw)) { out.type = 'receita'; continue; }
    const mem = members().find((mm) => norm(mm.name) === nw || (mm.id === 'esposa' && ['esposa', 'mulher', 'ela'].includes(nw)) || (mm.id === 'eu' && ['eu', 'meu'].includes(nw)));
    if (mem) { out.member = mem.id; continue; }
    if (['de', 'no', 'na', 'em', 'com', 'pra', 'para', 'reais', 'r$'].includes(nw)) continue;
    rest.push(w);
  }
  // categoria por palavra‑chave ou nome
  const all = cats();
  const found = all.find((c) => c.keys?.some((k) => new RegExp(`\\b${k}\\b`).test(n))) || all.find((c) => n.includes(norm(c.name)));
  if (found) { out.cat = found.id; if (found.type === 'receita') out.type = 'receita'; }
  if (!out.cat) out.cat = out.type === 'receita' ? 'outras_rec' : 'outros';
  const d = rest.join(' ');
  out.desc = d ? d.charAt(0).toUpperCase() + d.slice(1) : catOf(out.cat).name;
  return out;
}
function addDays(iso, n) { const [y, m, d] = iso.split('-').map(Number); const t = new Date(y, m - 1, d + n); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; }

function saveTx(data, editingId) {
  if (editingId) { put('tx', { ...get('tx', editingId), ...data, id: editingId }); return; }
  const n = Math.max(1, Math.min(48, parseInt(data.installments) || 1));
  const group = uid();
  if (data.fixed) {
    for (let i = 0; i < 12; i++) put('tx', { ...data, id: uid(), group, date: addMonths(data.date, i), installments: undefined, fixed: true });
  } else if (n > 1) {
    const cents = Math.round(data.amount * 100);
    const each = Math.floor(cents / n), first = cents - each * (n - 1);
    for (let i = 0; i < n; i++) {
      put('tx', { ...data, id: uid(), group, date: addMonths(data.date, i), amount: (i ? each : first) / 100, desc: `${data.desc} (${i + 1}/${n})`, installments: undefined });
    }
  } else {
    put('tx', { ...data, id: uid(), installments: undefined, fixed: false });
  }
}

// ---------- estado da UI ----------
let tab = 'home';
let month = monthOf(todayISO());
let filter = { q: '', member: '', cat: '', kind: '' };   // kind: '' | in | out | card | skip

// ---------- telas ----------
const VIEWS = { home: () => viewHome(), tx: () => viewTx(), budget: () => viewBudget(), goals: () => viewGoals(), settings: () => viewSettings(), me: () => (window.Game ? Game.viewMe() : ''), ai: () => (window.AI ? AI.view() : '') };
function render() {
  if (!VIEWS[tab]) tab = 'home';
  $('#monthLabel').textContent = monthName(month);
  $$('.tabbar [data-tab], .side-nav [data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab && !b.dataset.anchor));
  const v = $('#view');
  v.innerHTML = VIEWS[tab]();
  bindView(v);
  if (window.Game) {
    const st = Game.state();
    const chip = $('#streakChip');
    chip.innerHTML = `<svg><use href="#i-flame"/></svg>${st.streak}`;
    chip.classList.toggle('cold', st.streak < 2);
    $('#sideLevel').innerHTML = Game.levelPill(st);
    $$('[data-go-tab]', $('#sideLevel')).forEach((b) => b.onclick = () => go('me'));
    Game.celebrate(st);
  }
}
function go(t, anchor) {
  tab = t; closeMenu(); render(); window.scrollTo(0, 0);
  if (anchor) setTimeout(() => $('#' + anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
}
function openMenu() { document.body.classList.add('menu-open'); $('#scrim').hidden = false; }
function closeMenu() { document.body.classList.remove('menu-open'); $('#scrim').hidden = true; }

function txRow(t) {
  const c = catOf(t.cat), m = memberOf(t.member);
  const via = t.source === 'of' ? esc(t.bank || 'Banco') : esc(t.method || '');
  return `<li class="tx" data-edit="${t.id}">
    <div class="ico">${c.icon}</div>
    <div class="info"><b>${esc(t.desc || c.name)}</b>
      <small><span class="dot" style="background:${m.color}"></span>${esc(m.name)} · ${esc(c.name)} · ${via}${isCardBuy(t) ? ' · cartão' : ''}${t.pending ? ' · <i>pendente</i>' : ''}</small></div>
    <div class="val ${t.type === 'receita' ? 'in' : 'out'}">${t.type === 'receita' ? '+' : '−'}${money(t.amount)}</div>
  </li>`;
}

function viewHome() {
  const txs = txOfMonth(month);
  const { inc, out, card, bal } = totals(txs);
  const prev = totals(txOfMonth(shiftMonth(month, -1)));
  const exp = spendOf(txs);
  const spent = exp.reduce((s, t) => s + t.amount, 0);
  const G = window.Game;
  const st = G ? G.state() : null;
  const sc = G ? G.score() : null;
  const ch = G ? G.challenge() : null;

  // por categoria (inclui compras no cartão; sem a fatura)
  const byCat = {};
  for (const t of exp) byCat[t.cat] = (byCat[t.cat] || 0) + t.amount;
  const catRows = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
  const maxCat = catRows[0] ? catRows[0][1] : 0;

  // por pessoa
  const byMem = {};
  for (const t of exp) byMem[t.member] = (byMem[t.member] || 0) + t.amount;
  const ms = members();

  // orçamento
  const budgeted = cats('despesa').filter((c) => c.budget > 0);
  const budTotal = budgeted.reduce((s, c) => s + c.budget, 0);
  const budSpent = budgeted.reduce((s, c) => s + (byCat[c.id] || 0), 0);

  // resumo
  const ins = [];
  const isCur = month === monthOf(todayISO());
  if (isCur && out > 0) {
    const day = new Date().getDate(), days = new Date(+month.slice(0, 4), +month.slice(5), 0).getDate();
    ins.push(['📅', `No ritmo atual, as saídas do mês devem fechar em <b>${money(out / day * days)}</b>.`]);
  }
  if (prev.out > 0 && out > 0) {
    const diff = (out - prev.out) / prev.out * 100;
    ins.push([diff > 0 ? '📈' : '📉', `Saíram <b>${Math.abs(diff).toFixed(0)}% ${diff > 0 ? 'a mais' : 'a menos'}</b> que no mês passado (${money(prev.out)}).`]);
  }
  if (catRows[0]) ins.push(['🏷️', `Maior gasto: <b>${esc(catOf(catRows[0][0]).name)}</b> com ${money(catRows[0][1])} (${(catRows[0][1] / spent * 100).toFixed(0)}%).`]);
  for (const c of budgeted) {
    const v = byCat[c.id] || 0;
    if (v > c.budget) ins.push(['🚨', `<b>${esc(c.name)}</b> estourou o orçamento em ${money(v - c.budget)}.`]);
    else if (v > c.budget * 0.8) ins.push(['⚠️', `<b>${esc(c.name)}</b> já usou ${(v / c.budget * 100).toFixed(0)}% do orçamento.`]);
  }
  if (inc > 0 && bal > 0) ins.push(['🐷', `Sobraram ${money(bal)}, ${(bal / inc * 100).toFixed(0)}% da renda. Que tal mandar uma parte para uma meta?`]);
  if (inc > 0 && bal < 0) ins.push(['❗', `As saídas passaram as entradas em ${money(-bal)} neste mês.`]);

  return `
  ${dupesBanner()}
  ${G ? G.homeTop(st) : ''}
  ${G ? G.storiesHtml(st, ch) : ''}

  <section class="card hero">
    <div class="hero-top">
      <div>
        <h3>Saldo de ${esc(monthName(month))}</h3>
        <div class="big">${money(bal)}</div>
      </div>
      ${sc ? `<button class="ring-score" style="--p:${sc.value}" data-go-tab="me" aria-label="Nota de saúde financeira"><span>${sc.value}<small>${esc(sc.label)}</small></span></button>` : ''}
    </div>
    <div class="flows">
      <div class="flow"><small><svg><use href="#i-up"/></svg>Entradas</small><b>${money(inc)}</b></div>
      <div class="flow"><small><svg><use href="#i-down"/></svg>Saídas</small><b>${money(out)}</b></div>
    </div>
    <p class="hero-note">Saídas = o que saiu das contas (Pix, débito, boletos e faturas pagas).${card ? ` Compras no cartão: <b>${money(card)}</b> (entram nas categorias; no saldo conta a fatura paga).` : ''}</p>
  </section>

  <section>
    <form class="quick" id="quickForm">
      <input id="quickInput" placeholder="mercado 235,90 crédito esposa" autocomplete="off" enterkeyhint="send" aria-label="Lançamento rápido">
      <button aria-label="Lançar"><svg><use href="#i-up"/></svg></button>
    </form>
    <p class="hint">Escreva valor + o que foi. Opcional: forma de pagamento, quem, "ontem", "3x", "recebi".</p>
  </section>

  ${G ? G.challengeHtml(ch) : ''}

  <div id="cardsAnchor"></div>
  ${window.OF ? OF.cardsHtml(month) : ''}

  ${window.OF ? OF.homeHtml() : ''}

  <section class="card">
    <h3>Com o que vocês gastaram${card ? ' · inclui cartão' : ''}<button class="more" data-go-tab="tx">Ver tudo</button></h3>
    ${spent ? pieHtml(catRows, spent) : '<div class="empty">Nenhum gasto neste mês ainda.</div>'}
  </section>

  ${ins.length ? `<section class="card"><h3>Resumo do mês</h3>${ins.map(([i, t]) => `<div class="insight"><span>${i}</span><span>${t}</span></div>`).join('')}</section>` : ''}

  <section class="card">
    <h3>Quem gastou</h3>
    ${spent ? `<div class="split">${ms.map((m) => byMem[m.id] ? `<div style="width:${byMem[m.id] / spent * 100}%;background:${m.color}"></div>` : '').join('')}</div>
      <div class="split-legend">${ms.map((m) => `<span><span class="dot" style="background:${m.color}"></span>${esc(m.name)}: <b>${money(byMem[m.id] || 0)}</b></span>`).join('')}</div>`
      : '<div class="empty">—</div>'}
  </section>

  ${budTotal ? `<section class="card"><h3>Orçamento do mês<button class="more" data-go-tab="budget">Ajustar</button></h3>${budgetBar('Categorias com limite', budSpent, budTotal)}</section>` : ''}

  <section class="card">
    <h3>Últimos lançamentos<button class="more" data-go-tab="tx">Extrato</button></h3>
    ${txs.length ? `<ul class="tx-list">${txs.sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt - a.updatedAt).slice(0, 6).map(txRow).join('')}</ul>` : '<div class="empty">Toque no + para lançar o primeiro gasto.</div>'}
  </section>

  ${G ? G.tipHtml() : ''}`;
}

// ---------- gráfico de pizza (rosca) das categorias ----------
// Paleta sem verde, validada para leitura (inclusive daltonismo) nesta ordem, incluindo o par último↔primeiro.
const PIE_COLORS = ['#257de0', '#f47230', '#6a4ce2', '#ee7fac', '#f2a600', '#ec4647'];
const PIE_OTHER = '#9b9b9b';
function pieHtml(catRows, total) {
  const top = catRows.slice(0, 6);
  const rest = catRows.slice(6);
  const restSum = rest.reduce((s, [, v]) => s + v, 0);
  const slices = top.map(([id, v], i) => ({ id, v, color: PIE_COLORS[i], name: catOf(id).name, icon: catOf(id).icon }));
  if (restSum > 0) slices.push({ id: '__outros', v: restSum, color: PIE_OTHER, name: `Outros (${rest.length})`, icon: '⋯' });
  const R = 80, r = 50, C = 90;          // raio externo, interno e centro
  const pt = (a, rad) => [C + rad * Math.sin(a), C - rad * Math.cos(a)];
  let a0 = 0;
  const paths = slices.map((sl) => {
    const frac = sl.v / total;
    const a1 = a0 + frac * Math.PI * 2;
    let d;
    if (frac >= 0.9999) {               // uma categoria só: anel inteiro
      d = `M ${C} ${C - R} A ${R} ${R} 0 1 1 ${C - 0.01} ${C - R} L ${C - 0.01} ${C - r} A ${r} ${r} 0 1 0 ${C} ${C - r} Z`;
    } else {
      const big = a1 - a0 > Math.PI ? 1 : 0;
      const [x0, y0] = pt(a0, R), [x1, y1] = pt(a1, R), [x2, y2] = pt(a1, r), [x3, y3] = pt(a0, r);
      d = `M ${x0} ${y0} A ${R} ${R} 0 ${big} 1 ${x1} ${y1} L ${x2} ${y2} A ${r} ${r} 0 ${big} 0 ${x3} ${y3} Z`;
    }
    a0 = a1;
    return `<path d="${d}" fill="${sl.color}" data-pie-cat="${sl.id}"><title>${esc(sl.name)}: ${money(sl.v)} (${(frac * 100).toFixed(0)}%)</title></path>`;
  }).join('');
  const pct = (v) => `${(v / total * 100).toFixed(v / total < 0.1 ? 1 : 0).replace('.', ',')}%`;
  const row = (sl, extra = '') => `<button class="pie-row ${extra}" data-pie-cat="${sl.id}">
      <i style="background:${sl.color}"></i><span class="nm">${sl.icon} ${esc(sl.name)}</span><span class="vl">${money(sl.v)}</span><span class="pc">${pct(sl.v)}</span></button>`;
  const short = money(total).replace(/,\d\d$/, '');
  return `<div class="pie">
    <svg class="pie-svg" viewBox="0 0 180 180" role="img" aria-label="Gastos por categoria">${paths}
      <text x="90" y="88" text-anchor="middle" class="pie-total">${esc(short)}</text>
      <text x="90" y="105" text-anchor="middle" class="pie-sub">gastos do mês</text></svg>
    <div class="pie-legend">${slices.map((sl) => row(sl)).join('')}
      ${rest.length ? `<div class="pie-rest" hidden>${rest.map(([id, v]) => row({ id, v, color: PIE_OTHER, name: catOf(id).name, icon: catOf(id).icon }, 'sub')).join('')}</div>` : ''}
    </div>
  </div>
  <p class="small" style="margin:10px 0 0">Toque numa fatia ou categoria para ver os lançamentos e conferir.</p>`;
}

function budgetBar(label, spent, limit, icon = '') {
  const pct = limit ? spent / limit * 100 : 0;
  const cls = pct > 100 ? 'over' : pct > 80 ? 'warn' : '';
  return `<div class="brow"><div class="top"><span>${icon} ${esc(label)}</span><span>${money(spent)} <small>de ${money(limit)}</small></span></div>
    <div class="bar ${cls}"><div style="width:${Math.min(100, pct)}%"></div></div>
    <small class="small">${limit - spent >= 0 ? `Restam ${money(limit - spent)}` : `Passou ${money(spent - limit)}`}</small></div>`;
}

// Busca por texto (descrição, categoria, banco, pessoa) ou por valor ("3500", "3.500,00").
// Com algo digitado, procura em TODOS os meses.
function matchQuery(t, raw) {
  const r = (raw || '').trim();
  if (!r) return true;
  const isNum = /^(r\$)?\s*[\d.,]+$/i.test(r);
  if (isNum) {
    const v = parseMoney(r);
    return v > 0 && (Math.abs(t.amount - v) < 0.01 || (Number.isInteger(v) && Math.floor(t.amount) === v));
  }
  const q = norm(r), q2 = q.replace(/\s+/g, '');
  const hay = norm([t.desc, catOf(t.cat).name, t.bank, memberOf(t.member).name, t.method].filter(Boolean).join(' '));
  return hay.includes(q) || hay.replace(/\s+/g, '').includes(q2);
}
function viewTx() {
  const q = norm(filter.q);
  let txs = q ? list('tx') : txOfMonth(month);
  if (q) txs = txs.filter((t) => matchQuery(t, filter.q));
  if (filter.member) txs = txs.filter((t) => t.member === filter.member);
  if (filter.cat) txs = txs.filter((t) => t.cat === filter.cat);
  const all = totals(txs);
  if (filter.kind === 'in') txs = txs.filter((t) => t.type === 'receita');
  if (filter.kind === 'out') txs = txs.filter((t) => t.type === 'despesa' && !isCardBuy(t));
  if (filter.kind === 'card') txs = txs.filter(isCardBuy);
  txs.sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt - a.updatedAt);
  const { inc, out, card } = all;
  const ignAll = window.OF ? OF.skippedItems({ ym: q ? null : month, member: filter.member }).filter((x) => matchQuery(x.tx, filter.q)) : [];
  const ign = filter.kind === 'skip' ? ignAll : [];
  const kinds = [['', 'Tudo'], ['in', 'Entradas'], ['out', 'Saídas'], ['card', 'Cartão'], ...(window.OF ? [['skip', 'Ignorados']] : [])];
  const sum = (a) => a.reduce((s, x) => s + x.amount, 0);
  const summary = {
    '': `Entradas <b class="val in">${money(inc)}</b> · Saídas <b class="val out">${money(out)}</b>${card ? ` · Compras no cartão <b>${money(card)}</b>` : ''}`,
    in: `Total de entradas no mês: <b class="val in">${money(sum(txs))}</b>`,
    out: `Total que saiu das contas: <b class="val out">${money(sum(txs))}</b> <span class="small">(Pix, débito, boletos e faturas pagas)</span>`,
    card: `Compras no cartão no mês: <b>${money(sum(txs))}</b> <span class="small">(no saldo, conta a fatura paga)</span>`,
    skip: `Fora da conta: entradas <b class="val in">${money(sum(ign.filter((x) => x.tx.type === 'receita').map((x) => x.tx)))}</b> · saídas <b class="val out">${money(sum(ign.filter((x) => x.tx.type !== 'receita').map((x) => x.tx)))}</b>. Se algo aqui deveria contar, toque em <b>Importar</b>.`,
  }[filter.kind];
  let html = '', day = '';
  for (const t of txs) {
    if (t.date !== day) {
      if (day) html += '</ul>';
      day = t.date;
      const [y, m, d] = day.split('-').map(Number);
      html += `<div class="tx-day">${cap(new Date(y, m - 1, d).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'short', ...(q ? { year: 'numeric' } : {}) }))}</div><ul class="tx-list">`;
    }
    html += txRow(t);
  }
  if (day) html += '</ul>';
  if (filter.kind === 'skip') html = ign.length ? OF.skippedRows(ign) : '';
  const catBox = filter.cat ? (() => {
    const all = (q ? list('tx') : txOfMonth(month)).filter((t) => t.cat === filter.cat && (!filter.member || t.member === filter.member));
    const tot = all.reduce((s, t) => s + (t.type === 'receita' ? -t.amount : t.amount), 0);
    return `<section class="card cat-focus"><div class="inline" style="justify-content:space-between">
      <div><small class="small">Conferindo a categoria</small><h2>${catOf(filter.cat).icon} ${esc(catOf(filter.cat).name)}</h2>
      <b>${money(Math.abs(tot))}</b> <span class="small">em ${all.length} lançamento(s) · ${esc(monthName(month))}</span></div>
      <div class="inline"><button class="ghost sm" id="catBack">‹ Gráfico</button><button class="ghost sm" id="catClear">Ver tudo</button></div></div>
      <p class="small" style="margin:8px 0 0">Algo fora do lugar? Toque no lançamento e troque a categoria: o app aprende.</p></section>`;
  })() : '';
  return `
  ${dupesBanner()}
  ${catBox}
  <section class="card stack">
    <div class="seg kinds">${kinds.map(([k, l]) => `<button type="button" data-kind="${k}" class="${filter.kind === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="filters">
      <input id="fQ" placeholder="Buscar nome ou valor (ex.: 3500)" value="${esc(filter.q)}" inputmode="search">
      <select id="fMember"><option value="">Todos</option>${members().map((m) => `<option value="${m.id}" ${filter.member === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select>
      <select id="fCat"><option value="">Todas categorias</option>${cats().map((c) => `<option value="${c.id}" ${filter.cat === c.id ? 'selected' : ''}>${c.icon} ${esc(c.name)}</option>`).join('')}<option value="__new">➕ Nova categoria…</option></select>
    </div>
    <div class="small">${summary} · ${filter.kind === 'skip' ? ign.length : txs.length} item(ns)${q ? ' · <b>buscando em todos os meses</b>' : ''}${q && filter.kind !== 'skip' && ignAll.length ? ` · ${ignAll.length} também nos <b>Ignorados</b>` : ''}</div>
  </section>
  <section class="card">${html || '<div class="empty">Nada encontrado neste mês.</div>'}</section>`;
}

function viewBudget() {
  const exp = spendOf(txOfMonth(month));
  const byCat = {};
  for (const t of exp) byCat[t.cat] = (byCat[t.cat] || 0) + t.amount;
  const cs = cats('despesa');
  const tot = cs.reduce((s, c) => s + (c.budget || 0), 0);
  const spent = cs.filter((c) => c.budget > 0).reduce((s, c) => s + (byCat[c.id] || 0), 0);
  const inc = totals(txOfMonth(month)).inc;
  return `
  <section class="card">
    <h3>Limite mensal por categoria<button class="more" id="budgetNewCat">➕ Nova categoria</button></h3>
    ${tot ? budgetBar('Total das categorias com limite', spent, tot) : '<p class="small">Defina quanto a família pode gastar por mês em cada categoria. O app avisa quando chegar em 80% e quando estourar.</p>'}
    ${inc && tot ? `<p class="small">O orçamento total representa ${(tot / inc * 100).toFixed(0)}% da renda deste mês (${money(inc)}).</p>` : ''}
  </section>
  <section class="card stack">
    ${cs.map((c) => `
      <div>
        <div class="inline" style="justify-content:space-between">
          <span>${c.icon} ${esc(c.name)}</span>
          <input class="budget-input" data-budget="${c.id}" inputmode="decimal" placeholder="Sem limite" value="${c.budget ? c.budget.toFixed(2).replace('.', ',') : ''}">
        </div>
        ${c.budget ? budgetBar('', byCat[c.id] || 0, c.budget) : `<small class="small">Gasto no mês: ${money(byCat[c.id] || 0)}</small>`}
      </div>`).join('')}
  </section>
  <section class="card">
    <h3>Sugestão 50/30/20</h3>
    <p class="small">Uma regra simples para começar: 50% da renda para necessidades (moradia, mercado, contas, saúde, transporte), 30% para desejos (lazer, comer fora, compras) e 20% para guardar ou quitar dívidas.</p>
    ${inc ? `<div class="inline small">Necessidades: <b>${money(inc * .5)}</b> · Desejos: <b>${money(inc * .3)}</b> · Guardar: <b>${money(inc * .2)}</b></div>` : '<p class="small">Lance as receitas do mês para ver os valores.</p>'}
  </section>`;
}

function viewGoals() {
  const gs = list('goal').sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  return `
  <section class="card">
    <h3>Nova meta</h3>
    <form id="goalForm" class="inline">
      <input name="name" class="grow" placeholder="Ex.: Reserva de emergência" required>
      <input name="target" class="budget-input" inputmode="decimal" placeholder="Valor" required>
      <button class="primary">Criar</button>
    </form>
  </section>
  ${gs.length ? gs.map((g) => {
    const pct = g.target ? g.saved / g.target * 100 : 0;
    return `<section class="card">
      <div class="inline" style="justify-content:space-between"><b>🐷 ${esc(g.name)}</b><span class="small">${pct.toFixed(0)}%</span></div>
      <div class="brow" style="margin-top:10px"><div class="top"><span>${money(g.saved)}</span><span><small>de</small> ${money(g.target)}</span></div>
      <div class="bar"><div style="width:${Math.min(100, pct)}%"></div></div></div>
      <div class="inline">
        <button class="ghost" data-goal-add="${g.id}">+ Guardar</button>
        <button class="ghost" data-goal-sub="${g.id}">− Retirar</button>
        <span class="spacer"></span>
        <button class="ghost danger" data-goal-del="${g.id}">Excluir</button>
      </div>
    </section>`;
  }).join('') : '<section class="card"><div class="empty">Crie metas para a família: viagem, reserva de emergência, carro novo…</div></section>'}`;
}

function viewSettings() {
  const c = Sync.conf() || {};
  return `
  ${window.OF ? OF.settingsHtml() : ''}
  <section class="card stack">
    <h3>Pessoas da família</h3>
    ${members().map((m) => `<div class="inline"><input type="color" value="${m.color}" data-mcolor="${m.id}"><input class="grow" value="${esc(m.name)}" data-mname="${m.id}"></div>`).join('')}
    <p class="small">"Família" serve para gastos da casa que não são de uma pessoa só.</p>
  </section>

  <section class="card stack" id="catCard">
    <h3>Categorias</h3>
    <p class="small" style="margin:-6px 0 0">Crie aqui as categorias que faltarem. Também dá para criar direto ao lançar, em “➕ Nova categoria…”.</p>
    <form id="catForm" class="inline">
      <input name="icon" style="width:56px" placeholder="🏷️" maxlength="4">
      <input name="name" class="grow" placeholder="Nova categoria" required>
      <select name="type"><option value="despesa">Despesa</option><option value="receita">Receita</option></select>
      <button class="primary">Adicionar</button>
    </form>
    <div class="stack">${cats().map((ct) => `<div class="inline"><span style="flex:1">${ct.icon} ${esc(ct.name)} <small class="small">(${ct.type})</small></span><button class="ghost danger" data-cat-del="${ct.id}">Remover</button></div>`).join('')}</div>
  </section>

  <section class="card stack">
    <h3>Conta compartilhada (você + esposa)</h3>
    <p class="small">Para os dois verem e lançarem no mesmo orçamento em celulares diferentes, conecte um projeto gratuito do Firebase (passo a passo no README). Os dois aparelhos usam a <b>mesma configuração</b> e o <b>mesmo código da família</b>.</p>
    <label>Código da família (crie um difícil de adivinhar)
      <input id="famCode" value="${esc(c.family || '')}" placeholder="ex.: silva-7f3k9q2x">
    </label>
    <label>Configuração do Firebase (JSON)
      <textarea id="fbConf" placeholder='{"apiKey":"...","authDomain":"...","projectId":"..."}'>${c.firebase ? esc(JSON.stringify(c.firebase, null, 2)) : ''}</textarea>
    </label>
    <div class="inline">
      <button class="primary" id="syncSave">Conectar</button>
      <button class="ghost" id="syncShare">Copiar convite</button>
      <button class="ghost danger" id="syncOff">Desconectar</button>
    </div>
    <label>Colar convite recebido
      <div class="inline"><input class="grow" id="inviteIn" placeholder="Cole aqui o convite"><button class="ghost" id="inviteApply">Usar</button></div>
    </label>
  </section>

  <section class="card stack">
    <h3>Backup</h3>
    <div class="inline">
      <button class="ghost" id="expJson">Exportar backup</button>
      <button class="ghost" id="expCsv">Exportar planilha (CSV)</button>
      <label class="ghost" style="display:inline-block;cursor:pointer;padding:10px 16px;border:1px solid var(--line);border-radius:12px;font-weight:600;color:var(--text)">Importar backup<input type="file" id="impJson" accept="application/json" hidden></label>
    </div>
    <button class="ghost danger" id="wipe">Apagar dados deste aparelho</button>
  </section>
  <p class="small" style="text-align:center">Nosso Caixa · seus dados ficam no seu aparelho${c.family ? ' e no seu Firebase' : ''}.</p>`;
}

// ---------- eventos ----------
function bindView(v) {
  if (window.OF) OF.bind(v);
  if (window.AI) AI.bind(v);
  $$('[data-go-tab]', v).forEach((b) => b.onclick = () => go(b.dataset.goTab));
  $$('[data-pie-cat]', v).forEach((el) => el.onclick = () => {
    const id = el.dataset.pieCat;
    if (id === '__outros') { const r = $('.pie-rest', v); if (r) r.hidden = !r.hidden; return; }
    filter = { q: '', member: '', cat: id, kind: '' };
    go('tx');
  });
  const clr = $('#catClear', v); if (clr) clr.onclick = () => { filter.cat = ''; render(); };
  const bnc = $('#budgetNewCat', v);
  if (bnc) bnc.onclick = () => {
    const c = askNewCategory('despesa');
    if (!c) return;
    render();
    setTimeout(() => { const el = $(`[data-budget="${c.id}"]`); if (el) { el.scrollIntoView({ block: 'center' }); el.focus(); } }, 60);
    toast(`Categoria “${c.name}” criada: defina o limite ✔`);
  };
  const back = $('#catBack', v); if (back) back.onclick = () => { filter.cat = ''; go('home'); };
  $$('[data-story]', v).forEach((b) => b.onclick = () => {
    const k = b.dataset.story;
    if (k === 'challenge') $('#challengeCard')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    else if (k === 'cards') { if (list('acct').length) $('#cardsAnchor')?.scrollIntoView({ behavior: 'smooth' }); else go('settings', 'ofCard'); }
    else if (k === 'tip') $('#tipCard')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    else if (k === 'skip') { filter.kind = 'skip'; go('tx'); }
    else go(k);
  });
  const dd = $('#dedupe', v);
  if (dd) dd.onclick = () => {
    const extra = findDupes().reduce((s, x) => s + x.length - 1, 0);
    if (!confirm(`Apagar ${extra} lançamento(s) repetido(s)? Fica 1 de cada.`)) return;
    toast(`${removeDupes()} repetido(s) apagado(s) ✔`); render();
  };
  $$('[data-edit]', v).forEach((el) => el.onclick = () => openTx(get('tx', el.dataset.edit)));

  const qf = $('#quickForm', v);
  if (qf) qf.onsubmit = (e) => {
    e.preventDefault();
    const text = $('#quickInput').value;
    const p = parseQuick(text);
    if (!p.amount) { toast('Não achei o valor. Ex.: "mercado 120,50"'); return; }
    saveTx(p);
    const parc = p.installments > 1 ? ` (${p.installments}x de ${money(p.amount / p.installments)})` : '';
    toast(`${p.type === 'receita' ? 'Receita' : 'Despesa'} de ${money(p.amount)}${parc} em ${catOf(p.cat).name} ✔`);
    if (monthOf(p.date) !== month) month = monthOf(p.date);
    render();
  };

  const fQ = $('#fQ', v);
  if (fQ) {
    fQ.oninput = () => { filter.q = fQ.value; const pos = fQ.selectionStart; render(); const n = $('#fQ'); n.focus(); n.setSelectionRange(pos, pos); };
    $('#fMember', v).onchange = (e) => { filter.member = e.target.value; render(); };
    $('#fCat', v).onchange = (e) => {
      if (e.target.value === '__new') {
        const c = askNewCategory();
        if (c) { filter.cat = c.id; toast(`Categoria “${c.name}” criada ✔`); }
        render(); return;
      }
      filter.cat = e.target.value; render();
    };
    $$('[data-kind]', v).forEach((b) => b.onclick = () => { filter.kind = b.dataset.kind; render(); });
  }

  $$('[data-budget]', v).forEach((el) => el.onchange = () => {
    const c = get('cat', el.dataset.budget); put('cat', { ...c, budget: parseMoney(el.value) }); render();
  });

  const gf = $('#goalForm', v);
  if (gf) gf.onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(gf);
    put('goal', { id: uid(), name: f.get('name'), target: parseMoney(f.get('target')), saved: 0, createdAt: Date.now() });
    render();
  };
  $$('[data-goal-add],[data-goal-sub]', v).forEach((el) => el.onclick = () => {
    const id = el.dataset.goalAdd || el.dataset.goalSub, g = get('goal', id);
    const val = parseMoney(prompt(el.dataset.goalAdd ? 'Quanto vão guardar?' : 'Quanto vão retirar?') || '');
    if (!val) return;
    put('goal', { ...g, saved: Math.max(0, g.saved + (el.dataset.goalAdd ? val : -val)) });
    if (el.dataset.goalAdd && g.saved + val >= g.target) toast('🎉 Meta alcançada! Parabéns, família!');
    render();
  });
  $$('[data-goal-del]', v).forEach((el) => el.onclick = () => { if (confirm('Excluir esta meta?')) { remove('goal', el.dataset.goalDel); render(); } });

  $$('[data-mname]', v).forEach((el) => el.onchange = () => { put('member', { ...get('member', el.dataset.mname), name: el.value.trim() || 'Sem nome' }); });
  $$('[data-mcolor]', v).forEach((el) => el.onchange = () => { put('member', { ...get('member', el.dataset.mcolor), color: el.value }); });

  const cf = $('#catForm', v);
  if (cf) cf.onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(cf);
    const c = createCategory(f.get('name'), f.get('type'), f.get('icon'));
    if (c) toast(`Categoria “${c.name}” criada ✔`);
    render(); setTimeout(() => $('#catCard')?.scrollIntoView({ block: 'start' }), 30);
  };
  $$('[data-cat-del]', v).forEach((el) => el.onclick = () => {
    const used = list('tx').some((t) => t.cat === el.dataset.catDel);
    if (confirm(used ? 'Há lançamentos nesta categoria. Eles ficarão como "Sem categoria". Remover mesmo assim?' : 'Remover categoria?')) { remove('cat', el.dataset.catDel); render(); }
  });

  if ($('#syncSave', v)) {
    $('#syncSave').onclick = async () => {
      let fb;
      try { fb = JSON.parse(extractJson($('#fbConf').value)); } catch { toast('A configuração do Firebase não é um JSON válido.'); return; }
      const family = $('#famCode').value.trim();
      if (!family || family.length < 8) { toast('Use um código da família com pelo menos 8 caracteres.'); return; }
      localStorage.setItem(CONF_KEY, JSON.stringify({ firebase: fb, family }));
      Sync.stop(); await Sync.start(); render();
    };
    $('#syncOff').onclick = () => { if (confirm('Desconectar a sincronização? Os dados continuam neste aparelho.')) { localStorage.removeItem(CONF_KEY); Sync.stop(); render(); } };
    $('#syncShare').onclick = async () => {
      const c = Sync.conf(); if (!c) { toast('Conecte primeiro.'); return; }
      const code = 'NC1:' + btoa(unescape(encodeURIComponent(JSON.stringify(c))));
      try { await navigator.clipboard.writeText(code); toast('Convite copiado! Envie para sua esposa.'); } catch { prompt('Copie o convite:', code); }
    };
    $('#inviteApply').onclick = async () => {
      try {
        const raw = $('#inviteIn').value.trim().replace(/^NC1:/, '');
        const c = JSON.parse(decodeURIComponent(escape(atob(raw))));
        if (!c.firebase || !c.family) throw 0;
        localStorage.setItem(CONF_KEY, JSON.stringify(c));
        Sync.stop(); await Sync.start(); render(); toast('Conectado à conta da família!');
      } catch { toast('Convite inválido.'); }
    };
    $('#expJson').onclick = () => download(`nosso-caixa-${todayISO()}.json`, JSON.stringify(items), 'application/json');
    $('#expCsv').onclick = () => {
      const rows = [['data', 'tipo', 'descricao', 'categoria', 'quem', 'pagamento', 'valor']];
      for (const t of list('tx').sort((a, b) => a.date.localeCompare(b.date))) rows.push([t.date, t.type, t.desc, catOf(t.cat).name, memberOf(t.member).name, t.method, (t.type === 'receita' ? t.amount : -t.amount).toFixed(2).replace('.', ',')]);
      download(`nosso-caixa-${todayISO()}.csv`, '﻿' + rows.map((r) => r.map((x) => `"${(x ?? '').toString().replace(/"/g, '""')}"`).join(';')).join('\n'), 'text/csv');
    };
    $('#impJson').onchange = async (e) => {
      const file = e.target.files[0]; if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        let n = 0;
        for (const it of Object.values(data)) if (it && it.kind && it.id && mergeRemote(it)) { Sync.push(it); n++; }
        persist(); render(); toast(`${n} item(ns) importado(s).`);
      } catch { toast('Arquivo inválido.'); }
    };
    $('#wipe').onclick = () => {
      if (!confirm('Apagar todos os dados DESTE aparelho? (A nuvem da família não é apagada.)')) return;
      localStorage.removeItem(STORE_KEY); localStorage.removeItem(CONF_KEY); location.reload();
    };
  }
}
function extractJson(s) {
  // aceita: JSON puro, só o objeto, ou o código inteiro copiado do console do Firebase
  // (com "import { initializeApp } …" e comentários)
  s = (s || '').replace(/\/\/[^\n]*/g, '');
  const m = s.match(/firebaseConfig\s*=\s*(\{[^}]*\})/) || s.match(/(\{[^{}]*apiKey[^{}]*\})/);
  if (!m) return s;
  const j = m[1];
  if (/^\s*\{\s*"/.test(j)) return j;
  return j.replace(/([{,]\s*)([A-Za-z_]\w*)\s*:/g, '$1"$2":').replace(/'/g, '"').replace(/,\s*}/g, '}');
}
function download(name, content, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- diálogo de lançamento ----------
const dlg = $('#txDialog'), form = $('#txForm');
let editing = null;
function fillCats(type, sel) {
  form.cat.innerHTML = cats(type).map((c) => `<option value="${c.id}">${c.icon} ${esc(c.name)}</option>`).join('')
    + '<option value="__new">➕ Nova categoria…</option>';
  form.cat.value = sel && get('cat', sel) ? sel : (cats(type)[0] || {}).id;
  form.cat.dataset.prev = form.cat.value;
}
// Ícone sugerido pelo nome (dá para trocar depois em Ajustes → Categorias)
const ICON_HINTS = [[/pet|cachorro|gato|ra[cç][aã]o|veterin/, '🐾'], [/academia|gin[aá]stica|esporte|futebol/, '🏋️'], [/beleza|sal[aã]o|cabelo|barb|unha|est[eé]tica/, '💇'],
  [/presente|anivers/, '🎁'], [/viagem|hotel|passagem/, '✈️'], [/carro|moto|ve[ií]culo|ipva|seguro auto/, '🚗'], [/igreja|d[ií]zimo|oferta|doa[cç]/, '🙏'],
  [/poker|jogo|aposta|loteria/, '🃏'], [/roupa|cal[cç]ado|sapato/, '👕'], [/casa|reforma|m[oó]vel|decora/, '🛋️'], [/celular|internet|telefone/, '📱'],
  [/escola|curso|faculdade|livro/, '📚'], [/m[eé]dico|sa[uú]de|rem[eé]dio|plano/, '💊'], [/empr[eé]stimo|financiamento|parcela/, '🏦'], [/investi|poupan|reserva/, '📈'],
  [/freela|venda|extra|envio/, '🪙'], [/mercado|feira|padaria|a[cç]ougue/, '🛒'], [/lanche|restaurante|delivery|ifood/, '🍔'], [/filho|crian[cç]a|beb[eê]|escola/, '👶']];
const suggestIcon = (name) => (ICON_HINTS.find(([re]) => re.test(norm(name))) || [null, '🏷️'])[1];
// Pergunta nome (e, se não informado, o tipo) e cria a categoria
function askNewCategory(type) {
  const name = prompt('Nome da nova categoria:');
  if (!name || !name.trim()) return null;
  if (!type) type = confirm(`“${name.trim()}” é categoria de SAÍDA (gasto)?\n\nOK = saída · Cancelar = entrada`) ? 'despesa' : 'receita';
  return createCategory(name, type);
}
function createCategory(name, type, icon) {
  name = (name || '').trim().slice(0, 40);
  if (!name) return null;
  const dup = cats(type).find((c) => norm(c.name) === norm(name));
  if (dup) return dup;
  return put('cat', { id: uid(), name, icon: (icon || '').trim() || suggestIcon(name), type, keys: [norm(name)], budget: 0 });
}
function openTx(t) {
  editing = t ? t.id : null;
  $('#txTitle').textContent = t ? 'Editar lançamento' : 'Novo lançamento';
  $('#txDelete').hidden = !t;
  form.reset();
  const type = t?.type || 'despesa';
  form.type.value = type;
  fillCats(type, t?.cat);
  form.member.innerHTML = members().map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join('');
  form.amount.value = t ? t.amount.toFixed(2).replace('.', ',') : '';
  form.desc.value = t?.desc || '';
  form.member.value = t?.member || localStorage.getItem('nossocaixa.lastMember') || 'eu';
  form.date.value = t?.date || (month === monthOf(todayISO()) ? todayISO() : month + '-01');
  form.method.value = t?.method || 'Pix';
  form.installments.disabled = form.fixed.disabled = !!t;
  formError('');
  dlg.showModal();
  if (!t) setTimeout(() => form.amount.focus(), 50);
}
$$('input[name=type]', form).forEach((r) => r.onchange = () => fillCats(form.type.value));
form.cat.onchange = () => {
  if (form.cat.value !== '__new') { form.cat.dataset.prev = form.cat.value; return; }
  const type = form.type.value;
  const name = prompt(`Nome da nova categoria de ${type === 'receita' ? 'entrada' : 'saída'}:`);
  const c = createCategory(name, type);
  if (!c) { form.cat.value = form.cat.dataset.prev || ''; return; }
  fillCats(type, c.id);
  toast(`Categoria “${c.name}” criada ✔`);
};
$('#txCancel').onclick = () => dlg.close();
$('#txDelete').onclick = () => {
  const t = get('tx', editing);
  const siblings = t.group ? list('tx').filter((x) => x.group === t.group) : [t];
  if (siblings.length > 1 && confirm(`Este lançamento faz parte de uma série (${siblings.length}). Excluir TODOS da série? (Cancelar = só este)`)) siblings.forEach((x) => remove('tx', x.id));
  else if (siblings.length > 1 || confirm('Excluir este lançamento?')) remove('tx', editing);
  dlg.close(); render();
};
function formError(msg, field) {
  const p = $('#txError');
  p.textContent = msg || ''; p.hidden = !msg;
  if (field) { field.focus(); field.scrollIntoView({ block: 'center' }); }
}
let saving = false;
form.onsubmit = (e) => {
  e.preventDefault();
  if (saving) return;                      // evita salvar duas vezes com toques repetidos
  formError('');
  const amount = parseMoney(form.amount.value);
  if (!amount || amount <= 0) { formError('Informe o valor (ex.: 2000 ou 1.500,50).', form.amount); return; }
  const date = /^\d{4}-\d{2}-\d{2}$/.test(form.date.value) ? form.date.value : todayISO();
  const inst = Math.max(1, Math.min(48, parseInt(form.installments.value, 10) || 1));
  const data = {
    type: form.type.value, amount, desc: form.desc.value.trim() || catOf(form.cat.value).name,
    cat: form.cat.value, member: form.member.value, date, method: form.method.value,
    installments: inst, fixed: form.fixed.checked,
  };
  saving = true;
  try {
    localStorage.setItem('nossocaixa.lastMember', data.member);
    if (editing && window.OF) OF.learn(get('tx', editing), data.cat);
    saveTx(data, editing);
  } catch (err) {
    console.error(err);
  } finally {
    saving = false;
  }
  dlg.close();
  const moved = !editing && monthOf(data.date) !== month;
  if (moved) month = monthOf(data.date);
  if (navigator.vibrate) navigator.vibrate(15);
  toast(`${data.type === 'receita' ? 'Receita' : 'Despesa'} de ${money(amount)} salva ✔${moved ? ` (em ${monthName(month)})` : ''}`);
  render();
};

// ---------- navegação ----------
$$('.tabbar [data-tab]').forEach((b) => b.onclick = () => go(b.dataset.tab));
$$('.side-nav [data-tab]').forEach((b) => b.onclick = () => go(b.dataset.tab, b.dataset.anchor));
$$('.side-nav [data-new]').forEach((b) => b.onclick = () => { closeMenu(); openTx(null); });
$('#streakChip').onclick = () => go('me');
$('#menuBtn').onclick = openMenu;
$('#sideClose').onclick = closeMenu;
$('#scrim').onclick = closeMenu;
try { if (localStorage.getItem('nossocaixa.sideMini') === '1') document.body.classList.add('side-mini'); } catch { /* */ }
$('#sideCollapse').onclick = () => {
  const mini = document.body.classList.toggle('side-mini');
  try { localStorage.setItem('nossocaixa.sideMini', mini ? '1' : '0'); } catch { /* */ }
};
$('#prevMonth').onclick = () => { month = shiftMonth(month, -1); render(); };
$('#nextMonth').onclick = () => { month = shiftMonth(month, 1); render(); };
$('#fab').onclick = () => openTx(null);
window.addEventListener('online', () => { if (!Sync.on) Sync.start(); });

if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});

if (window.Game) Game.recordVisit();
render();
Sync.start();
