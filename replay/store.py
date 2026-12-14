"""Replay sessions on disk: data/replay/sessions/<id>.json, atomic writes, deletes go to trash/."""
import json
import os
import re
import uuid
from dataclasses import asdict, dataclass, field, fields
from datetime import datetime
from pathlib import Path

ID_RE = re.compile(r"^[a-z0-9]{8,32}$")


def now_iso() -> str:
    return datetime.now().isoformat(timespec="seconds")


@dataclass
class Session:
    id: str
    name: str
    start: int
    cursor: int
    symbol: str = "XAUUSD"
    tf: str = "M15"
    balance: float = 10000.0
    start_balance: float = 10000.0
    risk_pct: float = 1.0
    drawings: list = field(default_factory=list)
    templates: list = field(default_factory=list)
    indicators: list = field(default_factory=list)
    orders: list = field(default_factory=list)
    positions: list = field(default_factory=list)
    trades: list = field(default_factory=list)
    created: str = field(default_factory=now_iso)
    updated: str = field(default_factory=now_iso)

    @staticmethod
    def new(name: str, start: int, cursor: int, balance: float, risk_pct: float) -> "Session":
        return Session(id=uuid.uuid4().hex[:12], name=name, start=start, cursor=cursor, balance=balance,
                       start_balance=balance, risk_pct=risk_pct)


def valid_id(sid: str) -> bool:
    return bool(ID_RE.match(sid or ""))


def _path(sid: str, d: Path) -> Path:
    if not valid_id(sid):
        raise KeyError(sid)
    return Path(d) / f"{sid}.json"


def atomic_write(p: Path, text: str) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, p)


def save(s: Session, d: Path) -> None:
    s.updated = now_iso()
    atomic_write(_path(s.id, d), json.dumps(asdict(s)))


def load(sid: str, d: Path) -> Session:
    p = _path(sid, d)
    if not p.exists():
        raise KeyError(sid)
    raw = json.loads(p.read_text(encoding="utf-8"))
    known = {f.name for f in fields(Session)}
    return Session(**{k: v for k, v in raw.items() if k in known})


def trash(sid: str, d: Path) -> None:
    """Move a session file to <d>/trash/ (never hard-deleted)."""
    p = _path(sid, d)
    if not p.exists():
        raise KeyError(sid)
    (Path(d) / "trash").mkdir(parents=True, exist_ok=True)
    os.replace(p, Path(d) / "trash" / p.name)


def list_sessions(d: Path) -> list[dict]:
    out = []
    for p in sorted(Path(d).glob("*.json")):
        try:
            s = load(p.stem, d)
        except (KeyError, ValueError, TypeError):
            continue
        out.append({"id": s.id, "name": s.name, "cursor": s.cursor, "updated": s.updated, "trades": len(s.trades),
                    "balance": s.balance})
    return sorted(out, key=lambda x: x["updated"], reverse=True)
