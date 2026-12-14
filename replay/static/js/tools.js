// Drawing tool registry. Each tool: { label, group, anchors, defaults, paint(ctx, d, P, view), hit(d, P, x, y, tol, box) }.
// P maps an anchor {t, p} to pixels {x, y}. view: { w, h, selected, bars, tfSec, logical(t), fmt(price) }.
import { dist, distToSegment, extendLine, channelOffset, linearFit, fibLevels, fibExtLevels, fibTimeLogicals,
  pitchforkMedian, thinPath, pointInEllipse, pointInPolygon } from './geometry.js';

export const BASE_STYLE = { color: '#d4a017', width: 1, dash: 'solid', fill: null, fillOpacity: 0.15,
  extendLeft: false, extendRight: false, text: '', fontSize: 12 };

let seq = 0;
export const newId = () => `d${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function makeDrawing(type, points, style = {}) {
  return { id: newId(), type, points: points.map((q) => ({ t: q.t, p: q.p })),
    style: { ...BASE_STYLE, ...(TOOLS[type]?.defaults || {}), ...style }, locked: false, hidden: false, tfs: null };
}

// ------------------------------------------------------------------ paint helpers
const DASH = { solid: [], dashed: [6, 4], dotted: [1, 3] };
export function stroke(ctx, s) {
  ctx.strokeStyle = s.color; ctx.lineWidth = s.width; ctx.setLineDash(DASH[s.dash] || []);
}
export function line(ctx, a, b) { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
export function rgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
export function label(ctx, x, y, text, color = '#d4a017', align = 'left') {
  ctx.setLineDash([]);
  ctx.font = '11px Consolas, monospace';
  const lines = String(text).split('\n');
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 8, h = lines.length * 14 + 4;
  const x0 = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
  ctx.fillStyle = 'rgba(11,13,16,0.92)'; ctx.fillRect(x0, y - h / 2, w, h);
  ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.strokeRect(x0 + 0.5, y - h / 2 + 0.5, w - 1, h - 1);
  ctx.fillStyle = '#d7dbe0';
  lines.forEach((l, i) => ctx.fillText(l, x0 + 4, y - h / 2 + 13 + i * 14));
}
export function handles(ctx, pts) {
  ctx.setLineDash([]);
  for (const q of pts) {
    ctx.fillStyle = '#050608'; ctx.fillRect(q.x - 4, q.y - 4, 8, 8);
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1; ctx.strokeRect(q.x - 3.5, q.y - 3.5, 7, 7);
  }
}
function arrowHead(ctx, a, b, size = 9) {
  const ang = Math.atan2(b.y - a.y, b.x - a.x);
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(b.x, b.y);
  ctx.lineTo(b.x - size * Math.cos(ang - 0.4), b.y - size * Math.sin(ang - 0.4));
  ctx.lineTo(b.x - size * Math.cos(ang + 0.4), b.y - size * Math.sin(ang + 0.4));
  ctx.closePath(); ctx.fillStyle = ctx.strokeStyle; ctx.fill();
}

// ------------------------------------------------------------------ hit helpers
export function hitAnchors(d, P, x, y, tol) {
  for (let i = 0; i < d.points.length; i++) if (dist(P(d.points[i]), { x, y }) <= tol) return { kind: 'anchor', idx: i };
  return null;
}
const segHit = (a, b, x, y, tol) => distToSegment({ x, y }, a, b) <= tol;

// 2-anchor line family; ext(d) -> {left,right}
function lineTool(lbl, ext, extra = {}) {
  return {
    label: lbl, group: 'lines', anchors: 2, defaults: extra.defaults || {},
    seg(d, P, box) {
      const e = ext(d);
      return extendLine(P(d.points[0]), P(d.points[1]), box, e);
    },
    paint(ctx, d, P, view) {
      const [a, b] = this.seg(d, P, view);
      stroke(ctx, d.style); line(ctx, a, b);
      if (extra.paint) extra.paint(ctx, d, P, view, a, b);
      if (view.selected) handles(ctx, d.points.map(P));
    },
    hit(d, P, x, y, tol, box) {
      const h = hitAnchors(d, P, x, y, tol);
      if (h) return h;
      const [a, b] = this.seg(d, P, box);
      return segHit(a, b, x, y, tol) ? { kind: 'body' } : null;
    },
  };
}

function fmtDur(sec) {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return [d && `${d}d`, h && `${h}h`, m && `${m}m`].filter(Boolean).join(' ') || '0m';
}

export function measureText(d, view) {
  const [p0, p1] = d.points;
  const dp = p1.p - p0.p, pct = (dp / p0.p) * 100;
  const bars = view.logical ? Math.round(view.logical(p1.t) - view.logical(p0.t)) : Math.round((p1.t - p0.t) / view.tfSec);
  return `${dp >= 0 ? '+' : ''}${dp.toFixed(2)} (${pct.toFixed(2)}%)\n${bars} bars, ${fmtDur(Math.abs(p1.t - p0.t))}`;
}

export const TOOLS = {
  trend: lineTool('Trend line', (d) => ({ left: d.style.extendLeft, right: d.style.extendRight })),
  ray: lineTool('Ray', (d) => ({ left: d.style.extendLeft, right: true })),
  extended: lineTool('Extended line', () => ({ left: true, right: true })),
  info: lineTool('Info line', () => ({}), {
    paint(ctx, d, P, view, a, b) { label(ctx, b.x + 8, b.y, measureText(d, view), d.style.color); },
  }),
  arrow: lineTool('Arrow', () => ({}), { paint(ctx, d, P, view, a, b) { arrowHead(ctx, a, b, 8 + d.style.width * 2); } }),

  hline: {
    label: 'Horizontal line', group: 'lines', anchors: 1, defaults: {},
    paint(ctx, d, P, view) {
      const a = P(d.points[0]);
      stroke(ctx, d.style); line(ctx, { x: 0, y: a.y }, { x: view.w, y: a.y });
      label(ctx, view.w - 2, a.y, view.fmt ? view.fmt(d.points[0].p) : d.points[0].p.toFixed(2), d.style.color, 'right');
      if (view.selected) handles(ctx, [a]);
    },
    hit(d, P, x, y, tol) {
      const a = P(d.points[0]);
      return hitAnchors(d, P, x, y, tol) || (Math.abs(y - a.y) <= tol ? { kind: 'body' } : null);
    },
  },
  hray: {
    label: 'Horizontal ray', group: 'lines', anchors: 1, defaults: {},
    paint(ctx, d, P, view) {
      const a = P(d.points[0]);
      stroke(ctx, d.style); line(ctx, a, { x: view.w, y: a.y });
      if (view.selected) handles(ctx, [a]);
    },
    hit(d, P, x, y, tol, box) {
      const a = P(d.points[0]);
      return hitAnchors(d, P, x, y, tol) || (segHit(a, { x: box.w, y: a.y }, x, y, tol) ? { kind: 'body' } : null);
    },
  },
  vline: {
    label: 'Vertical line', group: 'lines', anchors: 1, defaults: {},
    paint(ctx, d, P, view) {
      const a = P(d.points[0]);
      stroke(ctx, d.style); line(ctx, { x: a.x, y: 0 }, { x: a.x, y: view.h });
      if (view.selected) handles(ctx, [a]);
    },
    hit(d, P, x, y, tol) {
      const a = P(d.points[0]);
      return hitAnchors(d, P, x, y, tol) || (Math.abs(x - a.x) <= tol ? { kind: 'body' } : null);
    },
  },
  cross: {
    label: 'Cross line', group: 'lines', anchors: 1, defaults: {},
    paint(ctx, d, P, view) {
      const a = P(d.points[0]);
      stroke(ctx, d.style);
      line(ctx, { x: 0, y: a.y }, { x: view.w, y: a.y }); line(ctx, { x: a.x, y: 0 }, { x: a.x, y: view.h });
      if (view.selected) handles(ctx, [a]);
    },
    hit(d, P, x, y, tol) {
      const a = P(d.points[0]);
      return hitAnchors(d, P, x, y, tol) || (Math.abs(x - a.x) <= tol || Math.abs(y - a.y) <= tol ? { kind: 'body' } : null);
    },
  },

  channel: {
    label: 'Parallel channel', group: 'lines', anchors: 3, defaults: { fill: '#d4a017', fillOpacity: 0.08 },
    lines(d, P, view) {
      const [a, b, c] = d.points;
      const L = view.logical || ((t) => t);
      const off = c ? channelOffset({ x: L(a.t), y: a.p }, { x: L(b.t), y: b.p }, { x: L(c.t), y: c.p }) : 0;
      const a2 = { t: a.t, p: a.p + off }, b2 = { t: b.t, p: b.p + off };
      return [[P(a), P(b)], [P(a2), P(b2)]];
    },
    paint(ctx, d, P, view) {
      const [[a, b], [a2, b2]] = this.lines(d, P, view);
      if (d.style.fill && d.points.length > 2) {
        ctx.fillStyle = rgba(d.style.fill, d.style.fillOpacity);
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(b2.x, b2.y); ctx.lineTo(a2.x, a2.y);
        ctx.closePath(); ctx.fill();
      }
      stroke(ctx, d.style); line(ctx, a, b);
      if (d.points.length > 2) {
        line(ctx, a2, b2);
        ctx.setLineDash([4, 4]);
        line(ctx, { x: (a.x + a2.x) / 2, y: (a.y + a2.y) / 2 }, { x: (b.x + b2.x) / 2, y: (b.y + b2.y) / 2 });
      }
      if (view.selected) handles(ctx, d.points.map(P));
    },
    hit(d, P, x, y, tol, box) {
      const h = hitAnchors(d, P, x, y, tol);
      if (h) return h;
      const [[a, b], [a2, b2]] = this.lines(d, P, box);
      return segHit(a, b, x, y, tol) || segHit(a2, b2, x, y, tol) ? { kind: 'body' } : null;
    },
  },

  regression: {
    label: 'Regression trend', group: 'lines', anchors: 2, defaults: { color: '#4aa3ff' },
    fit(d, view) {
      const [t0, t1] = [Math.min(d.points[0].t, d.points[1].t), Math.max(d.points[0].t, d.points[1].t)];
      const bars = view.bars || [];
      const idx = [];
      bars.forEach((b, i) => { if (b.time >= t0 && b.time <= t1) idx.push(i); });
      const f = linearFit(idx, idx.map((i) => bars[i].close));
      return { ...f, i0: idx[0], i1: idx[idx.length - 1] };
    },
    lines(d, P, view) {
      const f = this.fit(d, view);
      if (f.n < 2) return null;
      const bars = view.bars;
      const at = (i, k) => P({ t: bars[i].time, p: f.intercept + f.slope * i + k * 2 * f.sd });
      return [-1, 0, 1].map((k) => [at(f.i0, k), at(f.i1, k)]);
    },
    paint(ctx, d, P, view) {
      const ls = this.lines(d, P, view);
      if (!ls) { stroke(ctx, d.style); line(ctx, P(d.points[0]), P(d.points[1])); return; }
      ls.forEach(([a, b], k) => { stroke(ctx, { ...d.style, dash: k === 1 ? 'solid' : 'dashed' }); line(ctx, a, b); });
      if (view.selected) handles(ctx, d.points.map(P));
    },
    hit(d, P, x, y, tol, box) {
      const h = hitAnchors(d, P, x, y, tol);
      if (h) return h;
      const ls = this.lines(d, P, box) || [[P(d.points[0]), P(d.points[1])]];
      return ls.some(([a, b]) => segHit(a, b, x, y, tol)) ? { kind: 'body' } : null;
    },
  },
};

// ------------------------------------------------------------------ shapes
const corners = (a, b) => [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
function polyTool(lbl, anchors, polyOf, group = 'shapes') {
  return {
    label: lbl, group, anchors, defaults: { fill: '#d4a017', fillOpacity: 0.12 },
    paint(ctx, d, P, view) {
      const poly = polyOf(d.points.map(P));
      ctx.beginPath(); poly.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y))); ctx.closePath();
      if (d.style.fill) { ctx.fillStyle = rgba(d.style.fill, d.style.fillOpacity); ctx.fill(); }
      stroke(ctx, d.style); ctx.stroke();
      if (d.style.text) label(ctx, poly[0].x + 4, poly[0].y + 10, d.style.text, d.style.color);
      if (view.selected) handles(ctx, d.points.map(P));
    },
    hit(d, P, x, y, tol) {
      const h = hitAnchors(d, P, x, y, tol);
      if (h) return h;
      const poly = polyOf(d.points.map(P));
      if (pointInPolygon({ x, y }, poly)) return { kind: 'body' };
      return poly.some((q, i) => segHit(q, poly[(i + 1) % poly.length], x, y, tol)) ? { kind: 'body' } : null;
    },
  };
}
function rotRect([a, b, c]) {
  if (!c) return [a, b, b, a];
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len;
  const w = (c.x - a.x) * nx + (c.y - a.y) * ny;
  return [a, b, { x: b.x + nx * w, y: b.y + ny * w }, { x: a.x + nx * w, y: a.y + ny * w }];
}
function freeTool(lbl, opts = {}) {
  return {
    label: lbl, group: 'shapes', anchors: 'free', clickToAdd: !!opts.clickToAdd, defaults: opts.defaults || {},
    paint(ctx, d, P, view) {
      const pts = opts.clickToAdd ? d.points.map(P) : thinPath(d.points.map(P), 1);
      stroke(ctx, d.style);
      if (opts.alpha) { ctx.strokeStyle = rgba(d.style.color, opts.alpha); ctx.lineCap = 'round'; ctx.lineJoin = 'round'; }
      ctx.beginPath(); pts.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y))); ctx.stroke();
      if (view.selected) handles(ctx, opts.clickToAdd ? pts : [pts[0], pts[pts.length - 1]]);
    },
    hit(d, P, x, y, tol) {
      const pts = d.points.map(P);
      if (opts.clickToAdd) { const h = hitAnchors(d, P, x, y, tol); if (h) return h; }
      const t = tol + (d.style.width || 1) / 2;
      for (let i = 1; i < pts.length; i++) if (segHit(pts[i - 1], pts[i], x, y, t)) return { kind: 'body' };
      return null;
    },
  };
}

// ------------------------------------------------------------------ fib & pitchfork
const FIB_RET = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.272, 1.618];
const FIB_EXT = [0, 0.618, 1, 1.272, 1.618, 2, 2.618];
const FIB_COLORS = ['#7d8590', '#e74c3c', '#e67e22', '#2ecc71', '#d4a017', '#4aa3ff', '#7d8590', '#9b59b6', '#e74c3c'];
const levelsDefault = (rs) => rs.map((r, i) => ({ r, on: true, color: FIB_COLORS[i % FIB_COLORS.length] }));

function paintLevels(ctx, d, P, view, prices, x0, x1) {
  const lv = d.style.levels.filter((l) => l.on);
  const xs = [Math.min(x0, x1), d.style.extendRight ? view.w : Math.max(x0, x1)];
  prices.forEach((price, i) => {
    const l = lv[i]; const y = P({ t: d.points[0].t, p: price }).y;
    stroke(ctx, { ...d.style, color: l.color }); line(ctx, { x: xs[0], y }, { x: xs[1], y });
    ctx.setLineDash([]); ctx.font = '11px Consolas, monospace'; ctx.fillStyle = l.color;
    ctx.fillText(`${l.r} (${price.toFixed(2)})`, xs[0] + 3, y - 3);
  });
}
const fibHitPrices = (d, P, x, y, tol, prices, x0, x1) =>
  prices.some((p) => { const yy = P({ t: d.points[0].t, p }).y; return Math.abs(yy - y) <= tol && x >= Math.min(x0, x1) - tol && x <= Math.max(x0, x1) + tol; });

function pitchTool(lbl, kind) {
  return {
    label: lbl, group: 'pitchfork', anchors: 3, defaults: { color: '#4aa3ff' },
    lines(d, P, box) {
      const [a, b, c] = d.points.map(P);
      if (!c) return [[a, b]];
      const [o, mid] = pitchforkMedian(a, b, c, kind);
      const dx = mid.x - o.x, dy = mid.y - o.y;
      const ext = (p) => extendLine(p, { x: p.x + dx, y: p.y + dy }, box, { right: true });
      return [ext(o), ext(b), ext(c), [b, c]];
    },
    paint(ctx, d, P, view) {
      const ls = this.lines(d, P, view);
      ls.forEach(([p, q], i) => { stroke(ctx, { ...d.style, dash: i === 3 ? 'dashed' : d.style.dash }); line(ctx, p, q); });
      if (view.selected) handles(ctx, d.points.map(P));
    },
    hit(d, P, x, y, tol, box) {
      return hitAnchors(d, P, x, y, tol) || (this.lines(d, P, box).some(([p, q]) => segHit(p, q, x, y, tol)) ? { kind: 'body' } : null);
    },
  };
}

// ------------------------------------------------------------------ measure & text
function measureTool(lbl, mode) {
  return {
    label: lbl, group: 'measure', anchors: 2, defaults: { color: '#4aa3ff', fill: '#4aa3ff', fillOpacity: 0.12 },
    paint(ctx, d, P, view) {
      const [a, b] = d.points.map(P);
      const up = d.points[1].p >= d.points[0].p;
      const col = mode === 'date' ? d.style.color : up ? '#2ecc71' : '#e74c3c';
      ctx.fillStyle = rgba(col, d.style.fillOpacity);
      ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      stroke(ctx, { ...d.style, color: col });
      if (mode !== 'date') line(ctx, { x: (a.x + b.x) / 2, y: a.y }, { x: (a.x + b.x) / 2, y: b.y });
      if (mode !== 'price') line(ctx, { x: a.x, y: (a.y + b.y) / 2 }, { x: b.x, y: (a.y + b.y) / 2 });
      const txt = measureText(d, view).split('\n');
      const t = mode === 'price' ? txt[0] : mode === 'date' ? txt[1] : txt.join('\n');
      label(ctx, (a.x + b.x) / 2, Math.max(a.y, b.y) + 20, t, col, 'center');
      if (view.selected) handles(ctx, [a, b]);
    },
    hit(d, P, x, y, tol) {
      const [a, b] = d.points.map(P);
      return hitAnchors(d, P, x, y, tol) ||
        (x >= Math.min(a.x, b.x) && x <= Math.max(a.x, b.x) && y >= Math.min(a.y, b.y) && y <= Math.max(a.y, b.y) ? { kind: 'body' } : null);
    },
  };
}
function boxHit(cx, cy, w, h, x, y) { return Math.abs(x - cx) <= w / 2 && Math.abs(y - cy) <= h / 2; }
function marker(lbl, up) {
  return {
    label: lbl, group: 'text', anchors: 1, defaults: { color: up ? '#2ecc71' : '#e74c3c' },
    paint(ctx, d, P, view) {
      const a = P(d.points[0]); const s = 7 + d.style.width * 2, k = up ? 1 : -1;
      ctx.setLineDash([]); ctx.fillStyle = d.style.color;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(a.x - s, a.y + k * s * 1.4); ctx.lineTo(a.x + s, a.y + k * s * 1.4); ctx.closePath(); ctx.fill();
      if (d.style.text) label(ctx, a.x, a.y + k * (s * 1.4 + 12), d.style.text, d.style.color, 'center');
      if (view.selected) handles(ctx, [a]);
    },
    hit(d, P, x, y, tol) { const a = P(d.points[0]); return boxHit(a.x, a.y + (up ? 8 : -8), 22, 22, x, y) ? { kind: 'body' } : null; },
  };
}
function textBox(ctx, d, a, view, opts = {}) {
  const txt = d.style.text || 'Text';
  ctx.setLineDash([]);
  ctx.font = `${d.style.fontSize || 12}px system-ui, sans-serif`;
  const lines = txt.split('\n');
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 10, lh = (d.style.fontSize || 12) + 4, h = lines.length * lh + 6;
  if (opts.box) { ctx.fillStyle = 'rgba(16,19,24,0.95)'; ctx.fillRect(a.x, a.y - h, w, h); ctx.strokeStyle = d.style.color; ctx.lineWidth = 1; ctx.strokeRect(a.x + 0.5, a.y - h + 0.5, w - 1, h - 1); }
  ctx.fillStyle = opts.box ? '#d7dbe0' : d.style.color;
  lines.forEach((l, i) => ctx.fillText(l, a.x + 5, a.y - h + lh * (i + 1)));
  return { x: a.x, y: a.y - h, w, h };
}

Object.assign(TOOLS, {
  rect: polyTool('Rectangle', 2, ([a, b]) => corners(a, b)),
  rotrect: polyTool('Rotated rectangle', 3, rotRect),
  ellipse: {
    label: 'Ellipse', group: 'shapes', anchors: 2, defaults: { fill: '#d4a017', fillOpacity: 0.12 },
    paint(ctx, d, P, view) {
      const [a, b] = d.points.map(P);
      ctx.beginPath();
      ctx.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2, 0, 0, Math.PI * 2);
      if (d.style.fill) { ctx.fillStyle = rgba(d.style.fill, d.style.fillOpacity); ctx.fill(); }
      stroke(ctx, d.style); ctx.stroke();
      if (view.selected) handles(ctx, [a, b]);
    },
    hit(d, P, x, y, tol) {
      const [a, b] = d.points.map(P);
      return hitAnchors(d, P, x, y, tol) || (pointInEllipse({ x, y }, a, b) ? { kind: 'body' } : null);
    },
  },
  triangle: polyTool('Triangle', 3, (pts) => pts),
  path: freeTool('Path (double-click ends)', { clickToAdd: true }),
  brush: freeTool('Brush'),
  highlighter: freeTool('Highlighter', { alpha: 0.35, defaults: { width: 12, color: '#f1c40f' } }),

  fib: {
    label: 'Fib retracement', group: 'fib', anchors: 2, defaults: { levels: levelsDefault(FIB_RET) },
    prices(d) { const [a, b] = d.points; return fibLevels(a.p, b.p, d.style.levels.filter((l) => l.on).map((l) => l.r)); },
    paint(ctx, d, P, view) {
      const [a, b] = d.points.map(P);
      stroke(ctx, { ...d.style, dash: 'dotted' }); line(ctx, a, b);
      paintLevels(ctx, d, P, view, this.prices(d), a.x, b.x);
      if (view.selected) handles(ctx, [a, b]);
    },
    hit(d, P, x, y, tol) {
      const [a, b] = d.points.map(P);
      return hitAnchors(d, P, x, y, tol) || (fibHitPrices(d, P, x, y, tol, this.prices(d), a.x, b.x) ? { kind: 'body' } : null);
    },
  },
  fibext: {
    label: 'Trend-based fib extension', group: 'fib', anchors: 3, defaults: { levels: levelsDefault(FIB_EXT) },
    prices(d) {
      const [a, b, c] = d.points;
      return c ? fibExtLevels(a.p, b.p, c.p, d.style.levels.filter((l) => l.on).map((l) => l.r)) : [];
    },
    paint(ctx, d, P, view) {
      const pts = d.points.map(P);
      stroke(ctx, { ...d.style, dash: 'dotted' }); for (let i = 1; i < pts.length; i++) line(ctx, pts[i - 1], pts[i]);
      if (pts[2]) paintLevels(ctx, d, P, view, this.prices(d), pts[2].x, pts[2].x + Math.abs(pts[1].x - pts[0].x));
      if (view.selected) handles(ctx, pts);
    },
    hit(d, P, x, y, tol) {
      const pts = d.points.map(P);
      if (hitAnchors(d, P, x, y, tol)) return hitAnchors(d, P, x, y, tol);
      return pts[2] && fibHitPrices(d, P, x, y, tol, this.prices(d), pts[2].x, pts[2].x + Math.abs(pts[1].x - pts[0].x)) ? { kind: 'body' } : null;
    },
  },
  fibchannel: {
    label: 'Fib channel', group: 'fib', anchors: 3, defaults: { levels: levelsDefault([0, 0.618, 1, 1.618, 2.618]) },
    lines(d, P, view) {
      const [a, b, c] = d.points;
      if (!c) return [[P(a), P(b)]];
      const L = view.logical || ((t) => t);
      const off = channelOffset({ x: L(a.t), y: a.p }, { x: L(b.t), y: b.p }, { x: L(c.t), y: c.p });
      return d.style.levels.filter((l) => l.on).map((l) => [P({ t: a.t, p: a.p + off * l.r }), P({ t: b.t, p: b.p + off * l.r }), l.color]);
    },
    paint(ctx, d, P, view) {
      for (const [p, q, col] of this.lines(d, P, view)) {
        const [e0, e1] = extendLine(p, q, view, { right: true });
        stroke(ctx, { ...d.style, color: col || d.style.color }); line(ctx, e0, e1);
      }
      if (view.selected) handles(ctx, d.points.map(P));
    },
    hit(d, P, x, y, tol, box) {
      return hitAnchors(d, P, x, y, tol) || (this.lines(d, P, box).some(([p, q]) => segHit(...extendLine(p, q, box, { right: true }), x, y, tol)) ? { kind: 'body' } : null);
    },
  },
  fibtime: {
    label: 'Fib time zones', group: 'fib', anchors: 2, defaults: { color: '#9b59b6' },
    xs(d, P, view) {
      if (!view.logical || !view.xOfLogical) return d.points.map((q) => P(q).x);
      return fibTimeLogicals(view.logical(d.points[0].t), view.logical(d.points[1].t)).map(view.xOfLogical);
    },
    paint(ctx, d, P, view) {
      stroke(ctx, d.style);
      this.xs(d, P, view).forEach((x, i) => { line(ctx, { x, y: 0 }, { x, y: view.h }); ctx.fillStyle = d.style.color; ctx.fillText(String([0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89][i]), x + 3, 12); });
      if (view.selected) handles(ctx, d.points.map(P));
    },
    hit(d, P, x, y, tol, box) {
      return hitAnchors(d, P, x, y, tol) || (this.xs(d, P, box).some((xx) => Math.abs(xx - x) <= tol) ? { kind: 'body' } : null);
    },
  },

  pitchfork: pitchTool('Pitchfork', 'andrews'),
  schiff: pitchTool('Schiff pitchfork', 'schiff'),
  mschiff: pitchTool('Modified Schiff pitchfork', 'mschiff'),

  pricerange: measureTool('Price range', 'price'),
  daterange: measureTool('Date range', 'date'),
  datepricerange: measureTool('Date & price range', 'both'),

  text: {
    label: 'Text', group: 'text', anchors: 1, askText: true, defaults: { color: '#d7dbe0', fontSize: 14 },
    paint(ctx, d, P, view) { const r = textBox(ctx, d, P(d.points[0]), view); if (view.selected) { handles(ctx, [P(d.points[0])]); ctx.strokeStyle = '#d4a017'; ctx.strokeRect(r.x, r.y, r.w, r.h); } },
    hit(d, P, x, y) { const a = P(d.points[0]); return x >= a.x && x <= a.x + 160 && y <= a.y + 4 && y >= a.y - 24 ? { kind: 'body' } : null; },
  },
  note: {
    label: 'Note', group: 'text', anchors: 1, askText: true, defaults: { color: '#d4a017' },
    paint(ctx, d, P, view) {
      const a = P(d.points[0]);
      ctx.setLineDash([]); ctx.fillStyle = d.style.color; ctx.fillRect(a.x - 5, a.y - 5, 10, 10);
      if (view.selected || d.style.text.length < 24) textBox(ctx, d, { x: a.x + 8, y: a.y - 6 }, view, { box: true });
      if (view.selected) handles(ctx, [a]);
    },
    hit(d, P, x, y) { const a = P(d.points[0]); return boxHit(a.x, a.y, 14, 14, x, y) || (x >= a.x + 8 && x <= a.x + 200 && y <= a.y && y >= a.y - 30) ? { kind: 'body' } : null; },
  },
  callout: {
    label: 'Callout', group: 'text', anchors: 2, askText: true, defaults: { color: '#d4a017' },
    paint(ctx, d, P, view) {
      const [a, b] = d.points.map(P);
      stroke(ctx, d.style); line(ctx, a, b);
      textBox(ctx, d, { x: b.x, y: b.y + 8 }, view, { box: true });
      if (view.selected) handles(ctx, [a, b]);
    },
    hit(d, P, x, y, tol) {
      const [a, b] = d.points.map(P);
      return hitAnchors(d, P, x, y, tol) || (segHit(a, b, x, y, tol) || (x >= b.x && x <= b.x + 200 && y <= b.y + 8 && y >= b.y - 30) ? { kind: 'body' } : null);
    },
  },
  pricelabel: {
    label: 'Price label', group: 'text', anchors: 1, defaults: {},
    paint(ctx, d, P, view) { const a = P(d.points[0]); label(ctx, a.x + 6, a.y, (view.fmt || ((p) => p.toFixed(2)))(d.points[0].p), d.style.color); stroke(ctx, d.style); line(ctx, a, { x: a.x + 6, y: a.y }); if (view.selected) handles(ctx, [a]); },
    hit(d, P, x, y) { const a = P(d.points[0]); return x >= a.x - 4 && x <= a.x + 80 && Math.abs(y - a.y) <= 9 ? { kind: 'body' } : null; },
  },
  arrowup: marker('Arrow up', true),
  arrowdown: marker('Arrow down', false),
});

// ------------------------------------------------------------------ position tools
// XAUUSD: 100 oz per lot, $0.01 tick worth $1 per lot -> $100 per $1 move per lot; lots step 0.01.
export function sizeLots(balance, riskPct, entry, sl) {
  const lossPerLot = Math.abs(entry - sl) * 100;
  if (!(lossPerLot > 0)) return 0;
  const steps = Math.floor((balance * riskPct) / 100 / lossPerLot / 0.01 + 1e-9);
  const lots = Math.round(steps) / 100;
  return lots < 0.01 ? 0 : Math.min(lots, 50);
}

export function positionStats(d, { balance = 10000, riskPct = 1 } = {}) {
  const [e, s, t] = d.points.map((q) => q.p);
  const risk = Math.abs(e - s), reward = Math.abs(t - e);
  return {
    side: d.type === 'long' ? 'buy' : 'sell', entry: e, sl: s, tp: t,
    rr: risk ? Math.round((reward / risk) * 100) / 100 : 0,
    lots: sizeLots(balance, riskPct, e, s), riskUsd: (balance * riskPct) / 100,
    slPct: (risk / e) * 100, tpPct: (reward / e) * 100,
  };
}

// Order for the trade ticket: entry vs last price picks limit / stop; within half a cent = market.
export function orderPayload(d, lastPrice, riskPct) {
  const st = positionStats(d);
  const buy = st.side === 'buy';
  let type = 'market';
  if (Math.abs(st.entry - lastPrice) >= 0.005) type = (buy ? st.entry < lastPrice : st.entry > lastPrice) ? 'limit' : 'stop';
  return { side: st.side, type, price: type === 'market' ? null : st.entry, sl: st.sl,
    tps: [{ price: st.tp, pct: 100 }], risk_pct: riskPct };
}

export const applyTemplate = (d, tpl) => ({ ...d, style: { ...d.style, ...JSON.parse(JSON.stringify(tpl.style)) } });

function positionTool(lbl, long) {
  const sign = long ? 1 : -1;
  return {
    label: lbl, group: 'position', anchors: 3, defaults: { color: '#7d8590' },
    place(q, view) {
      const k = Math.max(q.p * 0.0025, 0.5);
      const t1 = q.t + 30 * (view.tfSec || 60);
      return [{ t: q.t, p: q.p }, { t: t1, p: q.p - sign * k }, { t: t1, p: q.p + sign * 2 * k }];
    },
    box(d, P) {
      const [e, s, t] = d.points;
      const x0 = P(e).x, x1 = P({ t: Math.max(s.t, t.t), p: e.p }).x;
      return { x0: Math.min(x0, x1), x1: Math.max(x0, x1), ye: P(e).y, ys: P({ t: e.t, p: s.p }).y, yt: P({ t: e.t, p: t.p }).y };
    },
    paint(ctx, d, P, view) {
      const b = this.box(d, P);
      const w = b.x1 - b.x0;
      ctx.fillStyle = 'rgba(46,204,113,0.18)'; ctx.fillRect(b.x0, Math.min(b.ye, b.yt), w, Math.abs(b.yt - b.ye));
      ctx.fillStyle = 'rgba(231,76,60,0.18)'; ctx.fillRect(b.x0, Math.min(b.ye, b.ys), w, Math.abs(b.ys - b.ye));
      stroke(ctx, { ...d.style, color: '#d7dbe0' }); line(ctx, { x: b.x0, y: b.ye }, { x: b.x1, y: b.ye });
      stroke(ctx, { ...d.style, color: '#2ecc71' }); line(ctx, { x: b.x0, y: b.yt }, { x: b.x1, y: b.yt });
      stroke(ctx, { ...d.style, color: '#e74c3c' }); line(ctx, { x: b.x0, y: b.ys }, { x: b.x1, y: b.ys });
      const st = positionStats(d, view.account || {});
      label(ctx, b.x0 + 2, b.yt + (long ? -12 : 12), `TP ${st.tp.toFixed(2)}  +${st.tpPct.toFixed(2)}%  RR ${st.rr}`, '#2ecc71');
      label(ctx, b.x0 + 2, b.ys + (long ? 12 : -12), `SL ${st.sl.toFixed(2)}  -${st.slPct.toFixed(2)}%  ${st.lots} lots  $${st.riskUsd.toFixed(0)}`, '#e74c3c');
      if (view.selected) handles(ctx, [{ x: b.x0, y: b.ye }, { x: b.x1, y: b.ys }, { x: b.x1, y: b.yt }]);
    },
    hit(d, P, x, y, tol) {
      const b = this.box(d, P);
      const hs = [{ x: b.x0, y: b.ye }, { x: b.x1, y: b.ys }, { x: b.x1, y: b.yt }];
      for (let i = 0; i < 3; i++) if (dist(hs[i], { x, y }) <= tol) return { kind: 'anchor', idx: i };
      const top = Math.min(b.ys, b.yt), bot = Math.max(b.ys, b.yt);
      return x >= b.x0 && x <= b.x1 && y >= top && y <= bot ? { kind: 'body' } : null;
    },
  };
}
TOOLS.long = positionTool('Long position', true);
TOOLS.short = positionTool('Short position', false);

export const GROUPS = [
  { id: 'position', label: 'POSITION', icon: '⇅' },
  { id: 'lines', label: 'LINES', icon: '╱' },
  { id: 'fib', label: 'FIB', icon: 'φ' },
  { id: 'pitchfork', label: 'PITCHFORK', icon: 'Ψ' },
  { id: 'shapes', label: 'SHAPES', icon: '▭' },
  { id: 'measure', label: 'MEASURE', icon: '↕' },
  { id: 'text', label: 'TEXT & MARKERS', icon: 'T' },
];
