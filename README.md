# token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/thuongvh-v1/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/thuongvh-v1/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for make.fun's "Build the best token launch radar" bounty ($1,325 in USDC).

It reads the sealed DefiLlama snapshot, accounts for every protocol in it, and ranks the
pre-token candidates by expected value — value if launched × peer-implied launch odds —
each with a concrete, costed farm plan.

- **Value model:** Huber-robust log-log size curve fit on protocols that record a token with
  a market cap, plus a shrunk category peer adjustment. Validated with 5-fold cross-validation
  and a walk-forward split; error metrics are published on the dashboard cover.
- **Odds model:** logistic peer model (size, growth, age, chain footprint, category/chain
  token rates, 40-nearest-peer token rate), validated with repeated 5-fold cross-validation;
  AUC, Brier score and a calibration chart are on the cover.
- **Coverage:** all 758 snapshot protocols accounted for with reasons; 198 ranked, including
  the full 40-protocol watchlist and early candidates below the floor.
- **Dashboard:** static, no network — evidence-first cover, validation charts, sortable and
  filterable board, detail view with farm plan per protocol.

A ranked protocol *records no token* in DefiLlama's record; the snapshot is not proof that
none exists. Implied values are this radar's own claim, not financial advice.

Run locally (Node 22.18+):

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-01-kit/input/snapshot.json
```
