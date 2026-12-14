// Indicator rendering: overlays on the price pane, oscillators in their own panes, levels + session boxes.
import { state, chart, series, hooks, api, toast, TF_SEC } from './main.js';
import { INDICATORS, SESSIONS_NY, sessionBoxes } from './indicators.js';
import { PaintPrimitive, makeMapper } from './primitives.js';

const LWC = window.LightweightCharts;
const $ = (id) => document.getElementById(id);
let made = [];            // [{cfgId, series:[...]}]
let levelData = [];
let levelKey = '';

const cfgs = () => (state.session?.indicators || []);
const newId = () => `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

function clearSeries() {
  for (const m of made) for (const s of m.series) { try { chart.removeSeries(s); } catch (_) { /* */ } }
  made = [];
}
const line = (pane, color, extra = {}) => chart.addSeries(LWC.LineSeries, { color, lineWidth: 1, priceLineVisible: false,
  lastValueVisible: false, crosshairMarkerVisible: false, ...extra }, pane);

function build() {
  clearSeries();
  gen++;
  let pane = 1;
  for (const c of cfgs()) {
    const ind = INDICATORS[c.type];
    if (!ind || !c.visible || !ind.compute) continue;
    const p = ind.pane === 'main' ? 0 : pane++;
    const ss = [];
    const col = c.color || ind.color;
    if (c.type === 'bollinger') ss.push(line(p, col), line(p, col, { lineStyle: 2 }), line(p, col, { lineStyle: 2 }));
    else if (c.type === 'vwap') ss.push(line(p, col, { lineWidth: 2 }), line(p, col, { lineStyle: 2 }), line(p, col, { lineStyle: 2 }), line(p, col, { lineStyle: 3 }), line(p, col, { lineStyle: 3 }));
    else if (c.type === 'volume') ss.push(chart.addSeries(LWC.HistogramSeries, { priceFormat: { type: 'volume' }, priceLineVisible: false, lastValueVisible: false }, p));
    else if (c.type === 'macd') ss.push(chart.addSeries(LWC.HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, p), line(p, '#4aa3ff'), line(p, '#e67e22'));
    else if (c.type === 'stoch') ss.push(line(p, col), line(p, '#e67e22'));
    else ss.push(line(p, col, { lineWidth: c.type === 'ema' || c.type === 'sma' ? 2 : 1, lastValueVisible: ind.pane !== 'main' }));
    for (const g of ind.guides || []) ss[0].createPriceLine({ price: g, color: '#3a3f48', lineWidth: 1, lineStyle: 2, axisLabelVisible: false });
    made.push({ cfg: c, series: ss });
  }
  for (const pn of chart.panes().slice(1)) pn.setHeight(Math.max(70, Math.floor(($('chart').clientHeight || 600) * 0.16)));
  update();
}

// Every indicator value at bar i uses only bars 0..i, so while the bar list keeps the same first bar and only
// grows (or its last bar changes), earlier points are unchanged: push just the tail with series.update()
// instead of re-sending every point with setData (that was ~40 ms per step with a full indicator set).
let painted = { first: null, last: null, len: 0, tf: null, gen: 0 };
let gen = 0;                                // bumped by build(): new series need a full setData
const point = (b, v) => (v === null || v === undefined ? { time: b.time } : { time: b.time, value: v });
const histPoint = (b, v) => (v === null ? { time: b.time } : { time: b.time, value: v, color: v >= 0 ? 'rgba(46,204,113,0.5)' : 'rgba(231,76,60,0.5)' });

function update() {
  const bars = state.bars;
  if (!bars.length) return;
  const same = painted.gen === gen && painted.tf === state.tf && painted.len > 0 && bars.length >= painted.len
    && painted.first === bars[0].time && painted.last === bars[painted.len - 1].time;
  const from = same ? painted.len - 1 : -1;  // -1 = full setData
  const put = (s, mk) => {
    if (from < 0) s.setData(bars.map((b, i) => mk(b, i)));
    else for (let i = from; i < bars.length; i++) s.update(mk(bars[i], i));
  };
  for (const { cfg, series: ss } of made) {
    const ind = INDICATORS[cfg.type], params = { ...ind.defaults, ...cfg.params };
    const out = ind.compute(bars, params);
    const arr = (a) => (b, i) => point(b, a[i]);
    if (cfg.type === 'bollinger') { put(ss[0], arr(out.mid)); put(ss[1], arr(out.up)); put(ss[2], arr(out.lo)); }
    else if (cfg.type === 'vwap') ['vwap', 'up1', 'lo1', 'up2', 'lo2'].forEach((k, i) => (out[k] ? put(ss[i], arr(out[k])) : from < 0 && ss[i].setData([])));
    else if (cfg.type === 'volume') put(ss[0], (b, i) => out[i]);
    else if (cfg.type === 'macd') { put(ss[0], (b, i) => histPoint(b, out.hist[i])); put(ss[1], arr(out.macd)); put(ss[2], arr(out.signal)); }
    else if (cfg.type === 'stoch') { put(ss[0], arr(out.k)); put(ss[1], arr(out.d)); }
    else put(ss[0], arr(out));
  }
  painted = { first: bars[0].time, last: bars[bars.length - 1].time, len: bars.length, tf: state.tf, gen };
  refreshLevels();
  overlay.update();
}

// ------------------------------------------------------------------ levels + sessions overlay
async function refreshLevels() {
  const lv = cfgs().find((c) => c.type === 'levels' && c.visible);
  if (!lv || !state.bars.length) { levelData = []; return; }
  const from = state.bars[0].time, key = `${state.sid}|${from}|${Math.floor(state.cursor / 86400)}`;
  if (key === levelKey) return;
  levelKey = key;
  try { levelData = await api('GET', `/api/sessions/${state.sid}/levels?from=${from - 86400}&to=${state.cursor + 86400}`); overlay.update(); }
  catch (e) { levelData = []; }
}

const overlay = new PaintPrimitive((ctx, size) => {
  const m = makeMapper(chart, series, () => state.bars, TF_SEC[state.tf] || 60);
  if (!m.ok) return;
  const tfSec = TF_SEC[state.tf];
  const ses = cfgs().find((c) => c.type === 'sessions' && c.visible);
  if (ses && tfSec <= 3600) {
    const p = { ...INDICATORS.sessions.defaults, ...ses.params };
    const on = SESSIONS_NY.filter((s) => p[s.name.toLowerCase().replace(/\s/g, '')] !== false);
    for (const b of sessionBoxes(state.bars, on, tfSec)) {
      const a = m.P({ t: b.start, p: b.high }), z = m.P({ t: b.end, p: b.low });
      if (z.x < 0 || a.x > size.w) continue;
      ctx.fillStyle = `${b.color}18`; ctx.fillRect(a.x, a.y, z.x - a.x, z.y - a.y);
      ctx.strokeStyle = `${b.color}88`; ctx.lineWidth = 1; ctx.setLineDash([]); ctx.strokeRect(a.x, a.y, z.x - a.x, z.y - a.y);
      ctx.fillStyle = b.color; ctx.font = '10px Consolas, monospace'; ctx.fillText(b.name.toUpperCase(), a.x + 3, a.y - 3);
    }
  }
  const lv = cfgs().find((c) => c.type === 'levels' && c.visible);
  if (lv && levelData.length) {
    const p = { ...INDICATORS.levels.defaults, ...lv.params };
    const items = [];
    if (p.pd) items.push(['pdh', 'PDH', '#2ecc71'], ['pdl', 'PDL', '#e74c3c']);
    if (p.pw) items.push(['pwh', 'PWH', '#27ae60'], ['pwl', 'PWL', '#c0392b']);
    if (p.dopen) items.push(['dopen', 'DO', '#d4a017']);
    if (p.wopen) items.push(['wopen', 'WO', '#e67e22']);
    ctx.font = '10px Consolas, monospace';
    for (const d of levelData) {
      const x0 = m.P({ t: d.day, p: 0 }).x, x1 = m.P({ t: Math.min(d.day + 86400, state.cursor), p: 0 }).x;
      if (x1 < 0 || x0 > size.w) continue;
      for (const [k, lab, col] of items) {
        if (d[k] === null || d[k] === undefined) continue;
        const y = series.priceToCoordinate(d[k]);
        if (y === null) continue;
        ctx.strokeStyle = col; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
        ctx.fillStyle = col; ctx.fillText(lab, Math.max(x0, 2) + 2, y - 2);
      }
    }
  }
});
series.attachPrimitive(overlay);

hooks.afterSession.push(() => { levelKey = ''; build(); });
hooks.afterBars.push(() => update());

// ------------------------------------------------------------------ dialog
async function save() {
  await api('PUT', `/api/sessions/${state.sid}/indicators`, cfgs()).catch((e) => toast(e.message, '#e74c3c'));
}
const dlg = document.createElement('dialog');
document.body.appendChild(dlg);
function paramInputs(c) {
  const p = { ...INDICATORS[c.type].defaults, ...c.params };
  return Object.entries(p).map(([k, v]) => (typeof v === 'boolean'
    ? `<label class="lbl"><input type="checkbox" data-p="${k}" ${v ? 'checked' : ''}> ${k}</label>`
    : Array.isArray(v) || typeof v === 'string'
      ? `<label class="lbl">${k} <input data-p="${k}" data-kind="${Array.isArray(v) ? 'list' : 'str'}" value="${v}" style="width:70px"></label>`
      : `<label class="lbl">${k} <input data-p="${k}" type="number" step="any" value="${v}" style="width:60px"></label>`)).join(' ');
}
function openDlg() {
  const list = cfgs();
  dlg.innerHTML = `<div class="lbl" style="color:var(--gold)">INDICATORS</div>
    ${list.map((c, i) => `<div data-i="${i}" style="border:1px solid var(--line);padding:6px;margin:6px 0">
      <div style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-vis ${c.visible ? 'checked' : ''}>
      <b style="flex:1">${INDICATORS[c.type].label}</b><input type="color" data-color value="${c.color}"><button data-del>✕</button></div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:4px">${paramInputs(c)}</div></div>`).join('') || '<div class="lbl">None yet</div>'}
    <div style="display:flex;gap:4px;margin-top:8px"><select id="indAdd" style="flex:1">${Object.entries(INDICATORS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select>
    <button data-add class="on">ADD</button><button data-close>CLOSE</button></div>`;
  dlg.onchange = async (e) => {
    const box = e.target.closest('[data-i]');
    if (!box) return;
    const c = list[+box.dataset.i];
    if (e.target.dataset.vis !== undefined) c.visible = e.target.checked;
    else if (e.target.dataset.color !== undefined) c.color = e.target.value;
    else if (e.target.dataset.p) {
      const el = e.target, k = el.dataset.p;
      c.params = { ...c.params, [k]: el.type === 'checkbox' ? el.checked : el.dataset.kind === 'list' ? el.value.split(',').map(Number).filter((x) => x > 0) : el.dataset.kind === 'str' ? el.value : +el.value };
    }
    await save(); build();
  };
  dlg.onclick = async (e) => {
    if (e.target.dataset.close !== undefined) dlg.close();
    else if (e.target.dataset.add !== undefined) {
      const type = dlg.querySelector('#indAdd').value;
      list.push({ id: newId(), type, params: {}, color: INDICATORS[type].color, visible: true });
      state.session.indicators = list; await save(); build(); openDlg();
    } else if (e.target.dataset.del !== undefined) {
      list.splice(+e.target.closest('[data-i]').dataset.i, 1); await save(); build(); openDlg();
    }
  };
  if (!dlg.open) dlg.showModal();
}
const btn = document.createElement('button');
btn.textContent = 'ƒx IND'; btn.title = 'Indicators';
btn.onclick = openDlg;
$('unitSel').parentElement.after(btn);
