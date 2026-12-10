[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Arkaeppz/token-radar-01-entry/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/Arkaeppz/token-radar-01-entry/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

# Token Launch Radar

My entry for make.fun's token launch radar bounty. Every pre-token protocol
in the sealed DeFiLlama snapshot is priced from the track record of those
that already launched, and each one carries a costed plan for farming it —
or a verdict that says watch it, or skip it.

## How it works

**Implied value = launch value × token odds.** Both halves are fitted from the
snapshot at run time; nothing is hardcoded.

- **Launch value** comes from a Huber-robust log-log size curve fitted on the
  protocols whose token already trades with a usable cap. Terms (size,
  category, 7-day growth, age, chain count) were added one at a time and kept
  only if both held-out tests improved — walk-forward (older comps price newer
  ones) and leave-one-out. A placebo term, another comp's growth, was tested
  and rejected. Kept: size + age. Walk-forward median miss ×2.30 against
  ×4.52 for a flat median multiple.
- **Token odds** are a logistic fit on the dated peers that pass the board's
  exclusions, laddered the same way. Kept: age, size, growth, chain count.
  Brier 0.208 walk-forward against a 0.352 base rate — a real improvement
  over knowing nothing, printed at its true size.
- **Ranges** are leave-one-out residual quantiles, and the cover tests them:
  the stated 50% band held 57.1% walk-forward, the stated 80% band 68.6%.
  Rank ranges come from 200 bootstrap refits.
- **Farm verdicts** price a ticket against a T-bill hurdle: the modelled drop
  slice must cover network fees, the carry forgone, and $25/hr of hands-on
  time to earn a FARM verdict. Every row carries a concrete, costed, timed
  farm plan.

The cover is an evidence court: verdict KPIs, full 758-protocol accounting
with the set-aside giants named, an integrity strip whose checksum the page
recomputes in your browser, and the two term ladders with every kept and
rejected term shown. The board, ledger, live-token list, method page and
per-protocol detail views (derivation waterfall, nearest priced peers,
size-curve scatter, sensitivity grid) are all rendered from the generated
data file — change the ticket, drop share or horizon and every verdict
recomputes.

## Run it

```
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input input/snapshot.json
```

Writes `board.json`, the dashboard, the screenshots and `dossier.json` to
`out/`. Two runs write byte-identical output. Node 22.18 or later, standard
library only.

Implied value is this radar's own estimate, never a promise. A ranked
protocol records no token on DefiLlama's record; that is not proof it has
none.
