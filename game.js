/* Nosso Caixa — gamificação.
 * Princípio: premiar HÁBITOS SAUDÁVEIS (registrar, revisar, planejar, guardar, gastar menos),
 * nunca o ato de gastar. Tudo é calculado a partir dos próprios dados da família (sincroniza junto).
 * Depende das funções globais de app.js. */
'use strict';

const Game = (() => {
  const SEEN_KEY = 'nossocaixa.game.seen';

  // ---------- datas ----------
  const dayNum = (iso) => Math.round(new Date(iso + 'T12:00:00').getTime() / 864e5);
  function weekStart(iso) {                       // segunda-feira da semana
    const d = new Date(iso + 'T12:00:00');
    const back = (d.getDay() + 6) % 7;
    return addDays(iso, -back);
  }
  const inRange = (iso, a, b) => iso >= a && iso <= b;

  // ---------- visitas e sequência ----------
  function recordVisit() {
    const id = todayISO();
    if (!get('visit', id)) put('visit', { id });
  }
  // Sequência com "dia de folga": pular 1 dia não zera (estudos de hábito recomendam tolerância).
  function streak() {
    const days = [...new Set(list('visit').map((v) => v.id))].sort().reverse();
    if (!days.length) return 0;
    if (dayNum(todayISO()) - dayNum(days[0]) > 2) return 0;
    let n = 1;
    for (let i = 1; i < days.length; i++) {
      if (dayNum(days[i - 1]) - dayNum(days[i]) <= 2) n++; else break;
    }
    return n;
  }

  // ---------- desafio da semana ----------
  const CHALLENGE_CATS = ['fora', 'compras', 'lazer', 'assinaturas', 'transporte', 'mercado'];
  function spendIn(catId, a, b) {
    return spendOf(list('tx')).filter((t) => t.cat === catId && inRange(t.date, a, b)).reduce((s, t) => s + t.amount, 0);
  }
  // Escolhe a categoria "variável" com maior média nas 4 semanas anteriores a `ws` e propõe 15% a menos.
  function challengeFor(ws) {
    let best = null;
    for (const id of CHALLENGE_CATS) {
      if (!get('cat', id)) continue;
      let sum = 0;
      for (let w = 1; w <= 4; w++) { const a = addDays(ws, -7 * w); sum += spendIn(id, a, addDays(a, 6)); }
      const avg = sum / 4;
      if (avg >= 20 && (!best || avg > best.avg)) best = { id, avg };
    }
    if (!best) return null;
    const target = Math.max(10, Math.round(best.avg * 0.85 / 10) * 10);
    return { cat: best.id, target, avg: best.avg };
  }
  function challenge() {
    const ws = weekStart(todayISO()), we = addDays(ws, 6);
    const daysLeft = dayNum(we) - dayNum(todayISO());
    const c = challengeFor(ws);
    if (c) {
      const spent = spendIn(c.cat, ws, todayISO());
      return { kind: 'cat', ...c, spent, daysLeft, ok: spent <= c.target, pct: Math.min(100, spent / c.target * 100) };
    }
    // sem histórico suficiente: desafio de hábito
    const count = list('tx').filter((t) => inRange(t.date, ws, we)).length;
    return { kind: 'log', target: 5, spent: count, daysLeft, ok: count >= 5, pct: Math.min(100, count / 5 * 100) };
  }
  function challengeWins() {                       // semanas encerradas (últimas 8) em que o desafio foi cumprido
    let wins = 0;
    const cur = weekStart(todayISO());
    for (let w = 1; w <= 8; w++) {
      const ws = addDays(cur, -7 * w);
      const c = challengeFor(ws);
      if (c && spendIn(c.cat, ws, addDays(ws, 6)) <= c.target) wins++;
    }
    return wins;
  }

  // ---------- nota de saúde financeira (0–100) ----------
  function score() {
    const ym = monthOf(todayISO());
    const { inc, bal } = totals(txOfMonth(ym));
    let s = 0;
    const parts = [];
    // 1) saldo do mês (até 30)
    let p1 = 0;
    if (inc > 0 && bal >= 0) p1 = 18 + Math.min(12, (bal / inc) * 60);
    else if (inc === 0 && bal === 0) p1 = 12;
    s += p1; parts.push(['Saldo do mês positivo', p1, 30]);
    // 2) uso do limite dos cartões (até 20)
    const cards = list('acct').filter((a) => a.type === 'CREDIT' && a.creditLimit);
    let p2 = 14;
    if (cards.length) {
      const lim = cards.reduce((x, a) => x + a.creditLimit, 0), av = cards.reduce((x, a) => x + (a.available ?? 0), 0);
      const used = lim ? (lim - av) / lim : 0;
      p2 = used < 0.3 ? 20 : used < 0.5 ? 15 : used < 0.8 ? 8 : 2;
    }
    s += p2; parts.push(['Limite do cartão sob controle', p2, 20]);
    // 3) orçamento (até 20)
    const budgeted = cats('despesa').filter((c) => c.budget > 0);
    let p3 = 4;
    if (budgeted.length) {
      const spent = {}; for (const t of spendOf(txOfMonth(ym))) spent[t.cat] = (spent[t.cat] || 0) + t.amount;
      p3 = 20 * budgeted.filter((c) => (spent[c.id] || 0) <= c.budget).length / budgeted.length;
    }
    s += p3; parts.push(['Orçamento respeitado', p3, 20]);
    // 4) reserva / metas (até 15)
    const goals = list('goal');
    const p4 = goals.some((g) => g.saved > 0) ? 15 : goals.length ? 8 : 0;
    s += p4; parts.push(['Dinheiro guardado em metas', p4, 15]);
    // 5) constância (até 15)
    const p5 = Math.min(15, streak() * 2);
    s += p5; parts.push(['Constância (sequência de dias)', p5, 15]);
    const v = Math.round(Math.max(0, Math.min(100, s)));
    const label = v >= 85 ? 'Excelente' : v >= 70 ? 'Saudável' : v >= 45 ? 'No caminho' : 'Atenção';
    return { value: v, label, parts };
  }

  // ---------- conquistas ----------
  const BADGES = [
    ['primeiro', '✍️', 'Primeiro passo', 'Fez o primeiro lançamento', (c) => c.tx >= 1],
    ['banco', '🏦', 'Conectado', 'Ligou um banco pelo Open Finance', (c) => c.accts > 0],
    ['casal', '🤝', 'Time completo', 'Conta compartilhada ligada', (c) => c.shared],
    ['semana', '🔥', 'Semana de foco', '7 dias de sequência', (c) => c.streak >= 7],
    ['habito', '⚡', 'Hábito formado', '30 dias de sequência', (c) => c.streak >= 30],
    ['planejador', '🧭', 'Planejador', 'Limite em 3+ categorias', (c) => c.budgets >= 3],
    ['azul', '🌊', 'Mês no azul', 'Fechou um mês com sobra', (c) => c.blueMonths >= 1],
    ['sonhador', '🎯', 'Sonhador', 'Criou a primeira meta', (c) => c.goals >= 1],
    ['missao', '🏆', 'Missão cumprida', 'Alcançou uma meta', (c) => c.goalsDone >= 1],
    ['olho', '🔍', 'Olho clínico', 'Corrigiu 5 categorias', (c) => c.rules >= 5],
    ['limite', '🛡️', 'Cartão sob controle', 'Usa menos de 50% do limite', (c) => c.cardUse !== null && c.cardUse < 0.5],
    ['desafio', '🥇', 'Desafiante', 'Venceu um desafio semanal', (c) => c.wins >= 1],
  ].map(([id, icon, name, desc, test]) => ({ id, icon, name, desc, test }));

  function context() {
    const txs = list('tx');
    const cardsA = list('acct').filter((a) => a.type === 'CREDIT' && a.creditLimit);
    const lim = cardsA.reduce((x, a) => x + a.creditLimit, 0), av = cardsA.reduce((x, a) => x + (a.available ?? 0), 0);
    const months = [...new Set(txs.map((t) => monthOf(t.date)))].filter((m) => m < monthOf(todayISO()));
    return {
      tx: txs.length,
      manual: txs.filter((t) => t.source !== 'of').length,
      accts: list('acct').length,
      shared: !!(Sync.conf() && Sync.conf().family),
      streak: streak(),
      visits: list('visit').length,
      budgets: cats('despesa').filter((c) => c.budget > 0).length,
      blueMonths: months.filter((m) => { const t = totals(txOfMonth(m)); return t.inc > 0 && t.bal > 0; }).length,
      goals: list('goal').length,
      goalsDone: list('goal').filter((g) => g.target && g.saved >= g.target).length,
      saved: list('goal').reduce((s, g) => s + (g.saved || 0), 0),
      rules: list('rule').length,
      cardUse: lim ? (lim - av) / lim : null,
      wins: challengeWins(),
    };
  }

  // ---------- XP e níveis ----------
  const LEVELS = [0, 100, 250, 500, 850, 1300, 1900, 2700, 3700, 5000];
  const TITLES = ['Iniciante', 'Aprendiz', 'Organizado', 'Focado', 'Estrategista', 'Planejador', 'Investidor', 'Mestre do Caixa', 'Lenda', 'Lenda'];
  const need = (lvl) => lvl <= LEVELS.length ? LEVELS[lvl - 1] : LEVELS[LEVELS.length - 1] + (lvl - LEVELS.length) * 1500;
  function xpBreakdown(c, unlocked) {
    return [
      ['Dias usando o app', c.visits * 10, '10 por dia'],
      ['Lançamentos feitos à mão', Math.min(500, c.manual * 5), '5 cada'],
      ['Categorias corrigidas', c.rules * 10, '10 cada'],
      ['Categorias com limite', c.budgets * 15, '15 cada'],
      ['Metas criadas', c.goals * 30, '30 cada'],
      ['Dinheiro guardado em metas', Math.min(300, Math.floor(c.saved / 20)), '1 a cada R$ 20'],
      ['Meses fechados no azul', c.blueMonths * 100, '100 cada'],
      ['Desafios semanais vencidos', c.wins * 60, '60 cada'],
      ['Conquistas', unlocked * 50, '50 cada'],
    ];
  }
  function state() {
    const c = context();
    const badges = BADGES.map((b) => ({ ...b, on: !!b.test(c) }));
    const unlocked = badges.filter((b) => b.on).length;
    const xpParts = xpBreakdown(c, unlocked);
    const xp = xpParts.reduce((s, p) => s + p[1], 0);
    let level = 1; while (xp >= need(level + 1)) level++;
    const cur = need(level), nxt = need(level + 1);
    return { c, badges, unlocked, xp, xpParts, level, title: TITLES[Math.min(level, TITLES.length) - 1], cur, nxt, pct: Math.min(100, (xp - cur) / (nxt - cur) * 100), streak: c.streak };
  }

  // ---------- dica do dia (microeducação) ----------
  const TIPS = [
    'Pague a fatura inteira. O rotativo do cartão está entre os juros mais altos do país: R$ 1.000 podem virar mais de R$ 4.000 em um ano.',
    'Reserva de emergência: mire em 3 a 6 meses do custo da casa, guardada onde dá para sacar rápido.',
    'Assinaturas esquecidas somam. Revise o filtro "Assinaturas" uma vez por mês e cancele o que ninguém usa.',
    'Defina limite só para as categorias que mais pesam. Três limites bem escolhidos valem mais que vinte.',
    'Compras parceladas comprometem os próximos meses. Antes de parcelar, olhe quanto já está comprometido no cartão.',
    'Combine um valor "livre" para cada um gastar sem dar satisfação. Isso reduz atritos no orçamento do casal.',
    'Guarde no dia em que o salário cai, não no fim do mês. O que sobra no fim costuma ser zero.',
    'Use menos de 30% do limite do cartão. Além de proteger o orçamento, melhora o seu score de crédito.',
    'Mercado: ir com lista e de barriga cheia reduz compras por impulso.',
    'Revise os lançamentos uma vez por semana. Dez minutos evitam surpresas no fim do mês.',
    'Dívida cara primeiro: quite antes a que tem os maiores juros (cartão e cheque especial).',
    'Comemore marcos: cada meta alcançada mostra que o plano funciona.',
  ];
  const tipOfDay = () => TIPS[dayNum(todayISO()) % TIPS.length];

  // ---------- HTML ----------
  const icon = (id) => `<svg><use href="#i-${id}"/></svg>`;
  function levelPill(s = state()) {
    return `<button class="level-pill" data-go-tab="me"><b>Nível ${s.level} · ${esc(s.title)}</b>
      <div class="xpbar"><div style="width:${s.pct}%"></div></div><small>${s.xp} XP · faltam ${s.nxt - s.xp} p/ nível ${s.level + 1}</small></button>`;
  }
  function homeTop(s) {
    const me = members().find((m) => m.id === 'eu');
    const name = me && me.name !== 'Eu' ? me.name.split(' ')[0] : '';
    const h = new Date().getHours();
    const hello = h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
    return `<div class="greet"><div><h1>${hello}${name ? ', ' + esc(name) : ''}</h1>
      <p>${s.streak > 1 ? `${s.streak} dias seguidos cuidando do caixa` : 'Bora organizar o mês?'}</p></div>${levelPill(s)}</div>`;
  }
  function storiesHtml(s, ch) {
    const skipped = window.OF && OF.skippedItems ? OF.skippedItems({ ym: month }).length : 0;
    const stories = [
      ['challenge', 'bolt', 'Desafio', ch && !ch.ok ? 'hot' : 'new'],
      ['cards', 'card', 'Cartões', list('acct').length ? 'new' : ''],
      ['budget', 'pie', 'Orçamento', cats('despesa').some((c) => c.budget > 0) ? '' : 'new'],
      ['goals', 'target', 'Metas', list('goal').length ? '' : 'new'],
      ['me', 'trophy', 'Conquistas', `${s.unlocked ? 'new' : ''}`],
      ['skip', 'eye-off', 'Ignorados', skipped ? 'new' : ''],
      ['tip', 'bulb', 'Dica', 'hot'],
    ];
    return `<div class="stories">${stories.map(([k, ic, l, st]) => `<button class="story ${st}" data-story="${k}"><div class="ring"><div class="disc">${icon(ic)}</div></div><span>${l}</span></button>`).join('')}</div>`;
  }
  function challengeHtml(ch) {
    if (!ch) return '';
    const title = ch.kind === 'cat'
      ? `Gaste até ${money(ch.target)} em ${esc(catOf(ch.cat).name)} nesta semana`
      : 'Registre ou revise 5 lançamentos nesta semana';
    const prog = ch.kind === 'cat' ? `${money(ch.spent)} de ${money(ch.target)}` : `${ch.spent} de 5`;
    const status = ch.kind === 'cat'
      ? (ch.ok ? `Restam ${money(ch.target - ch.spent)}` : `Passou ${money(ch.spent - ch.target)}`)
      : (ch.ok ? 'Concluído!' : `Faltam ${5 - ch.spent}`);
    const cls = ch.kind === 'cat' ? (ch.ok ? 'fire' : 'over') : 'fire';
    return `<section class="card challenge" id="challengeCard">
      <div class="inline" style="justify-content:space-between"><span class="tag">${icon('bolt')} Desafio da semana</span><span class="reward">+60 XP</span></div>
      <h4>${title}</h4>
      <div class="bar ${cls}"><div style="width:${ch.kind === 'cat' ? Math.min(100, ch.pct) : ch.pct}%"></div></div>
      <div class="meta"><span>${prog} · ${status}</span><span>${ch.daysLeft === 0 ? 'último dia' : `${ch.daysLeft} dia(s) restantes`}</span></div>
      ${ch.kind === 'cat' ? `<p class="small" style="margin:10px 0 0">Meta: 15% abaixo da média das últimas 4 semanas (${money(ch.avg)}). Inclui compras no cartão.</p>` : ''}
    </section>`;
  }
  function tipHtml() {
    return `<section class="card" id="tipCard"><h3>Dica do dia</h3><div class="tip">${icon('bulb')}<p>${esc(tipOfDay())}</p></div></section>`;
  }
  function viewMe() {
    const s = state();
    const sc = score();
    const fam = members().filter((m) => m.id !== 'familia').map((m) => m.name).join(' & ');
    const initials = members().filter((m) => m.id !== 'familia').map((m) => (m.name || '?').trim()[0]).join('').toUpperCase().slice(0, 2) || 'NC';
    return `
    <section class="card profile">
      <div class="avatar"><div>${esc(initials)}</div></div>
      <h2>${esc(fam || 'Nossa família')}</h2>
      <p class="title">Nível ${s.level} · ${esc(s.title)}</p>
      <div class="xpbar"><div style="width:${s.pct}%"></div></div>
      <p class="small" style="margin:8px 0 0">${s.xp} XP · faltam ${s.nxt - s.xp} para o nível ${s.level + 1}</p>
      <div class="stats">
        <div><b>${s.streak}</b><span>dias seguidos</span></div>
        <div><b>${s.unlocked}/${s.badges.length}</b><span>conquistas</span></div>
        <div><b>${sc.value}</b><span>nota · ${esc(sc.label)}</span></div>
      </div>
    </section>
    <section class="card">
      <h3>Conquistas</h3>
      <div class="badges">${s.badges.map((b) => `<div class="badge ${b.on ? 'on' : 'off'}"><div class="medal">${b.icon}</div><b>${esc(b.name)}</b><small>${esc(b.desc)}</small></div>`).join('')}</div>
    </section>
    <section class="card">
      <h3>Nota de saúde financeira</h3>
      ${sc.parts.map(([l, v, max]) => `<div class="brow"><div class="top"><span>${esc(l)}</span><span>${Math.round(v)} <small>/ ${max}</small></span></div><div class="bar"><div style="width:${v / max * 100}%"></div></div></div>`).join('')}
    </section>
    <section class="card">
      <h3>De onde vem o seu XP</h3>
      <div class="xp-list">${s.xpParts.map(([l, v, how]) => `<div><span>${esc(l)} <small>(${how})</small></span><b>${v} XP</b></div>`).join('')}</div>
    </section>
    ${tipHtml()}
    <section class="card inline">
      <button class="ghost" data-go-tab="settings">Ajustes</button>
      <button class="ghost" data-go-tab="budget">Orçamento</button>
      <button class="ghost" data-go-tab="goals">Metas</button>
    </section>`;
  }

  // ---------- comemoração de conquistas e níveis ----------
  function celebrate(s = state()) {
    let seen;
    try { seen = JSON.parse(localStorage.getItem(SEEN_KEY) || 'null'); } catch { seen = null; }
    const on = s.badges.filter((b) => b.on).map((b) => b.id);
    if (!seen) { localStorage.setItem(SEEN_KEY, JSON.stringify({ badges: on, level: s.level })); return; } // 1ª vez: sem enxurrada
    const freshAll = s.badges.filter((b) => b.on && !seen.badges.includes(b.id));
    const fresh = freshAll[0];
    const levelUp = s.level > (seen.level || 1);
    if (!fresh && !levelUp) return;
    const el = $('#celebrate');
    const conf = Array.from({ length: 28 }, (_, i) => `<i class="confetti" style="left:${(i * 37) % 100}%;background:${['#ffffff', '#0a0a0a', '#ffa41b', '#ff5a36'][i % 4]};animation-delay:${(i % 7) * 0.08}s"></i>`).join('');
    el.innerHTML = `${conf}<div class="box">
      <div class="medal">${fresh ? fresh.icon : '⭐'}</div>
      <small>${fresh ? 'Conquista desbloqueada' : 'Subiu de nível'}</small>
      <h2>${fresh ? esc(fresh.name) : `Nível ${s.level} · ${esc(s.title)}`}</h2>
      <p>${fresh ? `${esc(fresh.desc)} · +50 XP${freshAll.length > 1 ? `<br>e mais ${freshAll.length - 1} conquista(s): veja no Perfil` : ''}` : 'Continue assim: cada hábito conta.'}</p>
      <button class="primary" id="celebrateOk">Continuar</button></div>`;
    el.hidden = false;
    if (navigator.vibrate) navigator.vibrate([20, 40, 20]);
    seen.badges = [...new Set([...seen.badges, ...freshAll.map((b) => b.id)])];
    if (levelUp) seen.level = s.level;
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
    $('#celebrateOk').onclick = () => { el.hidden = true; el.innerHTML = ''; };
  }

  return { recordVisit, streak, state, score, challenge, homeTop, levelPill, storiesHtml, challengeHtml, tipHtml, viewMe, celebrate };
})();
window.Game = Game;

// registra o dia de uso (sequência) assim que o app abre
Game.recordVisit();
