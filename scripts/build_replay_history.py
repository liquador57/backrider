"""Deep XAUUSD M1 history for the replay app: Dukascopy bid + ask + tick volume, one parquet per server year.

  .venv\\Scripts\\python.exe scripts\\build_replay_history.py --to 2026-11-23
  .venv\\Scripts\\python.exe scripts\\build_replay_history.py --from-year 2003 --to 2026-11-23 --workers 2

Raw daily files are cached in data/history/dukascopy/raw/<YYYY>/ (shared with download_dukascopy.py, resumable).
Output: data/history/replay/XAUUSD/m1_<YYYY>.parquet, naive server-time index (NY+7),
columns open high low close spread volume, float32.
"""
import argparse
import sys
import time
import urllib.error
import urllib.request
from datetime import date, timedelta
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))
from feeds.history import SCALE, decode_day, utc_to_server  # noqa: E402

RAW = ROOT / "data" / "history" / "dukascopy" / "raw"
OUT = ROOT / "data" / "history" / "replay" / "XAUUSD"
COLS = ["open", "high", "low", "close", "spread", "volume"]
PROBE_MONTHS = (1, 4, 7, 10)


def _probe_dukascopy(year: int, month: int, symbol: str = "XAUUSD") -> bool:
    """True if Dukascopy has a non-empty BID file on one weekday near the middle of that month."""
    d = date(year, month, 10)
    while d.weekday() >= 5:
        d += timedelta(days=1)
    url = (f"https://datafeed.dukascopy.com/datafeed/{symbol}/{d.year}/{d.month - 1:02d}/{d.day:02d}/"
           "BID_candles_min_1.bi5")
    for attempt in range(5):
        time.sleep(1.0 + 4 * attempt)                 # polite; Dukascopy resets fast clients
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=60) as r:
                return len(r.read()) > 0
        except urllib.error.HTTPError:
            return False
        except OSError:                               # reset / timeout: back off and retry
            continue
    raise RuntimeError(f"probe failed after retries: {url}")


def first_available_year(probe=_probe_dukascopy, start: int = 2000, end: int | None = None) -> int:
    """First year (from `start`) where any probe month has data."""
    end = end or date.today().year
    for y in range(start, end + 1):
        if any(probe(y, m) for m in PROBE_MONTHS):
            return y
    raise RuntimeError(f"no data found {start}..{end}")


def build_years(raw_dir: Path, out_dir: Path, years: list[int], symbol: str = "XAUUSD") -> dict[int, int]:
    """Write m1_<YYYY>.parquet per server year from cached raw days; returns rows per year."""
    scale = SCALE.get(symbol, 1000.0)
    out_dir.mkdir(parents=True, exist_ok=True)
    rows = {}
    for y in years:
        # server year Y spans UTC from ~Dec 31 of Y-1 to ~Dec 31 of Y (server = NY+7)
        files = [p for yy in (y - 1, y) for p in sorted((Path(raw_dir) / str(yy)).glob("*_BID.bi5"))
                 if pd.Timestamp(p.name.split("_")[0]) >= pd.Timestamp(f"{y - 1}-12-30")]
        parts = [d for d in (decode_day(p, scale, keep_volume=True) for p in files) if not d.empty]
        if not parts:
            continue
        df = pd.concat(parts).sort_index()
        df.index = utc_to_server(df.index)
        df = df[~df.index.duplicated(keep="first")]
        df = df[df.index.year == y][COLS].astype("float32")
        if df.empty:
            continue
        tmp = out_dir / f"m1_{y}.parquet.tmp"
        df.to_parquet(tmp)
        tmp.replace(out_dir / f"m1_{y}.parquet")
        rows[y] = len(df)
    return rows


def seed_from_frame(df: pd.DataFrame, out_dir: Path) -> dict[int, int]:
    """Interim years from another server-time M1 frame (e.g. HFM MT5): written only where no year file exists.
    Missing volume becomes 0. Dukascopy builds (build_years) overwrite these later."""
    out_dir.mkdir(parents=True, exist_ok=True)
    df = df.copy()
    if "volume" not in df:
        df["volume"] = 0.0
    rows = {}
    for y, g in df.groupby(df.index.year):
        p = out_dir / f"m1_{y}.parquet"
        if p.exists():
            continue
        tmp = p.with_name(p.name + ".tmp")
        g[COLS].astype("float32").to_parquet(tmp)
        tmp.replace(p)
        rows[int(y)] = len(g)
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--from-year", type=int, default=None, help="default: probe Dukascopy for the first year")
    ap.add_argument("--to", dest="end", default=str(date.today() - timedelta(days=1)))
    ap.add_argument("--workers", type=int, default=2)
    ap.add_argument("--delay", type=float, default=0.5)
    ap.add_argument("--skip-download", action="store_true")
    ap.add_argument("--seed-mt5", action="store_true",
                    help="first fill missing years from data/history/mt5/XAUUSD_M1.parquet (HFM, no volume)")
    a = ap.parse_args()
    end = date.fromisoformat(a.end)
    if a.seed_mt5:
        src = ROOT / "data" / "history" / "mt5" / "XAUUSD_M1.parquet"
        for y, n in seed_from_frame(pd.read_parquet(src), OUT).items():
            print(f"seeded {y} from HFM: {n} bars", flush=True)
    first = a.from_year or first_available_year()
    print(f"history {first} .. {end}", flush=True)
    import download_dukascopy as dd
    dd.DELAY = a.delay
    for y in range(end.year, first - 1, -1):          # newest first; each year usable as soon as it is built
        if not a.skip_download:
            s = dd.download("XAUUSD", max(date(y, 1, 1) - timedelta(days=1), date(first, 1, 1)),
                            min(date(y, 12, 31), end), RAW, a.workers)
            print(f"download {y}: {s}", flush=True)
            if s.get("failed"):
                print(f"  {y}: some days failed; not rebuilding this year (rerun later)", flush=True)
                continue
        for yy, n in build_years(RAW, OUT, [y]).items():
            print(f"built {yy}: {n} bars", flush=True)
    size = sum(p.stat().st_size for p in OUT.glob("m1_*.parquet")) / 1e6
    print(f"done: {len(list(OUT.glob('m1_*.parquet')))} year files, {size:.0f} MB in {OUT}")


if __name__ == "__main__":
    main()
