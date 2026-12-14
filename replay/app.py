"""Replay app: local Flask server. The server owns the cursor, so the page never sees bars past it."""
import copy
import math
import threading
from pathlib import Path

from flask import Flask, Response, abort, jsonify, render_template, request, send_file

from replay import mt5sync, shots, sim, stats
from replay import store as st
from replay import validate
from replay.clock import clamp_jump, step
from replay.data import TF, BarStore, from_epoch

LWC_VERSION = "5.2.1"


def create_app(bars: BarStore, data_dir: Path, mt5_factory=None, magic: int | None = None) -> Flask:
    app = Flask(__name__)
    sessions_dir = Path(data_dir) / "sessions"
    cache: dict[str, st.Session] = {}
    lock = threading.RLock()

    def get(sid: str) -> st.Session:
        if not st.valid_id(sid):
            abort(404)
        if sid not in cache:
            try:
                cache[sid] = st.load(sid, sessions_dir)
            except KeyError:
                abort(404)
        return cache[sid]

    def save(s: st.Session) -> None:
        st.save(s, sessions_dir)

    def tf_arg(v) -> str:
        if v not in TF:
            abort(400, f"unknown timeframe {v!r}")
        return v

    def body() -> dict:
        b = request.get_json(silent=True)
        return b if isinstance(b, dict) else {}

    @app.errorhandler(400)
    def bad(e):
        return jsonify(error=str(e.description)), 400

    @app.get("/")
    def page():
        return render_template("replay.html", lwc=LWC_VERSION)

    @app.get("/api/meta")
    def meta():
        return jsonify(symbol=bars.symbol, first=bars.first, last=bars.last, timeframes=list(TF))

    @app.get("/api/sessions")
    def sessions():
        return jsonify(st.list_sessions(sessions_dir))

    @app.post("/api/sessions")
    def new_session():
        b = body()
        try:
            start = int(b.get("start", bars.first))
            balance = float(b.get("balance", 10000.0))
            risk = float(b.get("risk_pct", 1.0))
        except (TypeError, ValueError):
            abort(400, "bad session fields")
        if not math.isfinite(balance) or balance <= 0 or not 0 < risk <= 100:
            abort(400, "balance must be > 0 and risk_pct in (0, 100]")
        if b.get("random"):
            import random
            lo, hi = bars.first + 300 * 86400, bars.last - 7 * 86400
            if lo >= hi:                                   # short history: anywhere in it
                lo, hi = bars.first, bars.last
            start = random.randint(lo, hi)
        start = max(start, bars.first)
        s = st.Session.new(str(b.get("name") or "Session")[:80], start, clamp_jump(bars, start), balance, risk)
        with lock:
            cache[s.id] = s
            save(s)
        return jsonify(vars(s))

    @app.get("/api/sessions/<sid>")
    def session(sid):
        return jsonify(vars(get(sid)))

    @app.get("/api/sessions/<sid>/bars")
    def session_bars(sid):
        s = get(sid)
        tf = tf_arg(request.args.get("tf", s.tf))
        try:
            count = max(1, min(int(request.args.get("count", 1500)), 20000))
        except ValueError:
            abort(400, "count must be a number")
        return jsonify(cursor=s.cursor, bars=bars.bars(tf, s.cursor, count))   # cursor from session only

    @app.post("/api/sessions/<sid>/tf")
    def set_tf(sid):
        with lock:
            s = get(sid)
            s.tf = tf_arg(body().get("tf"))
            save(s)
        return jsonify(tf=s.tf, cursor=s.cursor)

    @app.post("/api/sessions/<sid>/step")
    def do_step(sid):
        b = body()
        tf = tf_arg(b.get("tf"))
        try:
            n = max(1, min(int(b.get("n", 1)), 500))
        except (TypeError, ValueError):
            abort(400, "n must be a number")
        with lock:
            s = get(sid)
            cur, revealed, done = step(bars, s.cursor, tf, n)
            snap = copy.deepcopy((s.cursor, s.balance, s.orders, s.positions, s.trades))
            try:
                s.cursor = cur
                events = app.config["on_reveal"](s, revealed) if "on_reveal" in app.config else []
            except Exception:
                # all or nothing: never leave the clock moved without the trades walked through those bars
                s.cursor, s.balance = snap[0], snap[1]
                s.orders[:], s.positions[:], s.trades[:] = snap[2], snap[3], snap[4]
                raise
            save(s)
            acct = sim.account({"orders": s.orders, "positions": s.positions, "trades": s.trades}, s.balance, bars,
                               s.cursor)
        out = dict(cursor=s.cursor, done=done, events=events, account=acct)
        if b.get("view") in TF:                      # chart's last bars too: one round trip per step, not two
            out["bars"] = bars.bars(b["view"], s.cursor, 3)
        return jsonify(out)

    @app.post("/api/sessions/<sid>/jump")
    def jump(sid):
        t = body().get("time")
        if not isinstance(t, (int, float)) or isinstance(t, bool):
            abort(400, "time (epoch seconds) required")
        with lock:
            s = get(sid)
            if s.positions or s.orders:
                abort(400, "close open positions and cancel orders before jumping")
            s.cursor = clamp_jump(bars, int(max(t, bars.first)))
            save(s)
        return jsonify(cursor=s.cursor)

    @app.put("/api/sessions/<sid>/drawings")
    def put_drawings(sid):
        try:
            clean = validate.drawings(request.get_json(silent=True))
        except validate.Invalid as e:
            abort(400, str(e))
        with lock:
            s = get(sid)
            s.drawings = clean
            save(s)
        return jsonify(count=len(clean))

    # ---------------------------------------------------------------- trading (simulated)
    def tstate(s: st.Session) -> dict:
        return {"orders": s.orders, "positions": s.positions, "trades": s.trades}

    def settle(s: st.Session, events: list[dict]) -> None:
        s.balance += sum(e.get("pnl", 0.0) for e in events if e["type"] in ("partial", "close"))

    def trade_reply(s: st.Session, events: list[dict]):
        return jsonify(events=events, state=tstate(s), account=sim.account(tstate(s), s.balance, bars, s.cursor))

    def guarded(fn):
        try:
            return fn()
        except sim.OrderError as e:
            abort(400, str(e))

    def on_reveal(s: st.Session, revealed: list[int]) -> list[dict]:
        events = sim.on_bars(tstate(s), bars, revealed, s.balance)
        settle(s, events)
        return events

    app.config["on_reveal"] = on_reveal

    @app.post("/api/sessions/<sid>/orders")
    def new_order(sid):
        with lock:
            s = get(sid)
            events = guarded(lambda: sim.place(tstate(s), request.get_json(silent=True), bars, s.cursor, s.balance))
            settle(s, events)
            save(s)
            return trade_reply(s, events)

    @app.patch("/api/sessions/<sid>/orders/<oid>")
    def patch_order(sid, oid):
        b = body()
        with lock:
            s = get(sid)
            guarded(lambda: sim.modify(tstate(s), oid, sl=b.get("sl"), tps=b.get("tps"), price=b.get("price"),
                                       store=bars, cursor=s.cursor))
            save(s)
            return trade_reply(s, [])

    @app.delete("/api/sessions/<sid>/orders/<oid>")
    def delete_order(sid, oid):
        with lock:
            s = get(sid)
            ev = guarded(lambda: sim.cancel(tstate(s), oid))
            s.orders[:] = [o for o in s.orders if o["id"] != oid]
            save(s)
            return trade_reply(s, [ev])

    @app.patch("/api/sessions/<sid>/positions/<pid>")
    def patch_position(sid, pid):
        b = body()
        with lock:
            s = get(sid)
            if not any(p["id"] == pid for p in s.positions):
                abort(404)
            guarded(lambda: sim.modify(tstate(s), pid, sl=b.get("sl"), tps=b.get("tps"), store=bars, cursor=s.cursor))
            save(s)
            return trade_reply(s, [])

    @app.post("/api/sessions/<sid>/positions/<pid>/close")
    def close_position(sid, pid):
        pct = body().get("pct", 100)
        with lock:
            s = get(sid)
            ev = guarded(lambda: sim.close_partial(tstate(s), pid, pct, bars, s.cursor))
            settle(s, [ev])
            save(s)
            return trade_reply(s, [ev])

    @app.post("/api/sessions/<sid>/positions/<pid>/be")
    def breakeven(sid, pid):
        off = body().get("offset", 0.0)
        with lock:
            s = get(sid)
            try:
                off = float(off or 0.0)
            except (TypeError, ValueError):
                abort(400, "offset must be a number")
            guarded(lambda: sim.move_to_be(tstate(s), pid, off, store=bars, cursor=s.cursor))
            save(s)
            return trade_reply(s, [])

    @app.get("/api/sessions/<sid>/account")
    def get_account(sid):
        s = get(sid)
        return jsonify(sim.account(tstate(s), s.balance, bars, s.cursor))

    @app.put("/api/sessions/<sid>/indicators")
    def put_indicators(sid):
        try:
            clean = validate.indicators(request.get_json(silent=True))
        except validate.Invalid as e:
            abort(400, str(e))
        with lock:
            s = get(sid)
            s.indicators = clean
            save(s)
        return jsonify(count=len(clean))

    @app.get("/api/sessions/<sid>/levels")
    def levels(sid):
        s = get(sid)
        try:
            start, end = int(request.args["from"]), int(request.args["to"])
        except (KeyError, ValueError):
            abort(400, "from and to (epoch seconds) are required")
        return jsonify(bars.levels(s.cursor, start, end))

    # ---------------------------------------------------------------- journal, screenshots, stats
    def find_trade(s: st.Session, tid: str) -> dict:
        for t in s.trades + s.positions:
            if t["id"] == tid:
                return t
        abort(404)

    @app.patch("/api/sessions/<sid>/trades/<tid>")
    def patch_trade(sid, tid):
        b = body()
        with lock:
            s = get(sid)
            t = find_trade(s, tid)
            if "setup" in b:
                t["setup"] = str(b["setup"] or "")[:80]
            if "notes" in b:
                t["notes"] = str(b["notes"] or "")[:5000]
            if "tags" in b:
                tags = b["tags"] if isinstance(b["tags"], list) else []
                t["tags"] = [str(x)[:30] for x in tags][:20]
            save(s)
            return jsonify(t)

    @app.post("/api/sessions/<sid>/trades/<tid>/shots")
    def add_shot(sid, tid):
        with lock:
            s = get(sid)
            t = find_trade(s, tid)
            try:
                name = shots.save(data_dir, sid, tid, request.args.get("kind", "manual"), request.get_data())
            except ValueError as e:
                abort(400, str(e))
            t.setdefault("shots", []).append(name)
            save(s)
        return jsonify(name=name, shots=t["shots"])

    @app.get("/shots/<sid>/<tid>/<name>")
    def get_shot(sid, tid, name):
        try:
            p = shots.path(data_dir, sid, tid, name)
        except ValueError:
            abort(404)
        if not p.exists():
            abort(404)
        return send_file(p, mimetype="image/png")

    @app.get("/api/sessions/<sid>/stats")
    def session_stats(sid):
        s = get(sid)
        out = {"summary": stats.summary(s.trades), "equity": stats.equity_curve(s.trades)}
        for k in ("side", "setup", "hour", "weekday", "session", "tag"):
            out[f"by_{k}"] = stats.breakdown(s.trades, k)
        return jsonify(out)

    @app.get("/api/sessions/<sid>/export.csv")
    def export_csv(sid):
        import csv
        import io
        s = get(sid)
        buf = io.StringIO()
        cols = ["id", "side", "opened", "closed", "entry", "exit_avg", "lots", "pnl", "r", "reason_final", "setup", "tags",
                "notes"]
        w = csv.writer(buf)
        w.writerow(cols)
        for t in s.trades:
            row = dict(t, tags=" ".join(t.get("tags") or []))
            row["opened"] = str(from_epoch(t["opened"])) if t.get("opened") else ""
            row["closed"] = str(from_epoch(t["closed"])) if t.get("closed") else ""
            w.writerow([row.get(c, "") for c in cols])
        return Response(buf.getvalue(), mimetype="text/csv",
                        headers={"Content-Disposition": f"attachment; filename=replay-{sid}.csv"})

    @app.patch("/api/sessions/<sid>")
    def rename_session(sid):
        name = str(body().get("name") or "").strip()[:80]
        if not name:
            abort(400, "name required")
        with lock:
            s = get(sid)
            s.name = name
            save(s)
        return jsonify(vars(s))

    @app.delete("/api/sessions/<sid>")
    def trash_session(sid):
        with lock:
            get(sid)
            st.trash(sid, sessions_dir)
            cache.pop(sid, None)
        return jsonify(trashed=sid)

    # ---------------------------------------------------------------- live journal (read-only MT5 import)
    def live_magic() -> int:
        if magic is not None:
            return magic
        from config import load
        return int(getattr(load(), "MAGIC", 0))

    @app.post("/api/live/sync")
    def live_sync():
        try:
            mt5 = mt5_factory() if mt5_factory else None
            with lock:
                res = mt5sync.sync(data_dir, mt5=mt5, magic=live_magic())
        except mt5sync.Unreachable as e:
            return jsonify(error=str(e)), 409
        except ImportError:
            return jsonify(error="MetaTrader5 package not available; MT5 sync needs the terminal on this PC"), 409
        return jsonify(res)

    @app.get("/api/live")
    def live_get():
        return jsonify(mt5sync.load_journal(data_dir))

    @app.patch("/api/live/trades/<tid>")
    def live_patch(tid):
        b = body()
        with lock:
            j = mt5sync.load_journal(data_dir)
            t = next((x for x in j["trades"] if x["id"] == tid), None)
            if t is None:
                abort(404)
            if "setup" in b:
                t["setup"] = str(b["setup"] or "")[:80]
            if "notes" in b:
                t["notes"] = str(b["notes"] or "")[:5000]
            if "tags" in b and isinstance(b["tags"], list):
                t["tags"] = [str(x)[:30] for x in b["tags"]][:20]
            mt5sync.save_journal(data_dir, j)
        return jsonify(t)

    @app.get("/api/live/stats")
    def live_stats():
        trades = mt5sync.load_journal(data_dir)["trades"]
        out = {"summary": stats.summary(trades), "equity": stats.equity_curve(trades), "count": len(trades),
               "pnl": sum(t.get("pnl") or 0 for t in trades)}
        for k in ("side", "session", "weekday", "tag", "source"):
            out[f"by_{k}"] = stats.breakdown(trades, k)
        return jsonify(out)

    tpl_path = Path(data_dir) / "templates.json"

    @app.get("/api/templates")
    def get_templates():
        import json
        return jsonify(json.loads(tpl_path.read_text(encoding="utf-8")) if tpl_path.exists() else [])

    @app.put("/api/templates")
    def put_templates():
        import json
        try:
            clean = validate.templates(request.get_json(silent=True))
        except validate.Invalid as e:
            abort(400, str(e))
        with lock:
            st.atomic_write(tpl_path, json.dumps(clean))
        return jsonify(count=len(clean))

    app.config["bars"] = bars
    app.config["get_session"] = get
    app.config["save_session"] = save
    app.config["lock"] = lock
    return app
