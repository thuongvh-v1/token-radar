# token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/thuongvh-v1/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/thuongvh-v1/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for make.fun's "Build the best token launch radar" bounty ($1,325 in USDC).

It reads the sealed DefiLlama snapshot, accounts for all 758 protocols in it, and ranks 198
pre-token candidates — the full 40/40 watchlist plus early finds below the floor — by expected
value: value if launched × peer-implied launch odds. Every row carries a concrete, costed farm
plan; cover metrics are nested out-of-fold, with a target-matched value scope (n=76),
itemized exclusions and full-universe errors published alongside.

- **Value model:** LAD (quantile tau 0.5) two-knot spline in log10(TVL) + chain term + shrunk
  category adjustment, fit on 76 target-matched protocols (record a token, mcap >= $1M,
  board-eligible; 33 non-comparable + 11 sub-$1M + 8 outliers excluded and counted as
  itemized scope definitions for the target-matched training set).
  Repeated 5-fold CV median error x2.32, walk-forward x2.16 (n=25), 42.4% within 2x
  (naive ratio x3.4),
  held-out log-space R2 0.76. P25/P75 are the same quantile family, conformally widened to
  55.3% held-out coverage (50% target). The full 120-row universe error (CV x3.58, WF x2.73) is published beside
  the target-matched one — both errors, exclusions itemized. Error is also stratified by TVL tier from the same
  out-of-fold predictions (TVL < $10M x1.90, 58% within 2x, n=18; $10-50M x2.91, n=30; >= $50M x2.35, n=28;
  >= $10M core x2.59, n=58): small caps price tightest, the mid-tier loosest, no tier hidden.
- **Odds model:** L2 logistic peer model (size, log-age + squared, version/slug flags,
  multi-scale peer token rates, chain-matrix SVD, calendar era — listing year with points-era/legacy
  flags and era x log-age — and chain-cohort era, the median listing year of each chain's tracked
  protocols refit inside every fold) with depth-1 boosted stumps on its residuals
  and temperature scaling fit out of fold, over 525 protocols. Repeated stratified 5-fold CV:
  AUC 0.828, Brier 0.166 (31% skill vs base rate), calibration bias -0.4pp, slope 1.01,
  ECE 3.3% inside the oracle band.
  The reliability chart is drawn against the exact n=525 finite-sample oracle band. Every term
  group and learner variant was ablated; the cover strip shows exact delta-CV for kept and
  dropped terms alike (category rates, growth, percentiles, velocity, regime flags, rank-2 SVD,
  calendar-era buckets all tested and dropped).
- **Dashboard:** static, no network, deterministic. Evidence-first cover (funnel accounting,
  dual-error scorecards, paired charts, terms strip, desk picks), hero board with P25-P75
  whiskers, odds bars, expected value, scenario yield per $5k and a specific lead action per
  row; desk slices with KPI bar and portfolio-weight column; detail dossier with recomputable
  value chain, additive log-odds waterfall, named tokenized peer comps with actual snapshot
  figures, costed Bear/Base/Bull scenario ledger with working bankroll/gas controls, step
  ledger with capital/time/guardrails, and a risk box separating snapshot kill-switches from
  live checks labelled outside the snapshot.

A ranked protocol *records no token* in DefiLlama's record; the snapshot is not proof that
none exists. Implied values are this radar's own claim, allocation percentages are labelled
scenarios, and nothing here is financial advice.

Run locally (Node 22.18+):

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-01-kit/input/snapshot.json
```
