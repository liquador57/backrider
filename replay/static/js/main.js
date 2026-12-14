// Replay page wiring: sessions, chart, timeframe switch, stepping.
const LWC = window.LightweightCharts;
const $ = (id) => document.getElementById(id);
const TF_SEC = { M1: 60, M5: 300, M15: 900, M30: 1800, H1: 3600, H4: 14400, D1: 86400, W1: 604800 };

export const state = { meta: null, sid: null, session: null, tf: 'M15', cursor: 0, bars: [], busy: false };
export const hooks = { afterBars: [], afterStep: [], afterSession: [] };   // later modules plug in here

async function api(method, url, body) {
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `${r.status} ${url}`);
  return j;
}
export { api, TF_SEC };

export function toast(msg, color) {
  const d = document.createElement('div');
  d.textContent = msg;
  if (color) d.style.borderLeftColor = color;
  $('toast').appendChild(d);
  setTimeout(() => d.remove(), 4000);
}

// ---------------------------------------------------------------- chart
export const chart = LWC.createChart($('chart'), {
  autoSize: true,
  layout: { background: { color: '#050608' }, textColor: '#9aa3ad', fontFamily: 'Consolas, monospace' },
  grid: { vertLines: { color: '#11151b' }, horzLines: { color: '#11151b' } },
  rightPriceScale: { borderColor: '#1d2129' },
  timeScale: { borderColor: '#1d2129', timeVisible: true, secondsVisible: false, rightOffset: 12 },
  crosshair: { mode: LWC.CrosshairMode.Normal },
});
export const series = chart.addSeries(LWC.CandlestickSeries, {
  upColor: '#2ecc71', downColor: '#e74c3c', borderVisible: false, wickUpColor: '#2ecc71', wickDownColor: '#e74c3c',
  priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
});

const fmt = (t) => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ');

function renderClock() {
  $('clock').textContent = state.cursor ? fmt(state.cursor) : '—';   // #acct belongs to ticket.js (BAL · EQ · R)
}

async function loadBars(keepOffset) {
  const pos = keepOffset ? chart.timeScale().scrollPosition() : null;
  const r = await api('GET', `/api/sessions/${state.sid}/bars?tf=${state.tf}&count=1500`);
  state.cursor = r.cursor;
  state.bars = r.bars;
  series.setData(r.bars);
  if (pos !== null) chart.timeScale().scrollToPosition(pos, false);
  renderClock();
  hooks.afterBars.forEach((f) => f(state));
}

export async function stepOnce() {
  if (!state.sid || state.busy) return null;
  state.busy = true;
  try {
    const unit = $('unitSel').value === 'M1' ? 'M1' : state.tf;
    const view = state.tf;
    const r = await api('POST', `/api/sessions/${state.sid}/step`, { tf: unit, n: 1, view });
    // timeframe switched while the step was in flight: setTf reloads every bar, so don't mix in old-TF candles
    const fresh = state.tf === view ? (r.bars || (await api('GET', `/api/sessions/${state.sid}/bars?tf=${view}&count=3`)).bars) : [];
    const lastTime = state.bars.length ? state.bars[state.bars.length - 1].time : -Infinity;
    for (const b of fresh) {
      if (b.time < lastTime) continue;
      series.update(b);
      if (b.time === lastTime) state.bars[state.bars.length - 1] = b; else state.bars.push(b);
    }
    if (state.bars.length > 3000) {                    // long playback: keep memory and indicator work bounded
      state.bars = state.bars.slice(-1500);
      const pos = chart.timeScale().scrollPosition();
      series.setData(state.bars);
      chart.timeScale().scrollToPosition(pos, false);
    }
    state.cursor = r.cursor;
    renderClock();
    hooks.afterBars.forEach((f) => f(state));
    hooks.afterStep.forEach((f) => f(r, state));
    return r;
  } finally {
    state.busy = false;
  }
}

export async function setTf(tf) {
  if (!state.sid) return;
  state.tf = tf;
  document.querySelectorAll('#tfs button').forEach((b) => b.classList.toggle('on', b.dataset.tf === tf));
  await api('POST', `/api/sessions/${state.sid}/tf`, { tf });
  await loadBars(true);
}

export async function openSession(sid) {
  state.sid = sid;
  state.session = await api('GET', `/api/sessions/${sid}`);
  state.tf = state.session.tf;
  localStorage.setItem('replay.sid', sid);
  document.querySelectorAll('#tfs button').forEach((b) => b.classList.toggle('on', b.dataset.tf === state.tf));
  await loadBars(false);
  hooks.afterSession.forEach((f) => f(state));
}

export async function refreshSession() {
  state.session = await api('GET', `/api/sessions/${state.sid}`);
  renderClock();
}

async function fillSessions(select) {
  const list = await api('GET', '/api/sessions');
  $('sessionSel').innerHTML = list.map((s) => `<option value="${s.id}">${s.name.replace(/</g, '&lt;')} · ${fmt(s.cursor)}</option>`).join('');
  if (select) $('sessionSel').value = select;
  return list;
}

// ---------------------------------------------------------------- new session dialog
$('newBtn').onclick = () => {
  if (state.meta) $('nStart').value = fmt(state.meta.last - 90 * 86400).replace(' ', 'T');
  $('newDlg').showModal();
};
$('newDlg').addEventListener('close', async () => {
  if ($('newDlg').returnValue !== 'ok') return;
  const random = $('nRandom').checked;
  const start = random ? null : Math.floor(Date.parse($('nStart').value + ':00Z') / 1000);
  const s = await api('POST', '/api/sessions', { name: $('nName').value, start, random, balance: +$('nBal').value,
    risk_pct: +$('nRisk').value });
  await fillSessions(s.id);
  await openSession(s.id);
});
$('sessionSel').onchange = (e) => openSession(e.target.value);

// ---------------------------------------------------------------- playback
let playTimer = null;
export function stopPlay() {
  clearInterval(playTimer); playTimer = null; $('playBtn').classList.remove('on'); $('playBtn').textContent = 'PLAY';
}
export function togglePlay() {
  if (playTimer) return stopPlay();
  $('playBtn').classList.add('on'); $('playBtn').textContent = 'PAUSE';
  playTimer = setInterval(async () => {
    if (state.busy) return;
    try {
      const r = await stepOnce();
      if (r && r.done) { stopPlay(); toast('End of history'); }
      else if (r && $('pauseEv').checked && r.events.some((e) => ['fill', 'partial', 'close'].includes(e.type))) stopPlay();
    } catch (e) { stopPlay(); toast(e.message, '#e74c3c'); }
  }, 1000 / +$('speedSel').value);
}
$('speedSel').onchange = () => { if (playTimer) { stopPlay(); togglePlay(); } };
$('stepBtn').onclick = () => stepOnce().catch((e) => toast(e.message, '#e74c3c'));
$('jumpBtn').onclick = async () => {
  if (!state.sid) return;
  const v = prompt('Jump to broker time (YYYY-MM-DD HH:MM)', fmt(state.cursor));
  if (!v) return;
  const t = Math.floor(Date.parse(v.trim().replace(' ', 'T') + ':00Z') / 1000);
  if (!Number.isFinite(t)) return toast('Use YYYY-MM-DD HH:MM', '#e74c3c');
  try { stopPlay(); await api('POST', `/api/sessions/${state.sid}/jump`, { time: t }); await loadBars(false); toast(`Jumped to ${fmt(state.cursor)}`); }
  catch (e) { toast(e.message, '#e74c3c'); }
};
$('playBtn').onclick = togglePlay;

document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea, select')) return;
  if (e.key === 'ArrowRight') { e.preventDefault(); stepOnce(); }
  else if (e.key === ' ') { e.preventDefault(); togglePlay(); }
  else if (!e.ctrlKey && !e.altKey && /^[1-8]$/.test(e.key)) setTf(Object.keys(TF_SEC)[+e.key - 1]);
});

// ---------------------------------------------------------------- tabs
export const panels = {};
function showTab(name) {
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  $('panel').innerHTML = '';
  (panels[name] || (() => { $('panel').innerHTML = '<span class="lbl">Coming soon</span>'; }))($('panel'));
}
document.querySelectorAll('#tabs button').forEach((b) => { b.onclick = () => showTab(b.dataset.tab); });
export { showTab };

// ---------------------------------------------------------------- boot
(async function boot() {
  // all module scripts run before DOMContentLoaded: wait so every module has registered its hooks and panels
  if (document.readyState === 'loading') await new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }));
  state.meta = await api('GET', '/api/meta');
  $('tfs').innerHTML = state.meta.timeframes.map((t) => `<button data-tf="${t}">${t}</button>`).join('');
  document.querySelectorAll('#tfs button').forEach((b) => { b.onclick = () => setTf(b.dataset.tf); });
  const list = await fillSessions();
  const last = localStorage.getItem('replay.sid');
  const pick = list.find((s) => s.id === last) || list[0];
  if (pick) { $('sessionSel').value = pick.id; await openSession(pick.id); } else $('newBtn').click();
  showTab('ticket');
})().catch((e) => toast(e.message, '#e74c3c'));
