"""Read-only import of closed MT5 deals into the live journal (data/replay/live_journal.json).

Only initialize / history_deals_get / history_orders_get / symbol_info / last_error are ever called:
this module can not place, change or close anything on the account.
"""
import json
from datetime import datetime, timedelta
from pathlib import Path

from replay.store import atomic_write, now_iso

KEEP = ("setup", "notes", "tags", "shots")          # fields the trader edits in the app survive a re-sync


class Unreachable(RuntimeError):
    pass


def _mt5():
    import MetaTrader5 as mt5                         # lazy: the app works without the terminal
    return mt5


def _reason(mt5, d) -> str:
    if d.reason == getattr(mt5, "DEAL_REASON_SL", 4):
        return "sl"
    if d.reason == getattr(mt5, "DEAL_REASON_TP", 5):
        return "tp"
    return "close"


def _vwap(deals) -> float:
    v = sum(d.volume for d in deals)
    return sum(d.price * d.volume for d in deals) / v if v else 0.0


def fetch_closed(mt5, symbol: str, start: datetime, end: datetime, magic: int) -> list[dict]:
    deals = mt5.history_deals_get(start, end) or []
    by_pos: dict[int, list] = {}
    for d in deals:
        if getattr(d, "symbol", "") == symbol and d.position_id:
            by_pos.setdefault(d.position_id, []).append(d)
    info = mt5.symbol_info(symbol)
    contract = float(getattr(info, "trade_contract_size", 100.0) or 100.0)
    out = []
    for pid, ds in sorted(by_pos.items(), key=lambda kv: min(x.time for x in kv[1])):
        ins = [d for d in ds if d.entry == mt5.DEAL_ENTRY_IN]
        outs = sorted([d for d in ds if d.entry == mt5.DEAL_ENTRY_OUT], key=lambda d: d.time)
        if not ins or not outs:
            continue
        lots_in, lots_out = sum(d.volume for d in ins), sum(d.volume for d in outs)
        if lots_out + 1e-9 < lots_in:                   # still (partly) open
            continue
        side = "buy" if ins[0].type == mt5.DEAL_TYPE_BUY else "sell"
        cost = lambda d: d.profit + d.commission + d.swap + getattr(d, "fee", 0.0)   # noqa: E731
        pnl = sum(cost(d) for d in ds)
        sl = None
        for o in mt5.history_orders_get(position=pid) or []:
            if getattr(o, "sl", 0.0):
                sl = float(o.sl)
                break
        entry = _vwap(ins)
        risk = abs(entry - sl) * lots_in * contract if sl else 0.0
        out.append({
            "id": f"live{pid}", "position_id": pid, "symbol": symbol, "side": side, "lots": round(lots_in, 2),
            "entry": entry, "exit_avg": _vwap(outs), "sl": sl, "pnl": pnl, "risk_usd": risk or None,
            "r": pnl / risk if risk else None, "opened": int(min(d.time for d in ins)), "closed": int(outs[-1].time),
            "partials": [{"time": int(d.time), "price": d.price, "lots": round(d.volume, 2), "pnl": cost(d),
                          "reason": _reason(mt5, d)} for d in outs],
            "reason_final": _reason(mt5, outs[-1]),
            "source": "bot" if ins[0].magic == magic else "manual",
        })
    return out


def load_journal(data_dir: Path) -> dict:
    p = Path(data_dir) / "live_journal.json"
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {"trades": [], "synced": None}


def save_journal(data_dir: Path, j: dict) -> None:
    atomic_write(Path(data_dir) / "live_journal.json", json.dumps(j))


def sync(data_dir: Path, mt5=None, days: int = 365, symbol: str = "XAUUSD", magic: int = 0) -> dict:
    mt5 = mt5 or _mt5()
    if not mt5.initialize():
        raise Unreachable(f"MT5 terminal not reachable ({mt5.last_error()}). Open MetaTrader 5 and log in.")
    end = datetime.now() + timedelta(days=2)              # MT5 server clock can run ahead of local time
    fresh = fetch_closed(mt5, symbol, end - timedelta(days=days + 2), end, magic)
    j = load_journal(data_dir)
    old = {t["id"]: t for t in j["trades"]}
    added = updated = 0
    for t in fresh:
        if t["id"] in old:
            for k in KEEP:
                if k in old[t["id"]]:
                    t[k] = old[t["id"]][k]
            updated += 1
        else:
            added += 1
        old[t["id"]] = t
    j["trades"] = sorted(old.values(), key=lambda t: t.get("opened") or 0)
    j["synced"] = now_iso()
    save_journal(data_dir, j)
    return {"added": added, "updated": updated, "total": len(j["trades"])}
