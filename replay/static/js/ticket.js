// Order ticket, positions panel, on-chart trade lines (draggable SL / TP / pending price), fill toasts.
import { state, chart, series, hooks, api, toast, panels, showTab, refreshSession } from './main.js';
import { PaintPrimitive } from './primitives.js';
import { sizeLots } from './tools.js';

const $ = (id) => document.getElementById(id);
const wrap = $('chartwrap');
const T = { side: 'buy', type: 'market', price: '', sl: '', tps: [{ price: '', pct: 100 }, { price: '', pct: '' }, { price: '', pct: '' }], risk: null };
let acct = null;
const fmt = (x, d = 2) => (x === null || x === undefined || x === '' || Number.isNaN(+x) ? '—' : (+x).toFixed(d));
const lastBar = () => state.bars[state.bars.length - 1];

// ------------------------------------------------------------------ state sync
function sess() { return state.session || { orders: [], positions: [], trades: [] }; }
function applyReply(r) {
  if (!r) return;
  if (r.state) Object.assign(state.session, r.state);
  if (r.account) { acct = r.account; state.session.balance = r.account.balance; }
  renderHeader(); lines.update(); refreshPanels();
}
function renderHeader() {
  const s = state.session;
  if (!s) return;
  const a = acct || { balance: s.balance, equity: s.balance, open_r: 0 };
  const col = a.equity >= a.balance ? '#2ecc71' : '#e74c3c';
  $('acct').innerHTML = `BAL $${fmt(a.balance)} · EQ <span style="color:${col}">$${fmt(a.equity)}</span>` +
    (s.positions.length ? ` · OPEN ${a.open_r >= 0 ? '+' : ''}${fmt(a.open_r)}R` : '');
}
function eventToast(e) {
  const c = { fill: '#d4a017', partial: '#4aa3ff', close: e.pnl >= 0 ? '#2ecc71' : '#e74c3c', order: '#7d8590', cancel: '#7d8590' }[e.type];
  const txt = {
    fill: `FILLED ${e.side?.toUpperCase() || ''} ${e.lots} @ ${fmt(e.price)}`,
    partial: `PARTIAL ${e.reason?.toUpperCase()} ${e.lots} @ ${fmt(e.price)} ${e.pnl >= 0 ? '+' : ''}$${fmt(e.pnl)}`,
    close: `CLOSED ${e.reason?.toUpperCase()} @ ${fmt(e.price)} · ${e.r >= 0 ? '+' : ''}${fmt(e.r)}R ($${fmt(e.trade_pnl)})`,
    order: `ORDER PLACED ${e.lots} @ ${fmt(e.price)}`, cancel: 'ORDER CANCELLED',
  }[e.type];
  if (txt) toast(txt, c);
}
async function send(method, url, body) {
  try {
    const r = await api(method, url, body);
    (r.events || []).forEach(eventToast);
    applyReply(r);
    document.dispatchEvent(new CustomEvent('replay:events', { detail: r.events || [] }));
    return r;
  } catch (e) { toast(e.message, '#e74c3c'); return null; }
}
const base = () => `/api/sessions/${state.sid}`;

hooks.afterStep.push((r) => {
  (r.events || []).forEach(eventToast);
  if (r.account) acct = r.account;
  if ((r.events || []).length) refreshSession().then(() => { renderHeader(); lines.update(); refreshPanels(); });
  else { renderHeader(); lines.update(); refreshPanels(true); }
});
hooks.afterSession.push(async () => {
  acct = await api('GET', `${base()}/account`).catch(() => null);
  T.risk = state.session.risk_pct;
  renderHeader(); lines.update(); refreshPanels();
});
hooks.afterBars.push(() => { renderHeader(); lines.update(); });

// ------------------------------------------------------------------ ticket tab
function ticketCalc() {
  const bar = lastBar();
  if (!bar) return null;
  const buy = T.side === 'buy';
  const entry = T.type === 'market' ? (buy ? bar.close + bar.spread : bar.close) : +T.price;
  const sl = +T.sl;
  const risk = +(T.risk ?? state.session?.risk_pct ?? 1);
  const lots = entry && sl ? sizeLots(state.session.balance, risk, entry, sl) : 0;
  const riskUsd = lots * Math.abs(entry - sl) * 100;
  const rr = T.tps.map((t) => (t.price && sl ? Math.abs(+t.price - entry) / Math.abs(entry - sl) : null));
  return { entry, lots, riskUsd, rr };
}
function renderTicket(el) {
  const bar = lastBar();
  const c = ticketCalc() || {};
  const inp = (k, v, attrs = '') => `<input data-k="${k}" value="${v ?? ''}" ${attrs} style="width:100%">`;
  el.innerHTML = `
    <div style="display:flex;gap:4px;margin-bottom:6px">
      <button data-side="buy" class="${T.side === 'buy' ? 'on' : ''}" style="flex:1;${T.side === 'buy' ? 'background:#2ecc71;border-color:#2ecc71' : ''}">BUY</button>
      <button data-side="sell" class="${T.side === 'sell' ? 'on' : ''}" style="flex:1;${T.side === 'sell' ? 'background:#e74c3c;border-color:#e74c3c;color:#fff' : ''}">SELL</button></div>
    <div class="lbl">Type</div>
    <select data-k="type" style="width:100%">${['market', 'limit', 'stop'].map((t) => `<option ${T.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
    ${T.type !== 'market' ? `<div class="lbl">Price</div>${inp('price', T.price, 'type="number" step="0.01"')}` : `<div class="lbl t-mkt" style="margin-top:6px">Market ≈ ${fmt(c.entry)} (spread ${fmt(bar?.spread)})</div>`}
    <div class="lbl">Stop loss</div>${inp('sl', T.sl, 'type="number" step="0.01"')}
    <div class="lbl">Take profits (price · % of position)</div>
    ${T.tps.map((t, i) => `<div style="display:flex;gap:4px;margin:2px 0"><input data-tp="${i}" data-f="price" type="number" step="0.01" value="${t.price}" placeholder="TP${i + 1}" style="flex:2">
      <input data-tp="${i}" data-f="pct" type="number" min="0" max="100" value="${t.pct}" placeholder="%" style="flex:1"><span class="lbl t-rr" style="width:52px;text-align:right">${c.rr && c.rr[i] ? `${fmt(c.rr[i])}R` : ''}</span></div>`).join('')}
    <div class="lbl">Risk %</div>${inp('risk', T.risk ?? state.session?.risk_pct ?? 1, 'type="number" step="0.1" min="0.01"')}
    <div class="t-sum" style="margin:8px 0;font:12px var(--mono)">LOTS <b style="color:var(--gold)">${fmt(c.lots)}</b> · RISK $${fmt(c.riskUsd)}</div>
    <div style="display:flex;gap:4px"><button data-act="setsl" title="SL at 0.25% from entry">AUTO SL/TP</button>
      <button data-act="send" class="on" style="flex:1">PLACE ${T.side.toUpperCase()} ${T.type.toUpperCase()}</button></div>`;
  el.oninput = (e) => {
    const t = e.target;
    if (t.dataset.k) T[t.dataset.k] = t.value;
    if (t.dataset.tp !== undefined) T.tps[+t.dataset.tp][t.dataset.f] = t.value;
    if (t.dataset.k === 'type') renderTicket(el);
    else ticketNumbers(el);
  };
  el.onchange = el.oninput;
  el.onclick = async (e) => {
    if (e.target.dataset.side) { T.side = e.target.dataset.side; renderTicket(el); return; }
    const act = e.target.dataset.act;
    if (act === 'setsl') {
      const c3 = ticketCalc();
      const k = c3.entry * 0.0025, s = T.side === 'buy' ? 1 : -1;
      T.sl = (c3.entry - s * k).toFixed(2); T.tps[0] = { price: (c3.entry + s * 2 * k).toFixed(2), pct: 100 };
      renderTicket(el);
    } else if (act === 'send') {
      const tps = T.tps.filter((t) => t.price !== '' && +t.pct > 0).map((t) => ({ price: +t.price, pct: +t.pct }));
      const body = { side: T.side, type: T.type, sl: T.sl === '' ? null : +T.sl, tps, risk_pct: +(T.risk ?? 1) };
      if (T.type !== 'market') body.price = +T.price;
      const r = await send('POST', `${base()}/orders`, body);
      if (r) showTab('positions');
    }
  };
}
panels.ticket = renderTicket;

// Live numbers only (market price, lots, $ risk, R per TP): used while typing and after each step, so focus stays put.
function ticketNumbers(el) {
  const c = ticketCalc() || {}, bar = lastBar();
  const m = el.querySelector('.t-mkt');
  if (m) m.textContent = `Market ≈ ${fmt(c.entry)} (spread ${fmt(bar?.spread)})`;
  const s = el.querySelector('.t-sum');
  if (s) s.innerHTML = `LOTS <b style="color:var(--gold)">${fmt(c.lots)}</b> · RISK $${fmt(c.riskUsd)}`;
  el.querySelectorAll('.t-rr').forEach((x, i) => { x.textContent = c.rr && c.rr[i] ? `${fmt(c.rr[i])}R` : ''; });
}

window.replayPlaceOrder = async (payload) => {
  const r = await send('POST', `${base()}/orders`, payload);
  if (r) showTab('positions');
};

// ------------------------------------------------------------------ positions tab
function openPnl(p) {
  const b = lastBar(); if (!b) return { pnl: 0, r: 0 };
  const px = p.side === 'buy' ? b.close : b.close + b.spread;
  const pnl = (px - p.entry) * p.lots_open * 100 * (p.side === 'buy' ? 1 : -1) + p.partials.reduce((s, x) => s + x.pnl, 0);
  return { pnl, r: p.risk_usd ? pnl / p.risk_usd : 0 };
}
function renderPositions(el) {
  const s = sess();
  if (!s.positions.length && !s.orders.length) { el.innerHTML = '<span class="lbl">No open positions or orders</span>'; return; }
  el.innerHTML = s.positions.map((p) => {
    const o = openPnl(p), col = o.pnl >= 0 ? '#2ecc71' : '#e74c3c';
    return `<div style="border:1px solid var(--line);padding:6px;margin-bottom:6px" data-pid="${p.id}">
      <div style="display:flex;justify-content:space-between"><span class="pill" style="color:${p.side === 'buy' ? '#2ecc71' : '#e74c3c'}">${p.side} ${fmt(p.lots_open)}/${fmt(p.lots)}</span>
      <b style="color:${col};font:12px var(--mono)">${o.r >= 0 ? '+' : ''}${fmt(o.r)}R $${fmt(o.pnl)}</b></div>
      <div class="lbl">ENTRY ${fmt(p.entry)} · SL ${fmt(p.sl)} · TP ${p.tps.slice(p.tp_next).map((t) => `${fmt(t.price)}(${t.pct}%)`).join(' ') || '—'}</div>
      <div style="display:flex;gap:3px;margin-top:4px">${[25, 50, 75].map((x) => `<button data-close="${x}">${x}%</button>`).join('')}
        <button data-close="100">CLOSE</button><button data-be="1">BE</button></div></div>`;
  }).join('') + s.orders.map((o) => `<div style="border:1px dashed var(--line);padding:6px;margin-bottom:6px" data-oid="${o.id}">
      <span class="pill" style="color:#7d8590">${o.side} ${o.type} ${fmt(o.lots)} @ ${fmt(o.price)}</span>
      <div class="lbl">SL ${fmt(o.sl)} · TP ${o.tps.map((t) => fmt(t.price)).join(' ') || '—'}</div>
      <button data-cancel="1">CANCEL</button></div>`).join('');
  el.onclick = (e) => {
    const t = e.target, pid = t.closest('[data-pid]')?.dataset.pid, oid = t.closest('[data-oid]')?.dataset.oid;
    if (t.dataset.close && pid) send('POST', `${base()}/positions/${pid}/close`, { pct: +t.dataset.close });
    else if (t.dataset.be && pid) send('POST', `${base()}/positions/${pid}/be`, { offset: 0 });
    else if (t.dataset.cancel && oid) send('DELETE', `${base()}/orders/${oid}`);
  };
}
panels.positions = renderPositions;

function refreshPanels(light) {
  const tab = document.querySelector('#tabs button.on')?.dataset.tab;
  if (tab === 'positions') renderPositions($('panel'));
  else if (tab === 'ticket') { if (light) ticketNumbers($('panel')); else renderTicket($('panel')); }
  else if (tab === 'history' && !light && panels.history) panels.history($('panel'));
}

// ------------------------------------------------------------------ chart lines
const lineList = () => {
  const s = sess(), out = [];
  for (const p of s.positions) {
    out.push({ kind: 'entry', id: p.id, price: p.entry, color: '#d7dbe0', text: `${p.side.toUpperCase()} ${fmt(p.lots_open)}` });
    out.push({ kind: 'sl', id: p.id, price: p.sl, color: '#e74c3c', text: 'SL', drag: true, pos: true });
    p.tps.forEach((t, i) => { if (i >= p.tp_next) out.push({ kind: 'tp', idx: i, id: p.id, price: t.price, color: '#2ecc71', text: `TP${i + 1} ${t.pct}%`, drag: true, pos: true }); });
  }
  for (const o of s.orders) {
    out.push({ kind: 'price', id: o.id, price: o.price, color: '#d4a017', text: `${o.side.toUpperCase()} ${o.type.toUpperCase()}`, drag: true, dashed: true });
    out.push({ kind: 'sl', id: o.id, price: o.sl, color: '#e74c3c', text: 'SL', drag: true, dashed: true });
    o.tps.forEach((t, i) => out.push({ kind: 'tp', idx: i, id: o.id, price: t.price, color: '#2ecc71', text: `TP${i + 1}`, drag: true, dashed: true }));
  }
  return out;
};
let dragging = null;
const lines = new PaintPrimitive((ctx, size) => {
  for (const l of lineList()) {
    const price = dragging && dragging.l.id === l.id && dragging.l.kind === l.kind && dragging.l.idx === l.idx ? dragging.price : l.price;
    const y = series.priceToCoordinate(price);
    if (y === null) continue;
    ctx.strokeStyle = l.color; ctx.lineWidth = 1; ctx.setLineDash(l.dashed ? [5, 4] : []);
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(size.w, y); ctx.stroke();
    ctx.setLineDash([]); ctx.font = '11px Consolas, monospace';
    const txt = `${l.text} ${price.toFixed(2)}`, w = ctx.measureText(txt).width + 8;
    ctx.fillStyle = l.color; ctx.fillRect(size.w - w - 70, y - 8, w, 16);
    ctx.fillStyle = '#050608'; ctx.fillText(txt, size.w - w - 66, y + 4);
  }
});
series.attachPrimitive(lines);

let capturing = false;
wrap.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || e.defaultPrevented) return;
  const r = wrap.getBoundingClientRect(), y = e.clientY - r.top;
  const hit = lineList().filter((l) => l.drag).find((l) => Math.abs(series.priceToCoordinate(l.price) - y) <= 5);
  if (!hit) return;
  dragging = { l: hit, price: hit.price };
  capturing = true;
  wrap.setPointerCapture(e.pointerId);
  e.stopPropagation(); e.preventDefault();
}, true);
for (const ev of ['mousedown', 'touchstart']) wrap.addEventListener(ev, (e) => { if (capturing) e.stopPropagation(); }, true);
wrap.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const r = wrap.getBoundingClientRect();
  const p = series.coordinateToPrice(e.clientY - r.top);
  if (p !== null) { dragging.price = Math.round(p * 100) / 100; lines.update(); }
});
wrap.addEventListener('pointerup', async () => {
  if (!dragging) return;
  const { l, price } = dragging;
  dragging = null; capturing = false;
  const s = sess();
  const obj = (l.pos ? s.positions : s.orders).find((x) => x.id === l.id) || s.orders.find((x) => x.id === l.id);
  if (!obj) return lines.update();
  const url = `${base()}/${s.positions.includes(obj) ? 'positions' : 'orders'}/${l.id}`;
  let body;
  if (l.kind === 'sl') body = { sl: price };
  else if (l.kind === 'price') body = { price };
  else { const tps = obj.tps.map((t, i) => (i === l.idx ? { ...t, price } : t)).slice(obj.tp_next || 0); body = { tps }; }
  await send('PATCH', url, body);
  lines.update();
});

// ------------------------------------------------------------------ keys
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea, select') || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'b' || k === 's') { T.side = k === 'b' ? 'buy' : 'sell'; showTab('ticket'); }
});
