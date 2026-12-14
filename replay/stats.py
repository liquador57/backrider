"""R statistics for closed replay trades (and imported live trades)."""
import pandas as pd

BE_BAND = 0.05                       # |r| <= this is breakeven
SESSIONS = (("New York", 8 * 60, 17 * 60), ("London", 3 * 60, 11 * 60), ("Asia", 19 * 60, 3 * 60))  # NY clock, priority order
WEEKDAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")


def _rs(trades) -> list[float]:
    return [float(t["r"]) for t in trades if t.get("r") is not None]


def summary(trades: list[dict]) -> dict:
    rs = _rs(trades)
    n = len(rs)
    if not n:
        return {"n": 0, "wins": 0, "losses": 0, "breakeven": 0, "win_rate": 0.0, "total_r": 0.0, "avg_r": 0.0,
                "profit_factor": None, "max_dd_r": 0.0, "longest_losing_streak": 0, "best_r": 0.0, "worst_r": 0.0}
    wins = [r for r in rs if r > BE_BAND]
    losses = [r for r in rs if r < -BE_BAND]
    eq = peak = dd = 0.0
    streak = longest = 0
    for r in rs:
        eq += r
        peak = max(peak, eq)
        dd = max(dd, peak - eq)
        streak = streak + 1 if r < -BE_BAND else 0
        longest = max(longest, streak)
    gl = -sum(losses)
    return {"n": n, "wins": len(wins), "losses": len(losses), "breakeven": n - len(wins) - len(losses),
            "win_rate": len(wins) / n, "total_r": sum(rs), "avg_r": sum(rs) / n,
            "profit_factor": (sum(wins) / gl) if gl > 0 else None, "max_dd_r": dd, "longest_losing_streak": longest,
            "best_r": max(rs), "worst_r": min(rs)}


def _session_of(opened: int) -> str:
    ny = pd.Timestamp(int(opened), unit="s") - pd.Timedelta(hours=7)        # server = NY + 7 h
    m = ny.hour * 60 + ny.minute
    for name, s, e in SESSIONS:
        if (s <= m < e) if s < e else (m >= s or m < e):
            return name
    return "Other"


def _keys(t: dict, key: str) -> list[str]:
    if key == "tag":
        return [str(x) for x in (t.get("tags") or [])] or ["(none)"]
    if key in ("hour", "weekday", "session"):
        if t.get("opened") is None:
            return ["?"]
        ts = pd.Timestamp(int(t["opened"]), unit="s")
        return [str(ts.hour) if key == "hour" else WEEKDAYS[ts.weekday()] if key == "weekday" else _session_of(t["opened"])]
    return [str(t.get(key) or "(none)")]


def breakdown(trades: list[dict], key: str) -> dict[str, dict]:
    groups: dict[str, list] = {}
    for t in trades:
        for k in _keys(t, key):
            groups.setdefault(k, []).append(t)
    return {k: summary(v) for k, v in groups.items()}


def equity_curve(trades: list[dict]) -> list[dict]:
    out, eq = [], 0.0
    for t in sorted(trades, key=lambda x: x.get("closed") or 0):
        if t.get("r") is None:
            continue
        eq += float(t["r"])
        out.append({"time": int(t.get("closed") or 0), "value": eq})
    return out
