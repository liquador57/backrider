// Pure 2-D helpers for drawing tools (pixel space unless noted).

export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function distToSegment(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (!len2) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return dist(p, { x: a.x + t * dx, y: a.y + t * dy });
}

// Extend segment a-b to the box edges ({w,h}) on the chosen sides. Returns [p1, p2].
export function extendLine(a, b, box, { left = false, right = false } = {}) {
  const dx = b.x - a.x, dy = b.y - a.y;
  if (!dx && !dy) return [a, b];
  // parametric p = a + s*(b-a); find s range inside box
  const ss = [];
  if (dx) { ss.push((0 - a.x) / dx, (box.w - a.x) / dx); }
  if (dy) { ss.push((0 - a.y) / dy, (box.h - a.y) / dy); }
  const inside = ss.filter((s) => {
    const x = a.x + s * dx, y = a.y + s * dy;
    return x >= -1e-6 && x <= box.w + 1e-6 && y >= -1e-6 && y <= box.h + 1e-6;
  });
  const lo = inside.length ? Math.min(...inside) : 0, hi = inside.length ? Math.max(...inside) : 1;
  // "left"/"right" follow the a->b direction (a is the start)
  const s0 = left ? Math.min(lo, 0) : 0, s1 = right ? Math.max(hi, 1) : 1;
  const at = (s) => ({ x: a.x + s * dx, y: a.y + s * dy });
  return [at(s0), at(s1)];
}

// Price offset of c from the line a-b, in (x=logical, y=price) space.
export function channelOffset(a, b, c) {
  if (b.x === a.x) return c.y - a.y;
  return c.y - (a.y + ((b.y - a.y) * (c.x - a.x)) / (b.x - a.x));
}

export function linearFit(xs, ys) {
  const n = xs.length;
  if (n < 2) return { slope: 0, intercept: ys[0] ?? 0, sd: 0, n };
  const mx = xs.reduce((s, v) => s + v, 0) / n, my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; }
  const slope = sxx ? sxy / sxx : 0, intercept = my - slope * mx;
  const sd = Math.sqrt(ys.reduce((s, y, i) => s + (y - (intercept + slope * xs[i])) ** 2, 0) / n);
  return { slope, intercept, sd, n };
}

export function pointInPolygon(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

// Fib retracement drawn from p0 to p1: level r sits at p1 - (p1 - p0) * r (0 = end, 1 = start).
export const fibLevels = (p0, p1, ratios) => ratios.map((r) => p1 - (p1 - p0) * r);
// Trend-based extension: move a->b projected from c.
export const fibExtLevels = (a, b, c, ratios) => ratios.map((r) => c + (b - a) * r);

export const FIB_SEQ = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89];
// Fib time zones: unit = bars between the two anchors; lines at l0 + unit * FIB_SEQ[k].
export const fibTimeLogicals = (l0, l1, count = FIB_SEQ.length) => FIB_SEQ.slice(0, count).map((k) => l0 + (l1 - l0) * k);

// Pitchfork median: origin -> midpoint of b and c. kind: andrews | schiff | mschiff.
export function pitchforkMedian(a, b, c, kind = 'andrews') {
  const mid = { x: (b.x + c.x) / 2, y: (b.y + c.y) / 2 };
  let o = a;
  if (kind === 'schiff') o = { x: a.x, y: (a.y + b.y) / 2 };
  else if (kind === 'mschiff') o = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  return [o, mid];
}

// Drop points closer than minPx to the previous kept point; always keep the ends.
export function thinPath(pts, minPx) {
  if (pts.length <= 2) return pts.slice();
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) if (dist(pts[i], out[out.length - 1]) >= minPx) out.push(pts[i]);
  out.push(pts[pts.length - 1]);
  return out;
}

export function pointInEllipse(p, a, b) {
  const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2, rx = Math.abs(b.x - a.x) / 2, ry = Math.abs(b.y - a.y) / 2;
  if (!rx || !ry) return false;
  return ((p.x - cx) / rx) ** 2 + ((p.y - cy) / ry) ** 2 <= 1;
}

// Snap b around a to the nearest 45° direction (Shift while drawing).
export function snapAngle(a, b) {
  const ang = Math.atan2(b.y - a.y, b.x - a.x);
  const step = Math.PI / 4, r = dist(a, b);
  const s = Math.round(ang / step) * step;
  return { x: a.x + r * Math.cos(s), y: a.y + r * Math.sin(s) };
}
