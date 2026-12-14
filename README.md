<div align="center">

# 🚨🚨🚨 THIS IS NOT FINANCIAL ADVICE 🚨🚨🚨

# ⛔ NOT FINANCIAL ADVICE ⛔
# ⛔ NOT INVESTMENT ADVICE ⛔
# ⛔ NOT TRADING SIGNALS ⛔

</div>

```text
███╗   ██╗ ██████╗ ████████╗
████╗  ██║██╔═══██╗╚══██╔══╝
██╔██╗ ██║██║   ██║   ██║
██║╚██╗██║██║   ██║   ██║
██║ ╚████║╚██████╔╝   ██║
╚═╝  ╚═══╝ ╚═════╝    ╚═╝
   F I N A N C I A L   A D V I C E
```

> [!CAUTION]
> ## READ THIS BEFORE ANYTHING ELSE
>
> - **Nothing in this repository is financial, investment or trading advice.** Not the code, not the docs, not the results, not the comments.
> - **I am not a licensed financial adviser.** This is a personal hobby and learning project.
> - **Nothing here tells you to buy, sell or hold anything.**
> - **You can lose ALL of your money.** Leveraged gold and forex trading can wipe out an account fast.
> - **Past, backtested or simulated results do NOT predict future results.**
> - **Do NOT use this with real money.** If you do anyway, every loss is yours alone.
> - **Expect mistakes and bugs.** It comes with no warranty of any kind.
> - **Need advice? Talk to a licensed financial adviser in your country.**
>
> Full text: [DISCLAIMER.md](DISCLAIMER.md)

# Backrider

A local, ad-free bar replay app for gold (XAUUSD). Step through old price data bar by bar and practise with **simulated** trades. It never places an order.

## What's inside

- Replay on M1 to W1. Switching timeframe keeps your replay time and drawings.
- Drawing tools and indicators: MA, Bollinger Bands, VWAP, volume, RSI, ATR, MACD, Stochastic, levels and sessions.
- Simulated trades with several take-profits and partial closes.
- A trade journal with screenshots and stats.
- Optional read-only import of your closed MT5 trades.

## Setup (Windows, Python 3.11)

```powershell
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
.venv\Scripts\python.exe scripts\build_replay_history.py --from-year 2024 --to 2026-11-23
.\start_replay.bat
```

Then open http://127.0.0.1:8090.

No price data is included. The build script downloads it from Dukascopy and can take a while. If you already have a JForex CSV export, use `scripts\import_dukascopy_csv.py` instead.

## Tests

```powershell
.venv\Scripts\python.exe -m pytest
cd replay\static\js; node --test tests/*.mjs
```

**Doing well in replay does not mean you will do well with real money.** Simulated fills are cleaner than real ones, and pretend money is easy to risk.

Sister project: [Autorider](https://github.com/liquador57/autorider), a demo-account trading bot.

---

<div align="center">

# 🚨 ONE MORE TIME: THIS IS NOT FINANCIAL ADVICE 🚨

**Learning project only. Don't trade real money with it. You can lose everything.**

</div>
