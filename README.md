# token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/thuongvh-v1/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/thuongvh-v1/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for make.fun's "Build the best token launch radar" bounty ($1,325 in USDC).

It reads the sealed DefiLlama snapshot, accounts for every protocol in it, and ranks the
pre-token candidates by expected value — value if launched × peer-implied launch odds —
each with a concrete, costed farm plan.

- **Value model:** Huber two-knot spline in log10(TVL) + chain term + shrunk category
  adjustment, fit on 76 target-matched protocols (record a token, mcap >= $1M, board-eligible);
  P25/P75 whiskers from quantile fits, conformally widened. Repeated 5-fold CV median error
  x2.39, walk-forward x2.13; the full-universe error (CV x3.52) is published beside it.
- **Odds model:** L2 logistic peer model (size, age splines, version-marker flag, multi-scale
  peer token rates, chain-matrix SVD), repeated stratified 5-fold CV AUC 0.818, Brier 0.171
  (29% skill vs base rate), ECE 4.4%. Terms tested with exact delta-CV are on the cover.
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
