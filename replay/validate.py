"""Validation of client JSON stored in sessions (drawings, indicators)."""
import math

# anchors per drawing type: int = exact count, (lo, hi) = free-form range. Kept in sync with static/js/tools.js.
ANCHORS: dict[str, int | tuple[int, int]] = {
    "trend": 2, "ray": 2, "extended": 2, "info": 2, "arrow": 2, "hline": 1, "hray": 1, "vline": 1, "cross": 1,
    "channel": 3, "regression": 2,
    "rect": 2, "rotrect": 3, "ellipse": 2, "triangle": 3, "path": (2, 5000), "brush": (2, 5000),
    "highlighter": (2, 5000), "fib": 2, "fibext": 3, "fibchannel": 3, "fibtime": 2, "pitchfork": 3, "schiff": 3,
    "mschiff": 3, "pricerange": 2, "daterange": 2, "datepricerange": 2, "text": 1, "callout": 2, "note": 1,
    "pricelabel": 1, "arrowup": 1, "arrowdown": 1, "long": 3, "short": 3,
}


INDICATOR_TYPES = {"sma", "ema", "bollinger", "vwap", "volume", "rsi", "atr", "macd", "stoch", "levels", "sessions"}


def indicators(lst) -> list[dict]:
    if not isinstance(lst, list) or len(lst) > 40:
        raise Invalid("expected a list of at most 40 indicators")
    out = []
    for x in lst:
        if not isinstance(x, dict) or x.get("type") not in INDICATOR_TYPES:
            raise Invalid(f"unknown indicator {x.get('type') if isinstance(x, dict) else x!r}")
        params = x.get("params") or {}
        if not isinstance(params, dict):
            raise Invalid("params must be an object")
        for k, v in params.items():
            if isinstance(v, bool) or isinstance(v, str) or v is None:
                continue
            if isinstance(v, list):
                if not all(_finite(i) and i > 0 for i in v):
                    raise Invalid(f"{k} must be positive numbers")
                continue
            if not _finite(v) or v <= 0 or v > 1000:
                raise Invalid(f"{k} must be a number between 0 and 1000")
        out.append({"id": str(x.get("id") or x["type"])[:40], "type": x["type"], "params": params,
                    "color": str(x.get("color") or "#d4a017")[:20], "visible": x.get("visible", True) is not False})
    return out


def templates(lst) -> list[dict]:
    if not isinstance(lst, list) or len(lst) > 500:
        raise Invalid("expected a list of at most 500 templates")
    out = []
    for t in lst:
        if not isinstance(t, dict) or t.get("type") not in ANCHORS or not isinstance(t.get("style"), dict):
            raise Invalid("template needs type and style")
        if not isinstance(t.get("name"), str) or not 0 < len(t["name"]) <= 80:
            raise Invalid("template needs a name")
        out.append({"id": str(t.get("id") or t["name"])[:64], "name": t["name"], "type": t["type"], "style": t["style"]})
    return out
MAX_DRAWINGS = 2000


class Invalid(ValueError):
    pass


def _finite(x) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def drawing(d) -> dict:
    if not isinstance(d, dict):
        raise Invalid("drawing must be an object")
    t = d.get("type")
    if t not in ANCHORS:
        raise Invalid(f"unknown drawing type {t!r}")
    pts = d.get("points")
    if not isinstance(pts, list):
        raise Invalid("points must be a list")
    want = ANCHORS[t]
    lo, hi = (want, want) if isinstance(want, int) else want
    if not lo <= len(pts) <= hi:
        raise Invalid(f"{t} needs {want} anchors, got {len(pts)}")
    for q in pts:
        if not isinstance(q, dict) or not _finite(q.get("t")) or not _finite(q.get("p")):
            raise Invalid("anchor needs finite t and p")
    if not isinstance(d.get("id"), str) or not 0 < len(d["id"]) <= 64:
        raise Invalid("drawing id must be a short string")
    style = d.get("style") or {}
    if not isinstance(style, dict):
        raise Invalid("style must be an object")
    for v in style.values():
        if isinstance(v, float) and not math.isfinite(v):
            raise Invalid("style values must be finite")
    tfs = d.get("tfs")
    if tfs is not None and not (isinstance(tfs, list) and all(isinstance(x, str) for x in tfs)):
        raise Invalid("tfs must be null or a list of timeframes")
    return {"id": d["id"], "type": t, "points": [{"t": q["t"], "p": q["p"]} for q in pts], "style": style,
            "locked": bool(d.get("locked")), "hidden": bool(d.get("hidden")), "tfs": tfs}


def drawings(lst) -> list[dict]:
    if not isinstance(lst, list):
        raise Invalid("expected a list of drawings")
    if len(lst) > MAX_DRAWINGS:
        raise Invalid(f"too many drawings (max {MAX_DRAWINGS})")
    return [drawing(d) for d in lst]
