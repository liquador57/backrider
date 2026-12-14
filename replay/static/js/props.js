// Drawing properties dialog, object list tab, templates, copy/paste.
import { state, chart, api, toast, panels, TF_SEC } from './main.js';
import { TOOLS, applyTemplate, orderPayload } from './tools.js';
import { store, ui, select, repaint } from './drawui.js';
import { timeToLogical } from './timemap.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let templates = [];
api('GET', '/api/templates').then((t) => { templates = t; }).catch(() => {});

// ------------------------------------------------------------------ properties dialog
const dlg = document.createElement('dialog');
dlg.id = 'propsDlg';
document.body.appendChild(dlg);

function row(label, html) { return `<label class="lbl" style="display:flex;justify-content:space-between;gap:8px;align-items:center;margin:6px 0">${label}${html}</label>`; }

export function openProps(d) {
  if (!d) return;
  const s = d.style, t = TOOLS[d.type];
  const tfs = Object.keys(TF_SEC);
  const myTpls = templates.filter((x) => x.type === d.type);
  dlg.innerHTML = `
    <div class="lbl" style="color:var(--gold);margin-bottom:6px">${esc(t.label).toUpperCase()}</div>
    ${row('Color', `<input type="color" data-k="color" value="${s.color}" style="width:60px">`)}
    ${row('Width', `<select data-k="width">${[1, 2, 3, 4].map((w) => `<option ${+s.width === w ? 'selected' : ''}>${w}</option>`).join('')}</select>`)}
    ${row('Style', `<select data-k="dash">${['solid', 'dashed', 'dotted'].map((w) => `<option ${s.dash === w ? 'selected' : ''}>${w}</option>`).join('')}</select>`)}
    ${'fill' in s ? row('Fill', `<span><input type="checkbox" data-k="fillOn" ${s.fill ? 'checked' : ''}> <input type="color" data-k="fill" value="${s.fill || s.color}" style="width:50px"> <input type="range" min="0" max="0.6" step="0.02" data-k="fillOpacity" value="${s.fillOpacity}" style="width:80px"></span>`) : ''}
    ${t.group === 'lines' || d.type === 'fib' ? row('Extend', `<span><input type="checkbox" data-k="extendLeft" ${s.extendLeft ? 'checked' : ''}> left <input type="checkbox" data-k="extendRight" ${s.extendRight ? 'checked' : ''}> right</span>`) : ''}
    ${row('Text', `<textarea data-k="text" rows="2" style="width:170px">${esc(s.text || '')}</textarea>`)}
    ${row('Font', `<input type="number" data-k="fontSize" min="8" max="40" value="${s.fontSize || 12}" style="width:60px">`)}
    ${s.levels ? `<div class="lbl" style="margin-top:8px">Levels</div><div id="lvls" style="max-height:160px;overflow:auto">${s.levels.map((l, i) =>
      `<div style="display:flex;gap:4px;margin:2px 0"><input type="checkbox" data-lv="${i}" data-f="on" ${l.on ? 'checked' : ''}><input type="number" step="0.001" data-lv="${i}" data-f="r" value="${l.r}" style="width:80px"><input type="color" data-lv="${i}" data-f="color" value="${l.color}" style="width:40px"></div>`).join('')}</div><button data-act="addlv">+ LEVEL</button>` : ''}
    <div class="lbl" style="margin-top:8px">Show on</div>
    <div style="display:flex;flex-wrap:wrap;gap:4px">${tfs.map((x) => `<label class="lbl"><input type="checkbox" data-tf="${x}" ${!d.tfs || d.tfs.includes(x) ? 'checked' : ''}> ${x}</label>`).join('')}</div>
    ${row('Locked', `<input type="checkbox" data-k="locked" ${d.locked ? 'checked' : ''}>`)}
    ${row('Hidden', `<input type="checkbox" data-k="hidden" ${d.hidden ? 'checked' : ''}>`)}
    <div class="lbl" style="margin-top:8px">Template</div>
    <div style="display:flex;gap:4px"><select id="tplSel" style="flex:1"><option value="">—</option>${myTpls.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select>
      <button data-act="tplApply">APPLY</button><button data-act="tplSave">SAVE AS</button></div>
    <div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:12px">
      ${d.type === 'long' || d.type === 'short' ? '<button data-act="order" class="on">PLACE ORDER</button>' : ''}
      <button data-act="clone">CLONE</button><button data-act="delete">DELETE</button><button data-act="close">CLOSE</button></div>`;

  const id = d.id;
  const styleKeys = ['color', 'width', 'dash', 'fill', 'fillOpacity', 'extendLeft', 'extendRight', 'text', 'fontSize'];
  let first = true;
  const upd = (patch) => { store.update(id, patch, !first); if (first) first = false; };
  dlg.oninput = dlg.onchange = (e) => {
    const el = e.target;
    const cur = store.get(id);
    if (!cur) return;
    if (el.dataset.k === 'fillOn') upd({ style: { fill: el.checked ? dlg.querySelector('[data-k=fill]').value : null } });
    else if (styleKeys.includes(el.dataset.k)) {
      const v = el.type === 'checkbox' ? el.checked : el.type === 'number' || el.type === 'range' || el.dataset.k === 'width' ? +el.value : el.value;
      if (el.dataset.k === 'fill' && !cur.style.fill) return;
      upd({ style: { [el.dataset.k]: v } });
    } else if (el.dataset.k === 'locked' || el.dataset.k === 'hidden') upd({ [el.dataset.k]: el.checked });
    else if (el.dataset.lv !== undefined) {
      const levels = cur.style.levels.map((l) => ({ ...l }));
      const l = levels[+el.dataset.lv];
      l[el.dataset.f] = el.type === 'checkbox' ? el.checked : el.dataset.f === 'r' ? +el.value : el.value;
      upd({ style: { levels } });
    } else if (el.dataset.tf) {
      const on = [...dlg.querySelectorAll('[data-tf]')].filter((c) => c.checked).map((c) => c.dataset.tf);
      upd({ tfs: on.length === tfs.length ? null : on });
    }
  };
  dlg.onclick = async (e) => {
    const act = e.target.dataset.act;
    if (!act) return;
    e.preventDefault();
    const cur = store.get(id);
    if (act === 'close') dlg.close();
    else if (act === 'delete') { store.remove(id); select(null); dlg.close(); }
    else if (act === 'clone') { const c = store.clone(id, 0, 0); select(c.id); dlg.close(); }
    else if (act === 'addlv') { const levels = [...cur.style.levels, { r: 1.5, on: true, color: '#d4a017' }]; store.update(id, { style: { levels } }); openProps(store.get(id)); }
    else if (act === 'tplApply') {
      const tpl = templates.find((x) => x.id === dlg.querySelector('#tplSel').value);
      if (tpl) { store.update(id, { style: applyTemplate(cur, tpl).style }); openProps(store.get(id)); }
    } else if (act === 'tplSave') {
      const name = prompt('Template name');
      if (!name) return;
      const { text, levels, ...style } = cur.style;
      const tpl = { id: `${cur.type}-${Date.now().toString(36)}`, name, type: cur.type, style: levels ? { ...style, levels } : style };
      templates = [...templates.filter((x) => !(x.type === tpl.type && x.name === name)), tpl];
      await api('PUT', '/api/templates', templates).catch((err) => toast(err.message, '#e74c3c'));
      toast(`Template "${name}" saved`);
      openProps(cur);
    } else if (act === 'order') {
      if (!window.replayPlaceOrder) { toast('Order ticket arrives in the next build step', '#e67e22'); return; }
      const last = state.bars.length ? state.bars[state.bars.length - 1].close : cur.points[0].p;
      window.replayPlaceOrder(orderPayload(cur, last, state.session?.risk_pct ?? 1));
      dlg.close();
    }
  };
  if (!dlg.open) dlg.showModal();
}
ui.onDblClick = openProps;

// ------------------------------------------------------------------ object list tab
function goTo(d) {
  const ts = chart.timeScale();
  const l = timeToLogical(state.bars.map((b) => b.time), TF_SEC[state.tf], d.points[0].t);
  if (l !== null) { const r = ts.getVisibleLogicalRange(); const w = r ? r.to - r.from : 150; ts.setVisibleLogicalRange({ from: l - w / 2, to: l + w / 2 }); }
}
function renderObjects(el) {
  const items = store.all();
  el.innerHTML = items.length ? '' : '<span class="lbl">No drawings yet</span>';
  for (const d of [...items].reverse()) {
    const r = document.createElement('div');
    r.style.cssText = `display:flex;gap:4px;align-items:center;padding:3px 4px;border-bottom:1px solid var(--line);${d.id === ui.selected ? 'background:#1a1d23' : ''}`;
    r.innerHTML = `<span style="width:10px;height:10px;background:${d.style.color}"></span>
      <span style="flex:1;cursor:pointer" data-a="go">${esc(TOOLS[d.type]?.label || d.type)}${d.style.text ? ` · ${esc(d.style.text.slice(0, 18))}` : ''}</span>
      <button data-a="eye" title="Show/hide">${d.hidden ? '◌' : '●'}</button><button data-a="lock" title="Lock">${d.locked ? '🔒' : '🔓'}</button>
      <button data-a="props" title="Properties">⚙</button><button data-a="del" title="Delete">✕</button>`;
    r.onclick = (e) => {
      const a = e.target.dataset.a;
      if (a === 'go') { select(d.id); goTo(d); }
      else if (a === 'eye') store.update(d.id, { hidden: !d.hidden });
      else if (a === 'lock') store.update(d.id, { locked: !d.locked });
      else if (a === 'props') openProps(d);
      else if (a === 'del') { store.remove(d.id); if (ui.selected === d.id) select(null); }
      if (a && a !== 'go' && a !== 'props') renderObjects(el);
    };
    el.appendChild(r);
  }
}
panels.objects = renderObjects;
(function addTab() {
  const b = document.createElement('button');
  b.dataset.tab = 'objects'; b.textContent = 'OBJECTS';
  b.onclick = () => { document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x === b)); const p = document.getElementById('panel'); p.innerHTML = ''; renderObjects(p); };
  document.getElementById('tabs').appendChild(b);
})();
ui.onSelect.push(() => { const p = document.getElementById('panel'); if (document.querySelector('#tabs button.on')?.dataset.tab === 'objects') renderObjects(p); });

// ------------------------------------------------------------------ copy / paste
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea, select') || !e.ctrlKey) return;
  const k = e.key.toLowerCase();
  if (k === 'c' && ui.selected) { ui.clipboard = JSON.parse(JSON.stringify(store.get(ui.selected))); toast('Drawing copied'); }
  else if (k === 'v' && ui.clipboard) {
    e.preventDefault();
    const src = ui.clipboard;
    const dt = ui.mouse ? ui.mouse.t - src.points[0].t : 0;
    const c = store.add({ ...src, id: `${src.id.slice(0, 20)}p${Date.now().toString(36)}`, points: src.points.map((q) => ({ t: q.t + dt, p: q.p })) });
    select(c.id); repaint();
  }
});
