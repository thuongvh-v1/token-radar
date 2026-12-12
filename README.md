# token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/thuongvh-v1/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/thuongvh-v1/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

**42.4% within 2× (R² 0.76) · AUC 0.824 · Brier 0.168 · 758 audited · 198 ranked · 40/40 watchlist.**

A token launch radar for make.fun's "Build the best token launch radar" bounty ($1,325 in USDC).
It accounts for all 758 protocols in the sealed DefiLlama snapshot and ranks 198 pre-token
candidates — the full 40/40 watchlist plus early finds below the floor — by expected value:
value if launched × peer-implied launch odds. Every row carries a concrete, costed farm plan
with dilution math and a kill-switch.

- **Value if launched:** LAD (quantile tau 0.5) two-knot spline in log10(TVL) + chain term +
  shrunk category adjustment. Repeated 5-fold CV: 42.4% within 2× of actual market cap
  (naive ratio 3.4×), log-space R² 0.76, median error ×2.32; chronological walk-forward ×2.16.
  P25/P75 whiskers from the same quantile family, 55.3% held-out coverage.
- **Launch odds:** L2 logistic peer model (size, log-age², version/slug flags, multi-scale peer
  token rates, chain-matrix SVD) + depth-1 boosted stumps + temperature scaling over 525
  protocols. Repeated stratified 5-fold CV: AUC 0.824, Brier 0.168 (31% skill), calibration
  bias -0.2pp, slope 1.04, ECE 3.9% inside the exact n=525 oracle band drawn on the chart.
- **Dashboard:** static, no network, deterministic. Editorial cover with headline evidence and
  paired charts, hero board with P25-P75 whiskers, odds bars, expected value, scenario yield
  per $5k and a specific lead action per row; desk slices with KPI bar; detail dossier with
  recomputable value chain, log-odds waterfall, named tokenized peer comps with actual snapshot
  figures, costed Bear/Base/Bull ledger with working bankroll/gas controls, step ledger, and a
  risk box separating snapshot kill-switches from live checks. Full methodology on the page:
  target-matched value scope (n=76), exclusions itemized, full-universe errors published
  (CV ×3.58, walk-forward ×2.73), right-censoring named.

A ranked protocol *records no token* in DefiLlama's record; the snapshot is not proof that
none exists. Implied values are this radar's own claim, allocation percentages are labelled
scenarios, and nothing here is financial advice.

Run locally (Node 22.18+):

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-01-kit/input/snapshot.json
```
