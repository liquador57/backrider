"""JForex Historical Data Manager CSV export -> per-server-year replay files."""
import importlib.util
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location("import_dukascopy_csv", ROOT / "scripts" / "import_dukascopy_csv.py")
imp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(imp)

HEADER = "Time (UTC),Open,High,Low,Close,Volume \n"     # JForex writes a trailing space


def _csv(path: Path, rows):
    path.write_text(HEADER + "".join(f"{t},{o},{h},{l},{c},{v}\n" for t, o, h, l, c, v in rows))
    return path


def test_reads_jforex_format(tmp_path):
    p = _csv(tmp_path / "b.csv", [("2015.03.03 10:00:00", 1200.1, 1200.5, 1199.9, 1200.2, 0.01)])
    df = imp.read_csv(p)
    assert list(df.columns) == ["open", "high", "low", "close", "volume"]
    assert df.index[0] == pd.Timestamp("2015-03-03 10:00")
    assert df["high"].iloc[0] == np.float32(1200.5)


def test_flats_dropped_spread_from_ask_and_server_time(tmp_path):
    bid = _csv(tmp_path / "b.csv", [("2015.03.03 10:00:00", 1200.0, 1201, 1199, 1200.5, 0.02),
                                    ("2015.03.03 10:01:00", 1200.5, 1200.5, 1200.5, 1200.5, 0)])    # flat
    ask = _csv(tmp_path / "a.csv", [("2015.03.03 10:00:00", 1200.4, 1201.4, 1199.4, 1200.9, 0.02),
                                    ("2015.03.03 10:01:00", 1200.9, 1200.9, 1200.9, 1200.9, 0)])
    rows = imp.import_csv(bid, ask, tmp_path / "out")
    df = pd.read_parquet(tmp_path / "out" / "m1_2015.parquet")
    assert rows == {2015: 1}
    # 2015-03-03 10:00 UTC = 05:00 NY (EST) = 12:00 server (NY+7)
    assert list(df.index) == [pd.Timestamp("2015-03-03 12:00")]
    assert list(df.columns) == ["open", "high", "low", "close", "spread", "volume"]
    assert all(str(t) == "float32" for t in df.dtypes)
    assert np.isclose(df["spread"].iloc[0], 0.4, atol=1e-3)
    assert np.isclose(df["volume"].iloc[0], 0.02)


def test_splits_by_server_year_and_overwrites(tmp_path):
    out = tmp_path / "out"
    out.mkdir()
    (out / "m1_2014.parquet").write_bytes(b"old")
    # 2014-12-31 21:59 UTC = 16:59 NY = 23:59 server; 22:00 UTC = 00:00 server Jan 1
    rows_b = [("2014.12.31 21:59:00", 1200, 1201, 1199, 1200, 0.1), ("2014.12.31 22:00:00", 1200, 1201, 1199, 1200, 0.1)]
    rows_a = [(t, o + 0.3, h + 0.3, l + 0.3, c + 0.3, v) for t, o, h, l, c, v in rows_b]
    rows = imp.import_csv(_csv(tmp_path / "b.csv", rows_b), _csv(tmp_path / "a.csv", rows_a), out)
    assert rows == {2014: 1, 2015: 1}
    assert pd.read_parquet(out / "m1_2014.parquet").index[0] == pd.Timestamp("2014-12-31 23:59")
    assert pd.read_parquet(out / "m1_2015.parquet").index[0] == pd.Timestamp("2015-01-01 00:00")


def test_missing_ask_minute_gets_median_spread(tmp_path):
    bid = _csv(tmp_path / "b.csv", [(f"2015.03.03 10:0{i}:00", 1200, 1201, 1199, 1200, 0.1) for i in range(3)])
    ask = _csv(tmp_path / "a.csv", [(f"2015.03.03 10:0{i}:00", 1200.2, 1201, 1199, 1200, 0.1) for i in (0, 1)])
    imp.import_csv(bid, ask, tmp_path / "out")
    df = pd.read_parquet(tmp_path / "out" / "m1_2015.parquet")
    assert len(df) == 3 and np.allclose(df["spread"], 0.2, atol=1e-3)
