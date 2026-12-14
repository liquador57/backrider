"""Trade screenshots: data/replay/shots/<session_id>/<trade_id>/<kind>-<n>.png (PNG only, <= 3 MB)."""
import re
from pathlib import Path

PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
MAX_BYTES = 3 * 1024 * 1024
KINDS = ("entry", "exit", "manual")
SAFE = re.compile(r"^[A-Za-z0-9]{1,40}$")
FILE = re.compile(r"^(entry|exit|manual)-\d{1,4}\.png$")


def _dir(data_dir: Path, sid: str, tid: str) -> Path:
    if not SAFE.match(sid or "") or not SAFE.match(tid or ""):
        raise ValueError("bad session or trade id")
    return Path(data_dir) / "shots" / sid / tid


def save(data_dir: Path, sid: str, tid: str, kind: str, png: bytes) -> str:
    if kind not in KINDS:
        raise ValueError(f"kind must be one of {KINDS}")
    if not png.startswith(PNG_MAGIC):
        raise ValueError("not a PNG image")
    if len(png) > MAX_BYTES:
        raise ValueError("screenshot larger than 3 MB")
    d = _dir(data_dir, sid, tid)
    d.mkdir(parents=True, exist_ok=True)
    n = 1 + max([int(p.stem.split("-")[1]) for p in d.glob(f"{kind}-*.png")] or [0])
    name = f"{kind}-{n}.png"
    tmp = d / (name + ".tmp")
    tmp.write_bytes(png)
    tmp.replace(d / name)
    return name


def list_files(data_dir: Path, sid: str, tid: str) -> list[str]:
    d = _dir(data_dir, sid, tid)
    return sorted(p.name for p in d.glob("*.png")) if d.exists() else []


def path(data_dir: Path, sid: str, tid: str, name: str) -> Path:
    if not FILE.match(name or ""):
        raise ValueError("bad screenshot name")
    return _dir(data_dir, sid, tid) / name
