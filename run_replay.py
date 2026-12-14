"""Open http://127.0.0.1:8090 — local bar-replay backtester (no ads, never trades).

  .venv\\Scripts\\python.exe run_replay.py
"""
import socket
import sys
from pathlib import Path

HOST, PORT = "127.0.0.1", 8090
ROOT = Path(__file__).resolve().parent

if __name__ == "__main__":
    with socket.socket() as probe:
        if probe.connect_ex((HOST, PORT)) == 0:
            print(f"Backrider already running at http://{HOST}:{PORT}")
            sys.exit(0)
    from replay.app import create_app
    from replay.data import BarStore

    bars = BarStore(ROOT / "data" / "history" / "replay")
    if not bars.years:
        sys.exit("No replay history yet: run scripts\\build_replay_history.py first.")
    print(f"Backrider: {bars.symbol} {bars.years[0]}..{bars.years[-1]} at http://{HOST}:{PORT}")
    create_app(bars, ROOT / "data" / "replay").run(host=HOST, port=PORT, debug=False, threaded=True)
