// Drawing UI: toolbar, placing tools, select / drag / delete, undo, save.
import { state, chart, series, hooks, api, TF_SEC, toast } from './main.js';
import { TOOLS, GROUPS, makeDrawing } from './tools.js';
import { DrawingStore, makeSaver } from './drawings.js';
import { PaintPrimitive, makeMapper } from './primitives.js';
import { snapToOHLC } from './timemap.js';
import { snapAngle } from './geometry.js';

const $ = (id) => document.getElementById(id);
const wrap = $('chartwrap');
export const store = new DrawingStore();
export const ui = { tool: null, draft: null, selected: null, drag: null, magnet: false, capturing: false,
  lastInGroup: {}, onDblClick: null, onSelect: [] };

const mapper = () => makeMapper(chart, series, () => state.bars, TF_SEC[state.tf] || 60);

// ------------------------------------------------------------------ painting
const prim = new PaintPrimitive((ctx, size) => {
  const m = mapper();
  if (!m.ok) return;
  const view = { ...size, bars: m.bars, tfSec: m.tfSec, logical: m.logical, xOfLogical: m.xOfLogical, fmt: (p) => p.toFixed(2),
    account: { balance: state.session?.balance ?? 10000, riskPct: state.session?.risk_pct ?? 1 } };
  for (const d of store.visible(state.tf)) {
    const tool = TOOLS[d.type];
    if (!tool) continue;
    try { tool.paint(ctx, d, m.P, { ...view, selected: d.id === ui.selected }); } catch (e) { /* keep painting others */ }
  }
  if (ui.draft) TOOLS[ui.draft.type].paint(ctx, ui.draft, m.P, { ...view, selected: true });
});
series.attachPrimitive(prim);
export const repaint = () => prim.update();

// ------------------------------------------------------------------ persistence
const saver = makeSaver((sid, json) => {
  fetch(`/api/sessions/${sid}/drawings`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(json), keepalive: true })                     // keepalive: survives a page reload
    .then((r) => { if (!r.ok) toast(`Drawings not saved (${r.status})`, '#e74c3c'); })
    .catch((e) => toast(e.message, '#e74c3c'));
}, 500);
let loadedSid = null;                                                // the session the store currently holds
store.onChange = () => {
  repaint();
  saver.schedule(loadedSid, store.toJSON());
};
export const flushDrawings = () => saver.flush();
window.addEventListener('beforeunload', () => saver.flush());
hooks.afterSession.push((s) => {
  saver.flush();                                                     // any pending edit goes to its own session
  store.load(s.session.drawings || []);
  loadedSid = s.sid;
  ui.selected = null; repaint();
});
hooks.afterBars.push(() => repaint());
chart.timeScale().subscribeVisibleLogicalRangeChange(() => repaint());

// ------------------------------------------------------------------ toolbar
function toolButton(type) {
  const b = document.createElement('button');
  b.dataset.tool = type;
  b.title = TOOLS[type].label;
  b.textContent = TOOLS[type].icon || TOOLS[type].label.split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  return b;
}

export function setTool(type) {
  ui.tool = type;
  ui.draft = null;
  document.querySelectorAll('#tools button[data-group]').forEach((b) => {
    const on = type && TOOLS[type].group === b.dataset.group;
    b.classList.toggle('on', !!on);
    if (on) { ui.lastInGroup[b.dataset.group] = type; b.textContent = toolButton(type).textContent; b.title = TOOLS[type].label; }
  });
  $('cursorBtn').classList.toggle('on', !type);
  wrap.style.cursor = type ? 'crosshair' : '';
  repaint();
}

let fly = null;
function closeFly() { if (fly) { fly.remove(); fly = null; } }
function openFly(groupBtn, group) {
  closeFly();
  fly = document.createElement('div');
  Object.assign(fly.style, { position: 'fixed', zIndex: 30, background: '#0b0d10', border: '1px solid #d4a017',
    display: 'flex', flexDirection: 'column', minWidth: '170px' });
  const r = groupBtn.getBoundingClientRect();
  fly.style.left = `${r.right + 2}px`; fly.style.top = `${r.top}px`;
  for (const [type, t] of Object.entries(TOOLS).filter(([, t]) => t.group === group)) {
    const it = document.createElement('button');
    it.textContent = t.label; it.style.textAlign = 'left'; it.style.border = '0';
    it.onclick = () => { closeFly(); setTool(type); };
    fly.appendChild(it);
  }
  document.body.appendChild(fly);
}
document.addEventListener('pointerdown', (e) => { if (fly && !fly.contains(e.target) && !e.target.dataset.group) closeFly(); });

export function buildToolbar() {
  const bar = $('tools');
  bar.innerHTML = '';
  const cur = document.createElement('button');
  cur.id = 'cursorBtn'; cur.textContent = '↖'; cur.title = 'Cursor (Esc)'; cur.className = 'on';
  cur.onclick = () => setTool(null);
  bar.appendChild(cur);
  for (const g of GROUPS) {
    if (!Object.values(TOOLS).some((t) => t.group === g.id)) continue;
    const b = document.createElement('button');
    b.dataset.group = g.id; b.textContent = g.icon; b.title = `${g.label} (click: last tool, right-click/hold: list)`;
    b.onclick = () => openFly(b, g.id);
    b.oncontextmenu = (e) => { e.preventDefault(); openFly(b, g.id); };
    bar.appendChild(b);
  }
  const sep = () => { const s = document.createElement('div'); s.style.cssText = 'height:1px;background:#1d2129;margin:4px 0'; bar.appendChild(s); };
  sep();
  const mag = document.createElement('button');
  mag.textContent = '⊙'; mag.title = 'Magnet: snap to OHLC';
  mag.onclick = () => { ui.magnet = !ui.magnet; mag.classList.toggle('on', ui.magnet); };
  bar.appendChild(mag);
  const undo = document.createElement('button'); undo.textContent = '↶'; undo.title = 'Undo (Ctrl+Z)'; undo.onclick = () => store.undo();
  const redo = document.createElement('button'); redo.textContent = '↷'; redo.title = 'Redo (Ctrl+Y)'; redo.onclick = () => store.redo();
  bar.append(undo, redo);
  const del = document.createElement('button'); del.textContent = '🗑'; del.title = 'Delete all drawings';
  del.onclick = () => { if (store.all().length && confirm(`Delete all ${store.all().length} drawings? (Ctrl+Z undoes)`)) store.clear(); };
  bar.appendChild(del);
}
buildToolbar();

// ------------------------------------------------------------------ pointer handling
function localXY(e) {
  const r = wrap.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
function paneSize() {
  const ps = chart.paneSize ? chart.paneSize(0) : null;
  return { w: ps?.width ?? wrap.clientWidth - 60, h: ps?.height ?? wrap.clientHeight - 30 };
}
function inPane(x, y) { const s = paneSize(); return x >= 0 && y >= 0 && x <= s.w && y <= s.h; }

function pointAt(m, x, y, anchorFrom, shift) {
  if (shift && anchorFrom) { const s = snapAngle(m.P(anchorFrom), { x, y }); x = s.x; y = s.y; }
  const q = m.toPt(x, y);
  if (ui.magnet && q.p !== null) {
    const i = Math.round(m.xToLogical(x));
    const bar = m.bars[Math.max(0, Math.min(m.bars.length - 1, i))];
    const tol = Math.abs(series.coordinateToPrice(y) - series.coordinateToPrice(y + 14));
    const s = snapToOHLC(bar, q.p, tol);
    if (s !== null) q.p = s;
  }
  return q;
}

function hitTest(m, x, y) {
  const box = paneSize();
  const list = store.visible(state.tf);
  // selected first, then topmost
  const order = [...list].reverse().sort((a, b) => (b.id === ui.selected) - (a.id === ui.selected));
  for (const d of order) {
    const h = TOOLS[d.type]?.hit(d, m.P, x, y, 6, { ...box, logical: m.logical, bars: m.bars, xOfLogical: m.xOfLogical });
    if (h) return { d, h };
  }
  return null;
}

export function select(id) {
  ui.selected = id;
  ui.onSelect.forEach((f) => f(id));
  repaint();
}

const FREE_MIN_PX = 2;
function finish(d, keepTool) {
  if (TOOLS[d.type].askText) {
    const txt = window.prompt('Text', d.style.text || '');
    if (txt === null) { setTool(keepTool ? ui.tool : null); return; }
    d.style.text = txt;
  }
  const added = store.add(d);
  select(added.id);
  if (!keepTool) setTool(null);
}
wrap.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const { x, y } = localXY(e);
  if (!inPane(x, y)) return;
  const m = mapper();
  if (!m.ok) return;
  ui.capturing = false;
  if (ui.tool) {
    const tool = TOOLS[ui.tool];
    ui.capturing = true;
    if (tool.anchors === 'free') {                                // brush / path handled by move/up
      if (!ui.draft) ui.draft = makeDrawing(ui.tool, [pointAt(m, x, y), pointAt(m, x, y)]);
      else if (tool.clickToAdd) ui.draft.points.push(pointAt(m, x, y));
      ui.freeDown = true;
      repaint();
    } else if (tool.place && !ui.draft) {
      finish(makeDrawing(ui.tool, tool.place(pointAt(m, x, y), { tfSec: m.tfSec })), e.shiftKey);
    } else if (!ui.draft) {
      const q = pointAt(m, x, y);
      if (tool.anchors === 1) { finish(makeDrawing(ui.tool, [q]), e.shiftKey); }
      else { ui.draft = makeDrawing(ui.tool, [q, { ...q }]); repaint(); }
    } else {
      const pts = ui.draft.points;
      const placed = pts.length;
      pts[placed - 1] = pointAt(m, x, y, placed > 1 ? pts[placed - 2] : null, e.shiftKey);   // the click itself
      if (placed >= tool.anchors) {
        const dr = ui.draft; ui.draft = null; finish(dr, e.shiftKey);
      } else { ui.draft.points.push({ ...ui.draft.points[placed - 1] }); repaint(); }
    }
    e.stopPropagation(); e.preventDefault();
    return;
  }
  const hit = hitTest(m, x, y);
  if (!hit) { if (ui.selected) select(null); return; }
  select(hit.d.id);
  if (hit.d.locked) return;
  ui.capturing = true;
  store.commit();
  const start = m.toPt(x, y);
  if (e.ctrlKey) {                                                 // Ctrl+drag clones
    const c = store.clone(hit.d.id, 0, 0);
    select(c.id);
    ui.drag = { id: c.id, kind: 'body', start, orig: JSON.parse(JSON.stringify(c.points)) };
  } else {
    ui.drag = { id: hit.d.id, kind: hit.h.kind, idx: hit.h.idx, start, orig: JSON.parse(JSON.stringify(hit.d.points)) };
  }
  wrap.setPointerCapture(e.pointerId);
  e.stopPropagation(); e.preventDefault();
}, true);
for (const ev of ['mousedown', 'touchstart']) {
  wrap.addEventListener(ev, (e) => { if (ui.capturing) { e.stopPropagation(); } }, true);
}

wrap.addEventListener('pointermove', (e) => {
  const { x, y } = localXY(e);
  const m = mapper();
  if (!m.ok) return;
  ui.mouse = m.toPt(x, y);
  if (ui.draft) {
    const tool = TOOLS[ui.draft.type];
    const pts = ui.draft.points;
    if (tool.anchors === 'free') {
      if (ui.freeDown && !tool.clickToAdd) {
        const last = m.P(pts[pts.length - 1]);
        if (Math.hypot(last.x - x, last.y - y) >= FREE_MIN_PX) pts.push(pointAt(m, x, y));
      } else pts[pts.length - 1] = pointAt(m, x, y);
    } else {
      pts[pts.length - 1] = pointAt(m, x, y, pts.length > 1 ? pts[pts.length - 2] : null, e.shiftKey);
    }
    repaint();
    return;
  }
  if (ui.drag) {
    const q = m.toPt(x, y);
    const g = ui.drag;
    let pts;
    if (g.kind === 'anchor') {
      pts = g.orig.map((o) => ({ ...o }));
      const other = g.orig.length > 1 ? g.orig[g.idx === 0 ? 1 : 0] : null;
      pts[g.idx] = pointAt(m, x, y, e.shiftKey ? other : null, e.shiftKey);
      const dt = store.get(g.id)?.type;
      if ((dt === 'long' || dt === 'short') && g.idx > 0) pts[3 - g.idx].t = pts[g.idx].t;   // SL & TP share the right edge
    } else {
      const dt = q.t - g.start.t, dp = q.p - g.start.p;
      pts = g.orig.map((o) => ({ t: o.t + dt, p: o.p + dp }));
    }
    store.update(g.id, { points: pts }, true);
    return;
  }
  if (!ui.tool && inPane(x, y)) wrap.style.cursor = hitTest(m, x, y) ? 'pointer' : '';
});

wrap.addEventListener('pointerup', (e) => {
  if (ui.draft && TOOLS[ui.draft.type].anchors === 'free' && ui.freeDown && !TOOLS[ui.draft.type].clickToAdd) {
    ui.freeDown = false;
    if (ui.draft.points.length >= 2) { const d = store.add(ui.draft); select(d.id); }
    ui.draft = null;
    if (!e.shiftKey) setTool(null);
  }
  ui.freeDown = false;
  if (ui.drag) { ui.drag = null; try { wrap.releasePointerCapture(e.pointerId); } catch (_) { /* */ } }
  ui.capturing = false;
});

wrap.addEventListener('dblclick', (e) => {
  if (ui.draft && TOOLS[ui.draft.type].clickToAdd) {             // path ends on double-click
    ui.draft.points.splice(-2, 2);
    if (ui.draft.points.length >= 2) { const d = store.add(ui.draft); select(d.id); }
    ui.draft = null; setTool(null);
    return;
  }
  const { x, y } = localXY(e);
  const m = mapper();
  const hit = m.ok && hitTest(m, x, y);
  if (hit && ui.onDblClick) ui.onDblClick(hit.d);
});

document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea, select')) return;
  if (e.key === 'Escape') { if (ui.draft || ui.tool) setTool(null); else select(null); }
  else if ((e.key === 'Delete' || e.key === 'Backspace') && ui.selected) {
    const d = store.get(ui.selected);
    if (d && !d.locked) { store.remove(d.id); select(null); }
  } else if (e.ctrlKey && e.key.toLowerCase() === 'z') { e.preventDefault(); store.undo(); }
  else if (e.ctrlKey && e.key.toLowerCase() === 'y') { e.preventDefault(); store.redo(); }
  else if (e.ctrlKey && e.key.toLowerCase() === 'd' && ui.selected) {
    e.preventDefault(); const c = store.clone(ui.selected, 0, 0); if (c) select(c.id);
  } else if (e.altKey && !e.ctrlKey) {
    const map = { t: 'trend', h: 'hline', v: 'vline', r: 'rect', f: 'fib', l: 'long', s: 'short', c: 'channel' };
    const t = map[e.key.toLowerCase()];
    if (t && TOOLS[t]) { e.preventDefault(); setTool(t); }
  }
});
