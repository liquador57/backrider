// Live journal: read-only import of closed MT5 demo trades, with the same R stats as replay sessions.
import { api, toast } from './main.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (x, d = 2) => (x === null || x === undefined ? '—' : (+x).toFixed(d));
const ts = (t) => (t ? new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ') : '—');
const dlg = document.createElement('dialog');
dlg.style.cssText = 'width:min(760px,95vw)';
document.body.appendChild(dlg);
let editing = null;

async function render() {
  const [j, s] = await Promise.all([api('GET', '/api/live'), api('GET', '/api/live/stats')]);
  const m = s.summary;
  dlg.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center">
      <span class="lbl" style="color:var(--gold)">LIVE JOURNAL · MT5 DEMO (READ-ONLY)</span>
      <span><button data-sync class="on">SYNC FROM MT5</button> <button data-close>CLOSE</button></span></div>
    <div class="lbl" style="margin:4px 0">Last sync: ${j.synced ? esc(j.synced) : 'never'} · ${s.count} trades · net $${fmt(s.pnl)}</div>
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin:6px 0">
      ${[['Trades with R', m.n], ['Win rate', `${fmt(m.win_rate * 100, 1)}%`], ['Total R', fmt(m.total_r)], ['Max DD', `${fmt(m.max_dd_r)}R`]]
        .map(([k, v]) => `<div style="border:1px solid var(--line);padding:4px"><div class="lbl">${k}</div><b style="font:13px var(--mono)">${v}</b></div>`).join('')}</div>
    <div style="max-height:55vh;overflow:auto"><table style="width:100%;font:11px var(--mono);border-collapse:collapse">
      <tr class="lbl"><td>OPENED</td><td>SIDE</td><td>SRC</td><td>LOTS</td><td>ENTRY→EXIT</td><td>$</td><td>R</td><td></td></tr>
      ${[...j.trades].reverse().map((t) => `<tr style="border-top:1px solid var(--line)" data-tid="${t.id}">
        <td>${ts(t.opened)}</td><td style="color:${t.side === 'buy' ? '#2ecc71' : '#e74c3c'}">${t.side}</td><td>${t.source}</td><td>${fmt(t.lots)}</td>
        <td>${fmt(t.entry)}→${fmt(t.exit_avg)}</td><td style="color:${t.pnl >= 0 ? '#2ecc71' : '#e74c3c'}">${fmt(t.pnl)}</td><td>${t.r === null ? '—' : fmt(t.r)}</td>
        <td><button data-edit>✎</button></td></tr>
        ${editing === t.id ? `<tr data-tid="${t.id}"><td colspan="8"><input data-f="setup" placeholder="Setup" value="${esc(t.setup)}" style="width:30%">
          <input data-f="tags" placeholder="Tags, comma separated" value="${esc((t.tags || []).join(', '))}" style="width:30%">
          <textarea data-f="notes" rows="2" style="width:100%">${esc(t.notes)}</textarea><button data-save class="on">SAVE</button></td></tr>` : ''}`).join('')}
    </table></div>`;
}
dlg.onclick = async (e) => {
  const t = e.target;
  if (t.dataset.close !== undefined) dlg.close();
  else if (t.dataset.sync !== undefined) {
    t.disabled = true; t.textContent = 'SYNCING…';
    try { const r = await api('POST', '/api/live/sync'); toast(`MT5 sync: ${r.added} new, ${r.total} total`); }
    catch (err) { toast(err.message, '#e74c3c'); }
    await render();
  } else if (t.dataset.edit !== undefined) { editing = t.closest('[data-tid]').dataset.tid; await render(); }
  else if (t.dataset.save !== undefined) {
    const row = t.closest('[data-tid]');
    const get = (f) => row.querySelector(`[data-f=${f}]`).value;
    await api('PATCH', `/api/live/trades/${row.dataset.tid}`, { setup: get('setup'), notes: get('notes'),
      tags: get('tags').split(',').map((x) => x.trim()).filter(Boolean) }).catch((err) => toast(err.message, '#e74c3c'));
    editing = null; await render();
  }
};
const btn = document.createElement('button');
btn.textContent = 'LIVE'; btn.title = 'Live journal (MT5 demo, read-only)';
btn.onclick = async () => { await render(); dlg.showModal(); };
document.getElementById('acct').before(btn);
