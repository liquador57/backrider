// Time <-> chart logical index. Drawings keep (time, price) anchors; this places them on any timeframe.
// times: ascending bar open times (seconds) of the bars on the chart; tfSec: bar length of that timeframe.

function lastLE(times, t) {           // index of last bar with time <= t, or -1
  let lo = 0, hi = times.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

export function timeToLogical(times, tfSec, t) {
  const n = times.length;
  if (!n) return null;
  if (t < times[0]) return (t - times[0]) / tfSec;
  const i = lastLE(times, t);
  if (i === n - 1) return i + (t - times[i]) / tfSec;
  return i + Math.min((t - times[i]) / tfSec, 1 - 1e-6);   // a gap after bar i clamps to its end
}

export function logicalToTime(times, tfSec, logical) {
  const n = times.length;
  if (!n) return null;
  let t;
  if (logical < 0) t = times[0] + logical * tfSec;
  else if (logical >= n - 1) t = times[n - 1] + (logical - (n - 1)) * tfSec;
  else {
    const i = Math.floor(logical);
    t = times[i] + (logical - i) * tfSec;
  }
  return Math.round(t / 60) * 60;
}

export function snapToOHLC(bar, price, tolPrice) {
  if (!bar) return null;
  let best = null, bestD = Infinity;
  for (const v of [bar.open, bar.high, bar.low, bar.close]) {
    const d = Math.abs(v - price);
    if (d < bestD) { bestD = d; best = v; }
  }
  return bestD <= tolPrice ? best : null;
}
