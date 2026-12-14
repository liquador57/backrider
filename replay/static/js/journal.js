// Journal: auto screenshots at fill/close, camera button, History tab, Stats tab, session rename/trash.
import { state, chart, hooks, api, toast, panels, refreshSession } from './main.js';

const LWC = window.LightweightCharts;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (x, d = 2) => (x === null || x === undefined || Number.isNaN(+x) ? '—' : (+x).toFixed(d));
const ts = (t) => (t ? new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ') : '—');

// ------------------------------------------------------------------ screenshots
// chart.takeScreenshot() leaves out series primitives (drawings, boxes, trade lines), so stack every canvas layer
// of the chart element in DOM order instead.
function compositeShot() {
  const host = $('chart'), root = host.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  const out = document.createElement('canvas');
  out.width = Math.round(root.width * dpr); out.height = Math.round(root.height * dpr);
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#050608'; ctx.fillRect(0, 0, out.width, out.height);
  for (const c of host.querySelectorAll('canvas')) {
    const r = c.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    ctx.drawImage(c, (r.left - root.left) * dpr, (r.top - root.top) * dpr, r.width * dpr, r.height * dpr);
  }
  ctx.fillStyle = '#d4a017'; ctx.font = `${12 * dpr}px Consolas, monospace`;
  ctx.fillText(`XAUUSD ${state.tf} · ${document.getElementById('clock').textContent}`, 8 * dpr, 16 * dpr);
  return out;
}

async function shoot(tid, kind) {
  if (!state.sid || !tid) return;
  try {
    const canvas = compositeShot();
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
    if (!blob) return;
    const r = await fetch(`/api/sessions/${state.sid}/trades/${tid}/shots?kind=${kind}`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: blob });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status);
  } catch (e) { toast(`Screenshot failed: ${e.message}`, '#e74c3c'); }
}
async function onEvents(events) {
  for (const e of events || []) {
    if (e.type === 'fill') await shoot(e.id, 'entry');
    else if (e.type === 'close') await shoot(e.id, 'exit');
  }
  if ((events || []).some((e) => e.type === 'fill' || e.type === 'close')) refreshSession().then(rerender);
}
hooks.afterStep.push((r) => { onEvents(r.events); });
document.addEventListener('replay:events', (e) => onEvents(e.detail));

function latestTradeId() {
  const s = state.session;
  if (!s) return null;
  const all = [...s.positions, ...s.trades].sort((a, b) => (b.opened || 0) - (a.opened || 0));
  return all[0]?.id || null;
}
async function manualShot() {
  const tid = latestTradeId();
  if (!tid) return toast('No trade to attach the screenshot to yet', '#e67e22');
  await shoot(tid, 'manual');
  await refreshSession(); rerender();
  toast('Screenshot saved to the latest trade');
}
const cam = document.createElement('button');
cam.textContent = '📷'; cam.title = 'Screenshot to latest trade (P)';
cam.onclick = manualShot;
$('unitSel').parentElement.after(cam);
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea, select') || e.ctrlKey || e.altKey) return;
  if (e.key.toLowerCase() === 'p') manualShot();
});

// lightbox
const lb = document.createElement('dialog');
lb.style.cssText = 'max-width:95vw;padding:4px';
lb.onclick = () => lb.close();
document.body.appendChild(lb);
function showImg(src) { lb.innerHTML = `<img src="${src}" style="max-width:92vw;max-height:88vh;display:block">`; lb.showModal(); }

// ------------------------------------------------------------------ history tab
let openRow = null;
function renderHistory(el) {
  const s = state.session;
  if (!s) return;
  const rows = [...s.trades].reverse();
  if (!rows.length) { el.innerHTML = '<span class="lbl">No closed trades yet</span>'; return; }
  el.innerHTML = rows.map((t) => {
    const col = t.r > 0.05 ? '#2ecc71' : t.r < -0.05 ? '#e74c3c' : '#7d8590';
    const shotsHtml = (t.shots || []).map((n) => `<img data-img="/shots/${state.sid}/${t.id}/${n}" src="/shots/${state.sid}/${t.id}/${n}" title="${n}" style="height:38px;border:1px solid var(--line);cursor:zoom-in">`).join('');
    return `<div data-tid="${t.id}" style="border-bottom:1px solid var(--line);padding:6px 2px">
      <div style="display:flex;justify-content:space-between;cursor:pointer" data-toggle="1">
        <span class="pill" style="color:${t.side === 'buy' ? '#2ecc71' : '#e74c3c'}">${t.side} ${fmt(t.lots)}</span>
        <span class="lbl">${ts(t.opened)}</span><b style="color:${col};font:12px var(--mono)">${t.r >= 0 ? '+' : ''}${fmt(t.r)}R</b></div>
      <div class="lbl">${fmt(t.entry)} → ${fmt(t.exit_avg)} · ${(t.partials || []).map((p) => p.reason.toUpperCase()).join(' / ')}${t.setup ? ` · ${esc(t.setup)}` : ''}${(t.tags || []).length ? ` · #${t.tags.map(esc).join(' #')}` : ''}</div>
      <div style="display:flex;gap:3px;flex-wrap:wrap;margin-top:3px">${shotsHtml}</div>
      ${openRow === t.id ? `<div style="margin-top:6px">
        <input data-f="setup" placeholder="Setup (e.g. SNR1)" value="${esc(t.setup)}" style="width:100%;margin-bottom:3px">
        <input data-f="tags" placeholder="Tags, comma separated" value="${esc((t.tags || []).join(', '))}" style="width:100%;margin-bottom:3px">
        <textarea data-f="notes" rows="3" placeholder="Notes" style="width:100%">${esc(t.notes)}</textarea>
        <button data-save="1" class="on">SAVE</button></div>` : ''}</div>`;
  }).join('');
  el.onclick = async (e) => {
    const row = e.target.closest('[data-tid]');
    if (!row) return;
    if (e.target.dataset.img) return showImg(e.target.dataset.img);
    if (e.target.dataset.save) {
      const get = (f) => row.querySelector(`[data-f=${f}]`).value;
      await api('PATCH', `/api/sessions/${state.sid}/trades/${row.dataset.tid}`, { setup: get('setup'), notes: get('notes'),
        tags: get('tags').split(',').map((x) => x.trim()).filter(Boolean) }).catch((err) => toast(err.message, '#e74c3c'));
      await refreshSession(); openRow = null; renderHistory(el); toast('Journal saved');
      return;
    }
    if (e.target.closest('[data-toggle]')) { openRow = openRow === row.dataset.tid ? null : row.dataset.tid; renderHistory(el); }
  };
}
panels.history = renderHistory;

// ------------------------------------------------------------------ stats tab
let eqChart = null;
async function renderStats(el) {
  if (!state.sid) return;
  const s = await api('GET', `/api/sessions/${state.sid}/stats`).catch(() => null);
  if (!s) return;
  const m = s.summary;
  const cell = (k, v, c) => `<div style="border:1px solid var(--line);padding:4px"><div class="lbl">${k}</div><b style="font:13px var(--mono);color:${c || 'var(--txt)'}">${v}</b></div>`;
  const table = (title, obj) => {
    const rows = Object.entries(obj || {}).sort((a, b) => b[1].n - a[1].n);
    if (!rows.length) return '';
    return `<div class="lbl" style="margin-top:8px">${title}</div><table style="width:100%;font:11px var(--mono);border-collapse:collapse">
      ${rows.map(([k, v]) => `<tr style="border-bottom:1px solid var(--line)"><td>${esc(k)}</td><td>${v.n}</td><td>${fmt(v.win_rate * 100, 0)}%</td>
        <td style="color:${v.total_r >= 0 ? '#2ecc71' : '#e74c3c'}">${v.total_r >= 0 ? '+' : ''}${fmt(v.total_r)}R</td></tr>`).join('')}</table>`;
  };
  el.innerHTML = `<div style="display:grid;grid-template-columns:1fr 1fr;gap:4px">
      ${cell('Trades', m.n)}${cell('Win rate', `${fmt(m.win_rate * 100, 1)}%`)}
      ${cell('Total R', `${m.total_r >= 0 ? '+' : ''}${fmt(m.total_r)}`, m.total_r >= 0 ? '#2ecc71' : '#e74c3c')}${cell('Avg R', fmt(m.avg_r))}
      ${cell('Profit factor', m.profit_factor === null ? '—' : fmt(m.profit_factor))}${cell('Max DD', `${fmt(m.max_dd_r)}R`, '#e74c3c')}
      ${cell('Best / worst', `${fmt(m.best_r)} / ${fmt(m.worst_r)}`)}${cell('Lose streak', m.longest_losing_streak)}</div>
    <div class="lbl" style="margin-top:8px">Equity (R)</div><div id="eqc" style="height:140px;border:1px solid var(--line)"></div>
    ${table('By side', s.by_side)}${table('By session (NY clock)', s.by_session)}${table('By weekday', s.by_weekday)}
    ${table('By setup', s.by_setup)}${table('By tag', s.by_tag)}${table('By hour (server)', s.by_hour)}
    <a href="/api/sessions/${state.sid}/export.csv" style="display:inline-block;margin-top:8px;color:var(--gold)">Export CSV</a>`;
  if (eqChart) { eqChart.remove(); eqChart = null; }
  eqChart = LWC.createChart($('eqc'), { autoSize: true, layout: { background: { color: '#050608' }, textColor: '#7d8590' },
    grid: { vertLines: { visible: false }, horzLines: { color: '#11151b' } }, timeScale: { visible: false }, rightPriceScale: { borderVisible: false } });
  const ser = eqChart.addSeries(LWC.LineSeries, { color: '#d4a017', lineWidth: 2 });
  const pts = []; let last = 0;
  for (const p of s.equity) { const t = Math.max(p.time, last + 1); pts.push({ time: t, value: p.value }); last = t; }
  ser.setData(pts);
  eqChart.timeScale().fitContent();
}
panels.stats = renderStats;

function rerender() {
  const tab = document.querySelector('#tabs button.on')?.dataset.tab;
  if (tab === 'history') renderHistory($('panel'));
}

// ------------------------------------------------------------------ session rename / trash
const ren = document.createElement('button'); ren.textContent = '✎'; ren.title = 'Rename session';
const del = document.createElement('button'); del.textContent = '🗑'; del.title = 'Move session to trash';
$('newBtn').after(ren, del);
ren.onclick = async () => {
  const name = prompt('Session name', state.session?.name || '');
  if (!name) return;
  await api('PATCH', `/api/sessions/${state.sid}`, { name }).catch((e) => toast(e.message, '#e74c3c'));
  location.reload();
};
del.onclick = async () => {
  if (!state.sid || !confirm(`Move "${state.session.name}" to trash? (the file is kept in data/replay/sessions/trash)`)) return;
  await api('DELETE', `/api/sessions/${state.sid}`).catch((e) => toast(e.message, '#e74c3c'));
  localStorage.removeItem('replay.sid');
  location.reload();
};
