"""Shared tiny history for replay tests: M1 bars 2014-12-29 (Mon) .. 2015-01-06 (Tue), weekend gap, two year files."""
from pathlib import Path

import numpy as np
import pandas as pd

DAYS = ["2014-12-29", "2014-12-30", "2014-12-31", "2015-01-01", "2015-01-02", "2015-01-05", "2015-01-06"]


def m1_frame() -> pd.DataFrame:
    idx = pd.DatetimeIndex(np.concatenate([pd.date_range(d, periods=1440, freq="1min") for d in DAYS]))
    rng = np.random.default_rng(7)
    close = 1200 + np.cumsum(rng.normal(0, 0.3, len(idx)))
    opn = np.r_[close[0], close[:-1]]
    wig = np.abs(rng.normal(0, 0.2, len(idx)))
    df = pd.DataFrame({"open": opn, "high": np.maximum(opn, close) + wig, "low": np.minimum(opn, close) - wig,
                       "close": close, "spread": 0.25, "volume": rng.integers(1, 20, len(idx)).astype(float)},
                      index=idx)
    return df.astype("float32")


def write_years(root: Path) -> pd.DataFrame:
    """Write m1_2014/m1_2015 parquet files under root; return the full frame (float32)."""
    root.mkdir(parents=True, exist_ok=True)
    df = m1_frame()
    for y, g in df.groupby(df.index.year):
        g.to_parquet(root / f"m1_{y}.parquet")
    return df
