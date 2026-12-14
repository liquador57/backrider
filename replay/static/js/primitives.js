// Lightweight Charts series primitives. Coordinates are recomputed from (time, price) on every paint,
// so drawings stay put when the timeframe (and so the bar grid) changes.
import { timeToLogical, logicalToTime } from './timemap.js';

// Mapper between anchors {t, p} and pixels for the chart as it is now.
export function makeMapper(chart, series, getBars, tfSec) {
  const ts = chart.timeScale();
  const bars = getBars();
  const times = bars.map((b) => b.time);
  const x0 = ts.logicalToCoordinate(0), x1 = ts.logicalToCoordinate(1);
  const ok = times.length > 0 && x0 !== null && x1 !== null && x1 !== x0;
  const spacing = ok ? x1 - x0 : 1;
  const logical = (t) => timeToLogical(times, tfSec, t);
  return {
    ok, bars, times, tfSec, logical,
    P: (q) => ({ x: ok ? x0 + logical(q.t) * spacing : -1e6, y: series.priceToCoordinate(q.p) ?? -1e6 }),
    toPt: (x, y) => ({ t: ok ? logicalToTime(times, tfSec, (x - x0) / spacing) : 0, p: series.coordinateToPrice(y) }),
    xToLogical: (x) => (x - x0) / spacing,
    xOfLogical: (l) => (ok ? x0 + l * spacing : -1e6),
  };
}

// Generic primitive: paint(ctx, size) is supplied by the owner and runs in CSS-pixel space.
export class PaintPrimitive {
  constructor(paint, zOrder = 'top') {
    this._paint = paint;
    this._z = zOrder;
    this._req = null;
    const self = this;
    this._view = {
      zOrder: () => self._z,
      renderer: () => ({
        draw(target) {
          target.useMediaCoordinateSpace(({ context, mediaSize }) => {
            context.save();
            try { self._paint(context, { w: mediaSize.width, h: mediaSize.height }); } finally { context.restore(); }
          });
        },
      }),
    };
  }
  attached({ requestUpdate }) { this._req = requestUpdate; }
  detached() { this._req = null; }
  updateAllViews() {}
  paneViews() { return [this._view]; }
  update() { if (this._req) this._req(); }
}
