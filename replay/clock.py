"""Replay clock: move the exclusive cursor over real M1 bar times (gaps and weekends skipped)."""
import numpy as np

from replay.data import TF, BarStore, bucket_start


def next_cursor(store: BarStore, cursor: int, tf: str) -> int | None:
    """Cursor after revealing the rest of the current bar, or the next bar that has data. None at the end."""
    nxt = store.m1_after(cursor, 1)
    if not len(nxt):
        return None
    return int(bucket_start(int(nxt[0]), tf)) + TF[tf]


def step(store: BarStore, cursor: int, tf: str, n: int = 1) -> tuple[int, list[int], bool]:
    """Advance n bars of tf. Returns (new cursor, revealed M1 open times in order, done)."""
    if tf not in TF:
        raise ValueError(f"unknown timeframe {tf!r}")
    new = cursor
    for _ in range(max(int(n), 1)):
        c = next_cursor(store, new, tf)
        if c is None:
            break
        new = c
    revealed = store.m1_arrays(cursor, new)["t"] if new > cursor else np.empty(0, np.int64)
    done = next_cursor(store, new, "M1") is None
    return new, [int(x) for x in revealed], done


def clamp_jump(store: BarStore, t: int) -> int:
    """Cursor for a jump to t: the first M1 open at or after t (that bar not yet revealed), or past the end."""
    nxt = store.m1_after(int(t), 1)
    return int(nxt[0]) if len(nxt) else store.last + 60
