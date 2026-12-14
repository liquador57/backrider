"""Import a JForex Historical Data Manager export (XAU/USD, 1 Min, Bid + Ask, UTC) into the replay store.

  .venv\\Scripts\\python.exe scripts\\import_dukascopy_csv.py ^
      "historical_data_exported\\XAUUSD_1 Min_Bid_2003.05.05_2026.11.25.csv" ^
      "historical_data_exported\\XAUUSD_1 Min_Ask_2003.05.05_2026.11.25.csv"

Bid OHLC + volume; spread = ask open - bid open (missing ask minute -> median). Rows with volume 0 are
closed-market flats and are dropped. Times UTC -> server (NY+7). Writes data/history/replay/XAUUSD/m1_<YYYY>.parquet,
replacing existing year files.
"""
import argparse
import sys
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from feeds.history import utc_to_server  # noqa: E402

OUT = ROOT / "data" / "history" / "replay" / "XAUUSD"
COLS = ["open", "high", "low", "close", "spread", "volume"]


def read_csv(path: Path) -> pd.DataFrame:
    df = pd.read_csv(path, header=0, names=["time", "open", "high", "low", "close", "volume"],
                     dtype={k: np.float32 for k in ("open", "high", "low", "close", "volume")})
    df.index = pd.to_datetime(df.pop("time"), format="%Y.%m.%d %H:%M:%S")
    df.index.name = None
    return df


def import_csv(bid_path: Path, ask_path: Path, out_dir: Path = OUT) -> dict[int, int]:
    bid, ask = read_csv(bid_path), read_csv(ask_path)
    bid = bid[bid["volume"] > 0]
    spread = (ask["open"].reindex(bid.index) - bid["open"]).clip(lower=0)
    bid = bid.assign(spread=spread.fillna(spread.median() if spread.notna().any() else 0.0))
    bid.index = utc_to_server(bid.index)
    bid = bid[~bid.index.duplicated(keep="first")].sort_index()[COLS].astype("float32")
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    rows = {}
    for y, g in bid.groupby(bid.index.year):
        p = out_dir / f"m1_{y}.parquet"
        tmp = p.with_name(p.name + ".tmp")
        g.to_parquet(tmp)
        tmp.replace(p)
        rows[int(y)] = len(g)
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("bid")
    ap.add_argument("ask")
    ap.add_argument("--out", default=str(OUT))
    a = ap.parse_args()
    for y, n in import_csv(Path(a.bid), Path(a.ask), Path(a.out)).items():
        print(f"{y}: {n} bars", flush=True)


if __name__ == "__main__":
    main()
