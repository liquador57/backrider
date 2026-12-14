"""Replay trade simulator on M1 bars (bid prices + per-bar spread).

Buys fill at ask and exit on bid; sells fill at bid and exit on ask. Each revealed M1 bar is walked as a price
path: its cached tick path (backtest.ticks.minute_points, never downloaded) or open -> nearer extreme -> farther
extreme -> close. Inside a leg, triggers are processed in the order price reaches them, so a fill can stop out
or take profit later in the same bar. A leg that starts beyond a level (gap) fills/exits at the leg start.
"""
import math
import uuid

from backtest.ticks import minute_points
from core.risk import SymbolSpec, size_lots
from replay.data import from_epoch

SPEC = SymbolSpec(contract_size=100.0, tick_size=0.01, tick_value=1.0, volume_min=0.01, volume_step=0.01,
                  volume_max=50.0, digits=2)
CONTRACT = 100.0


def _slippage() -> float:
    try:
        from config import load
        return float(getattr(load(), "COST_SLIPPAGE", 0.0))
    except Exception:  # noqa: BLE001
        return 0.0


SLIPPAGE = _slippage()
EPS = 1e-9


class OrderError(ValueError):
    pass


def _id() -> str:
    return uuid.uuid4().hex[:10]


def _floor_lots(x: float) -> float:
    return math.floor(x / 0.01 + EPS) / 100


def _num(x) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


# ------------------------------------------------------------------ market data
def _last(store, cursor: int) -> tuple[float, float, int]:
    """(bid close, spread, time) of the last revealed M1 bar."""
    b = store.bars("M1", cursor, 1)
    if not b:
        raise OrderError("no price yet")
    return b[-1]["close"], b[-1]["spread"], b[-1]["time"]


def bar_path(store, t: int, row=None) -> list[float]:
    if row is None:
        a = store.m1_arrays(t, t + 60)
        row = (float(a["o"][0]), float(a["h"][0]), float(a["l"][0]), float(a["c"][0]))
    o, h, l, c = row
    pts = minute_points(from_epoch(t), o, h, l, c, fetch=False)
    if pts:
        return [float(x) for x in pts]
    low_first = abs(o - l) <= abs(h - o)
    return [o, l, h, c] if low_first else [o, h, l, c]


# ------------------------------------------------------------------ validation
def _check_levels(side: str, entry: float, sl, tps) -> None:
    if not _num(sl):
        raise OrderError("stop loss is required")
    buy = side == "buy"
    if (buy and sl >= entry) or (not buy and sl <= entry):
        raise OrderError("stop loss is on the wrong side of the entry")
    total = 0.0
    if tps is not None and not isinstance(tps, list):
        raise OrderError("take profits must be a list")
    for tp in tps or []:
        if not isinstance(tp, dict) or not _num(tp.get("price")) or not _num(tp.get("pct")) or tp["pct"] <= 0:
            raise OrderError("each take profit needs a price and a % > 0")
        if (buy and tp["price"] <= entry) or (not buy and tp["price"] >= entry):
            raise OrderError("take profit is on the wrong side of the entry")
        total += tp["pct"]
    if total > 100 + EPS:
        raise OrderError("take profit sizes add up to more than 100%")


def _check_pending_side(side: str, typ: str, entry: float, bid: float, ask: float) -> None:
    """A limit must sit better than the market and a stop beyond it; otherwise it would fill at once."""
    buy = side == "buy"
    through = (entry >= ask if typ == "limit" else entry <= ask) if buy else (entry <= bid if typ == "limit" else entry >= bid)
    if through:
        raise OrderError(f"{typ} price is on the wrong side of the market; use a market order")


def _clean_tps(side: str, tps) -> list[dict]:
    out = [{"price": float(t["price"]), "pct": float(t["pct"])} for t in (tps or [])]
    return sorted(out, key=lambda t: t["price"], reverse=(side == "sell"))


# ------------------------------------------------------------------ orders
MARKET_GAP = 300          # s after the last revealed bar's close beyond which the market counts as closed


def place(state: dict, order: dict, store, cursor: int, balance: float) -> list[dict]:
    if not isinstance(order, dict):
        raise OrderError("order must be an object")
    side, typ = order.get("side"), order.get("type")
    if side not in ("buy", "sell") or typ not in ("market", "limit", "stop"):
        raise OrderError("side must be buy/sell and type market/limit/stop")
    risk = order.get("risk_pct")
    if not _num(risk) or not 0 < risk <= 100:
        raise OrderError("risk % must be between 0 and 100")
    bid, spr, t_last = _last(store, cursor)
    ask = bid + spr
    buy = side == "buy"
    nxt = store.m1_after(cursor, 1)                      # only "is the market open now" (a clock fact), no price
    closed = cursor - (t_last + 60) > MARKET_GAP or (len(nxt) > 0 and int(nxt[0]) - cursor > MARKET_GAP)
    if typ == "market" and closed:
        raise OrderError("market is closed at this replay time; step to the next open or use a pending order")
    if typ == "market":
        entry = (ask + SLIPPAGE) if buy else (bid - SLIPPAGE)
    else:
        price = order.get("price")
        if not _num(price):
            raise OrderError(f"{typ} order needs a price")
        entry = float(price)
        _check_pending_side(side, typ, entry, bid, ask)
    sl = order.get("sl")
    _check_levels(side, entry, sl, order.get("tps"))
    lots = size_lots(balance, entry, float(sl), SPEC, risk / 100)
    if lots <= 0:
        raise OrderError("position size rounds to 0 lots; widen risk % or tighten the stop")
    o = {"id": _id(), "side": side, "type": typ, "price": None if typ == "market" else entry, "sl": float(sl),
         "tps": _clean_tps(side, order.get("tps")), "risk_pct": float(risk), "lots": lots, "created": cursor}
    if typ == "market":
        return [_open_position(state, o, entry, cursor)]
    state["orders"].append(o)
    return [{"type": "order", "id": o["id"], "price": entry, "lots": lots, "time": cursor}]


def _open_position(state: dict, o: dict, price: float, t: int) -> dict:
    p = {"id": _id(), "order_id": o["id"], "side": o["side"], "entry": price, "sl": o["sl"], "sl0": o["sl"],
         "tps": [dict(x) for x in o["tps"]], "tp_next": 0, "lots": o["lots"], "lots_open": o["lots"],
         # R is measured against the planned risk (order price, or the fill for market orders), so a gap fill
         # next to the stop can not blow R up and a gap through a stop entry still reads as more than -1R
         "risk_usd": abs((o["price"] if o.get("price") is not None else price) - o["sl"]) * o["lots"] * CONTRACT,
         "opened": t, "partials": []}
    state["positions"].append(p)
    return {"type": "fill", "id": p["id"], "order_id": o["id"], "side": p["side"], "price": price, "lots": p["lots"],
            "time": t}


def _record_partial(state: dict, p: dict, price: float, lots: float, t: int, reason: str) -> dict:
    lots = min(lots, p["lots_open"])
    sign = 1 if p["side"] == "buy" else -1
    pnl = (price - p["entry"]) * lots * CONTRACT * sign
    p["partials"].append({"time": t, "price": price, "lots": round(lots, 2), "pnl": pnl, "reason": reason})
    p["lots_open"] = round(p["lots_open"] - lots, 2)
    if p["lots_open"] < 0.005:
        state["positions"][:] = [x for x in state["positions"] if x["id"] != p["id"]]
        tot = sum(x["lots"] for x in p["partials"])
        trade = {**p, "closed": t, "lots_open": 0.0,
                 "exit_avg": sum(x["price"] * x["lots"] for x in p["partials"]) / tot if tot else price,
                 "pnl": sum(x["pnl"] for x in p["partials"]),
                 "reason_final": reason}
        trade["r"] = trade["pnl"] / p["risk_usd"] if p["risk_usd"] else 0.0
        state["trades"].append(trade)
        return {"type": "close", "id": p["id"], "price": price, "lots": round(lots, 2), "time": t, "reason": reason,
                "pnl": pnl, "trade_pnl": trade["pnl"], "r": trade["r"]}     # pnl = realised by this event
    return {"type": "partial", "id": p["id"], "price": price, "lots": round(lots, 2), "time": t, "reason": reason,
            "pnl": pnl}


# ------------------------------------------------------------------ the walk
def _triggers(state: dict, s: float) -> list[tuple]:
    """(bid level, direction 'down'|'up', kind, object, extra) for every live order/position level."""
    out = []
    for o in state["orders"]:
        buy = o["side"] == "buy"
        if buy:
            out.append((o["price"] - s, "down" if o["type"] == "limit" else "up", "order", o, None))
        else:
            out.append((o["price"], "up" if o["type"] == "limit" else "down", "order", o, None))
    for p in state["positions"]:
        buy = p["side"] == "buy"
        off = 0.0 if buy else s
        out.append((p["sl"] - off, "down" if buy else "up", "sl", p, None))
        if p["tp_next"] < len(p["tps"]):
            tp = p["tps"][p["tp_next"]]
            out.append((tp["price"] - off, "up" if buy else "down", "tp", p, p["tp_next"]))
    return out


def _hit(cur: float, end: float, level: float, direction: str):
    """Distance along the leg from cur to the level, or None. Already beyond at cur -> 0 (gap)."""
    if direction == "down":
        if cur <= level + EPS:
            return 0.0
        return cur - level if end <= level + EPS else None
    if cur >= level - EPS:
        return 0.0
    return level - cur if end >= level - EPS else None


def _apply(state: dict, trig: tuple, cur: float, dist: float, s: float, t: int) -> dict:
    level, _, kind, obj, extra = trig
    gap = dist == 0.0
    at = cur if gap else level                           # bid price where it happened
    if kind == "order":
        buy = obj["side"] == "buy"
        if obj["type"] == "limit":
            price = (at + s) if (buy and gap) else (at if gap else obj["price"])
        else:                                            # stop: worse on gaps, plus slippage
            price = (at + s + SLIPPAGE) if buy else (at - SLIPPAGE)
        state["orders"][:] = [o for o in state["orders"] if o["id"] != obj["id"]]
        return _open_position(state, obj, price, t)
    p = obj
    buy = p["side"] == "buy"
    exit_px = at if buy else at + s
    if kind == "sl":
        exit_px += -SLIPPAGE if buy else SLIPPAGE
        return _record_partial(state, p, exit_px, p["lots_open"], t, "sl")
    i = extra
    tp = p["tps"][i]
    p["tp_next"] = i + 1
    cum = sum(x["pct"] for x in p["tps"][:i + 1])
    lots = p["lots_open"] if cum >= 100 - EPS else _floor_lots(p["lots"] * tp["pct"] / 100)
    if lots <= 0:
        return {"type": "skip", "id": p["id"], "time": t, "reason": f"tp{i + 1}"}
    return _record_partial(state, p, exit_px, lots, t, f"tp{i + 1}")


def on_bars(state: dict, store, epochs: list[int], balance: float) -> list[dict]:
    """Walk each newly revealed M1 bar (open times, in order) through pending orders and open positions."""
    events = []
    if not epochs or not (state["orders"] or state["positions"]):
        return events
    a = store.m1_arrays(int(epochs[0]), int(epochs[-1]) + 60)
    idx = {int(t): i for i, t in enumerate(a["t"])}
    for t in epochs:
        if not (state["orders"] or state["positions"]):
            break
        i = idx.get(int(t))
        if i is None:
            continue
        row = (float(a["o"][i]), float(a["h"][i]), float(a["l"][i]), float(a["c"][i]))
        s = float(a["s"][i])
        path = bar_path(store, int(t), row)
        for start, end in zip(path[:-1], path[1:]):
            cur = start
            for _ in range(64):                           # bounded: each step removes or advances something
                best = None
                for trig in _triggers(state, s):
                    d = _hit(cur, end, trig[0], trig[1])
                    if d is not None and (best is None or d < best[0]):
                        best = (d, trig)
                if best is None:
                    break
                d, trig = best
                ev = _apply(state, trig, cur, d, s, int(t))
                if ev["type"] != "skip":
                    events.append(ev)
                if d > 0:
                    cur = trig[0]
    return events


# ------------------------------------------------------------------ manual actions
def _find(lst, oid):
    for x in lst:
        if x["id"] == oid:
            return x
    raise OrderError("not found")


def close_partial(state: dict, pos_id: str, pct: float, store, cursor: int) -> dict:
    p = _find(state["positions"], pos_id)
    if not _num(pct) or not 0 < pct <= 100:
        raise OrderError("close % must be between 0 and 100")
    bid, spr, _ = _last(store, cursor)
    price = bid if p["side"] == "buy" else bid + spr
    lots = p["lots_open"] if pct >= 100 else _floor_lots(p["lots_open"] * pct / 100)
    if p["lots_open"] - lots < 0.01 - EPS:
        lots = p["lots_open"]
    if lots <= 0:
        raise OrderError("that % rounds to 0 lots")
    return _record_partial(state, p, price, lots, cursor, "manual")


def move_to_be(state: dict, pos_id: str, offset: float = 0.0, store=None, cursor=None) -> None:
    """SL to entry (+ offset in profit). Like MT5, refused while price has not passed that level: the stop would be
    through the market and close the trade at once."""
    p = _find(state["positions"], pos_id)
    if not _num(offset):
        raise OrderError("breakeven offset must be a number")
    buy = p["side"] == "buy"
    sl = p["entry"] + (offset if buy else -offset)
    if store is not None and cursor is not None:
        bid, spr, _ = _last(store, cursor)
        ref = bid if buy else bid + spr
        if (buy and sl >= ref) or (not buy and sl <= ref):
            raise OrderError(f"price has not passed breakeven yet ({'bid' if buy else 'ask'} {ref:.2f}, "
                             f"stop would be {sl:.2f})")
    p["sl"] = sl


def modify(state: dict, oid: str, sl=None, tps=None, price=None, store=None, cursor=None) -> None:
    """Change SL / TPs (and price for pending orders). Pending orders are checked against their entry; open
    positions against the current market (an SL may sit in profit, e.g. after breakeven). Only the fields
    being changed are checked."""
    obj = next((x for x in state["orders"] + state["positions"] if x["id"] == oid), None)
    if obj is None:
        raise OrderError("not found")
    is_order = obj in state["orders"]
    if sl is not None and not _num(sl):
        raise OrderError("bad stop loss")
    if price is not None and (not is_order or not _num(price)):
        raise OrderError("bad price")
    if tps is not None and not isinstance(tps, list):
        raise OrderError("take profits must be a list")
    buy = obj["side"] == "buy"
    if is_order:
        entry = float(price) if price is not None else obj["price"]
        if price is not None and store is not None and cursor is not None:
            bid, spr, _ = _last(store, cursor)
            _check_pending_side(obj["side"], obj["type"], entry, bid, bid + spr)
        _check_levels(obj["side"], entry, sl if sl is not None else obj["sl"], tps if tps is not None else obj["tps"])
    else:
        if store is not None and cursor is not None:
            bid, spr, _ = _last(store, cursor)
            ref = bid if buy else bid + spr                   # where a stop / target would trigger now
        else:
            ref = obj["entry"]
        if sl is not None and ((buy and sl >= ref) or (not buy and sl <= ref)):
            raise OrderError(f"stop loss is on the wrong side of the market ({ref:.2f})")
        total = sum(t["pct"] for t in obj["tps"][:obj.get("tp_next", 0)])
        for tp in tps or []:
            if not isinstance(tp, dict) or not _num(tp.get("price")) or not _num(tp.get("pct")) or tp["pct"] <= 0:
                raise OrderError("each take profit needs a price and a % > 0")
            if (buy and tp["price"] <= ref) or (not buy and tp["price"] >= ref):
                raise OrderError(f"take profit is on the wrong side of the market ({ref:.2f})")
            total += tp["pct"]
        if total > 100 + EPS:
            raise OrderError("take profit sizes add up to more than 100%")
    if sl is not None:
        obj["sl"] = float(sl)
    if tps is not None:
        done = obj.get("tp_next", 0)
        obj["tps"] = _clean_tps(obj["side"], tps) if is_order else obj["tps"][:done] + _clean_tps(obj["side"], tps)
    if price is not None:
        obj["price"] = float(price)


def cancel(state: dict, oid: str) -> dict:
    _find(state["orders"], oid)
    state["orders"][:] = [o for o in state["orders"] if o["id"] != oid]
    return {"type": "cancel", "id": oid}


def account(state: dict, balance: float, store, cursor: int) -> dict:
    """Balance, equity (open positions marked at the last close) and open R."""
    if not state["positions"]:
        return {"balance": balance, "equity": balance, "open_r": 0.0}
    bid, spr, _ = _last(store, cursor)
    open_pnl, open_r = 0.0, 0.0
    for p in state["positions"]:
        px = bid if p["side"] == "buy" else bid + spr
        sign = 1 if p["side"] == "buy" else -1
        pnl = (px - p["entry"]) * p["lots_open"] * CONTRACT * sign
        open_pnl += pnl
        open_r += (pnl + sum(x["pnl"] for x in p["partials"])) / p["risk_usd"] if p["risk_usd"] else 0.0
    return {"balance": balance, "equity": balance + open_pnl, "open_r": open_r}
