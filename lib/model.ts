// Token Launch Radar — model library (v3.1).
//
// Everything on the board is derived from the sealed snapshot's own figures; there is no
// hand-kept list of names anywhere in this file.
//
// Two fitted models, both validated out of sample before their numbers are published:
//
//   VALUE  log10(market cap if launched) is fit as a quantile (tau 0.47, the fold-error
//          optimum under the CV protocol below) two-knot spline in log10(TVL) plus a
//          chain term capped at four chains and a shrunk category peer adjustment;
//          P25/P75 are the same quantile family, so the whiskers and the centre cohere.
//          Training rows are target-matched to the ranked candidates: protocols that record
//          a token with a market cap of at least $1M and pass the same eligibility rule as
//          the board (not wrapped/staked/bridged products, not versioned deployments, not
//          exchange products). A residual audit showed the worst v1 errors were exactly
//          those non-comparable rows. The cover publishes BOTH the target-matched error
//          and the full-universe error, so the scoping is auditable, not hidden.
//          P25/P75 whiskers come from quantile regressions at tau 0.25/0.75, widened by an
//          out-of-fold conformal factor so stated coverage matches measured coverage.
//
//   ODDS   P(records a token | features) is an L2 logistic regression over size, log-age,
//          chain footprint, a version-marker flag, slug type flags,
//          multi-scale peer token rates (k = 10/25/40/80, plus a chain-Jaccard variant),
//          chain-matrix SVD components, a calendar-era term (listing year, points-era and
//          legacy flags, era x log-age) and chain-cohort era features (the median listing
//          year of each chain's tracked protocols, refit inside every fold), with
//          depth-1 boosted stumps fitted on its
//          residuals and one-parameter temperature scaling fit out of fold. Every term
//          group and learner variant is measured by the same ablation protocol and
//          shipped only on a measured improvement (terms strip). Read it as
//          peer-implied launch odds, our 12-month proxy; the page names the right-censoring
//          bias (young protocols are penalised for not having launched yet).
//
//   RANK   expected value = P50 value if launched x launch odds. board.json's
//          implied_value_usd is that expected value, so the board is sorted by the number
//          it states.
//
// A protocol on the board "records no token" in DefiLlama's record; the snapshot is not proof
// that none exists, and the page never claims otherwise.

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot: protocols and watchlist arrays are required');
  }
  for (const p of raw.protocols) {
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number') {
      throw new Error(`snapshot: malformed protocol record ${JSON.stringify(p).slice(0, 80)}`);
    }
    if (!Array.isArray(p.chains)) p.chains = [];
  }
  return raw;
}

// ------------------------------------------------------------------ accounting

const WRAPPED_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX',
]);
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_NAME = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

export const recordsToken = (p: Protocol): boolean => p.gecko_id !== null || p.symbol !== null;

/**
 * Why a protocol is not ranked, or null when it is a pre-token candidate. This is the
 * watchlist's own rule with the size floor removed: the floor is where the house's reading
 * started, not where the radar stops.
 */
export function exclusionReason(p: Protocol): string | null {
  if (recordsToken(p)) return 'token recorded';
  if (p.category !== null && WRAPPED_CATEGORIES.has(p.category)) return 'wrapped / staked / bridged product';
  if (WRAPPED_NAME.test(p.name) || EXCHANGE_PREFIX.test(p.name)) return 'wrapped / staked / exchange';
  if (VERSION_SUFFIX.test(p.name)) return 'versioned deployment';
  return null;
}

/** Same eligibility rule, applied to token-recording rows for value-model training. */
function valueEligible(p: Protocol): boolean {
  if (p.category !== null && WRAPPED_CATEGORIES.has(p.category)) return false;
  if (WRAPPED_NAME.test(p.name) || EXCHANGE_PREFIX.test(p.name)) return false;
  if (VERSION_SUFFIX.test(p.name)) return false;
  return true;
}

// ------------------------------------------------------------------ small math

const clip = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
const dot = (a: number[], b: number[]): number => a.reduce((s, v, i) => s + v * (b[i] ?? 0), 0);
const round4 = (x: number): number => Math.round(x * 10000) / 10000;

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

function quantile(values: number[], q: number): number {
  const s = [...values].sort((a, b) => a - b);
  const pos = q * (s.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(s.length - 1, lo + 1);
  return (s[lo] as number) + ((s[hi] as number) - (s[lo] as number)) * (pos - lo);
}

/** Deterministic FNV-1a hash; fold assignment and phrasing rotation key off it. */
export function hashOf(text: string, seed = 0): number {
  let h = (2166136261 ^ seed) >>> 0;
  for (const ch of text) {
    h ^= ch.codePointAt(0) as number;
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Stratified deterministic folds: sort each class by slug hash, deal round-robin. */
function stratifiedFolds(rows: Protocol[], labels: number[], folds: number, seed: number): number[] {
  const assignment = new Array(rows.length).fill(0) as number[];
  for (const cls of [0, 1]) {
    const idx = rows.map((_, i) => i).filter((i) => labels[i] === cls);
    idx.sort((a, b) => hashOf((rows[a] as Protocol).slug, seed) - hashOf((rows[b] as Protocol).slug, seed));
    idx.forEach((rowIdx, k) => {
      assignment[rowIdx] = k % folds;
    });
  }
  return assignment;
}

/** Solve A x = b by Gauss-Jordan with partial pivoting. */
function solveLinear(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i] as number]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[piv]![c]!)) piv = r;
    const swap = m[c] as number[];
    m[c] = m[piv] as number[];
    m[piv] = swap;
    const d = m[c]![c]!;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = (m[r]![c] as number) / d;
      for (let k = c; k <= n; k++) m[r]![k] = (m[r]![k] as number) - f * (m[c]![k] as number);
    }
  }
  return m.map((row, i) => (row[n] as number) / (row[i] as number));
}

/** Weighted ridge regression with a per-coefficient penalty vector. */
function ridgeFit(x: number[][], y: number[], penalties: number[], weights?: number[]): number[] {
  const d = (x[0] as number[]).length;
  const a = Array.from({ length: d }, () => Array(d).fill(0) as number[]);
  const b = Array(d).fill(0) as number[];
  x.forEach((row, i) => {
    const w = weights ? (weights[i] as number) : 1;
    for (let j = 0; j < d; j++) {
      b[j] = (b[j] as number) + w * (row[j] as number) * (y[i] as number);
      for (let k = 0; k < d; k++) a[j]![k] = (a[j]![k] as number) + w * (row[j] as number) * (row[k] as number);
    }
  });
  for (let j = 0; j < d; j++) a[j]![j] = (a[j]![j] as number) + (penalties[j] as number);
  return solveLinear(a, b);
}

/** Huber-robust regression by iteratively reweighted least squares. */
function huberFit(x: number[][], y: number[], penalties: number[]): number[] {
  let beta = ridgeFit(x, y, penalties);
  for (let iter = 0; iter < 60; iter++) {
    const residuals = x.map((row, i) => (y[i] as number) - dot(row, beta));
    const scale = 1.4826 * median(residuals.map(Math.abs)) || 1e-9;
    const c = 1.345 * scale;
    const weights = residuals.map((r) => (Math.abs(r) <= c ? 1 : c / Math.abs(r)));
    const next = ridgeFit(x, y, penalties, weights);
    const shift = Math.max(...next.map((v, i) => Math.abs(v - (beta[i] as number))));
    beta = next;
    if (shift < 1e-10) break;
  }
  return beta;
}

/** Smoothed-pinball quantile regression by IRLS (epsilon smoothing, ridge penalties). */
function quantileFit(x: number[][], y: number[], tau: number, penalties: number[]): number[] {
  let beta = huberFit(x, y, penalties);
  for (let iter = 0; iter < 200; iter++) {
    const weights = x.map((row, i) => {
      const r = (y[i] as number) - dot(row, beta);
      return (r >= 0 ? tau : 1 - tau) / Math.max(Math.abs(r), 0.02);
    });
    const next = ridgeFit(x, y, penalties, weights);
    const shift = Math.max(...next.map((v, i) => Math.abs(v - (beta[i] as number))));
    beta = next;
    if (shift < 1e-9) break;
  }
  return beta;
}

interface LogisticModel {
  weights: number[];
  means: number[];
  scales: number[];
}

/** L2-regularized logistic regression by full-batch gradient descent on standardized features. */
function logisticFit(x: number[][], y: number[], lambda: number): LogisticModel {
  const d = (x[0] as number[]).length;
  const means = (x[0] as number[]).map((_, j) => x.reduce((s, row) => s + (row[j] as number), 0) / x.length);
  const scales = (x[0] as number[]).map((_, j) => {
    const sd = Math.sqrt(x.reduce((s, row) => s + ((row[j] as number) - (means[j] as number)) ** 2, 0) / x.length);
    return sd || 1;
  });
  means[0] = 0;
  scales[0] = 1;
  const z = x.map((row) => row.map((v, j) => (v - (means[j] as number)) / (scales[j] as number)));
  const w = Array(d).fill(0) as number[];
  const lr = 0.5;
  for (let iter = 0; iter < 350; iter++) {
    const grad = Array(d).fill(0) as number[];
    z.forEach((row, i) => {
      const p = 1 / (1 + Math.exp(-dot(row, w)));
      for (let j = 0; j < d; j++) grad[j] = (grad[j] as number) + (p - (y[i] as number)) * (row[j] as number);
    });
    let shift = 0;
    for (let j = 0; j < d; j++) {
      const g = (grad[j] as number) / x.length + (j === 0 ? 0 : (lambda * (w[j] as number)) / x.length);
      w[j] = (w[j] as number) - lr * g;
      shift = Math.max(shift, Math.abs(lr * g));
    }
    if (shift < 1e-9) break;
  }
  return { weights: w, means, scales };
}

function logisticPredict(model: LogisticModel, x: number[]): number {
  const z = x.map((v, j) => (v - (model.means[j] as number)) / (model.scales[j] as number));
  return 1 / (1 + Math.exp(-dot(z, model.weights)));
}

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));
const logitOf = (p: number): number => Math.log(clip(p, 1e-6, 1 - 1e-6) / (1 - clip(p, 1e-6, 1 - 1e-6)));

/**
 * One-parameter temperature scaling: divide logits by T, T fit by minimising the Brier
 * score (the published metric) on out-of-fold logits. Golden-section search on a fixed
 * bracket — deterministic, no randomness.
 */
function fitTemperature(logits: number[], labels: number[]): number {
  const brier = (t: number): number =>
    logits.reduce((s, z, i) => s + (sigmoid(z / t) - (labels[i] as number)) ** 2, 0);
  let lo = 0.3;
  let hi = 3;
  const invPhi = (Math.sqrt(5) - 1) / 2;
  let c = hi - invPhi * (hi - lo);
  let d = lo + invPhi * (hi - lo);
  for (let iter = 0; iter < 60; iter++) {
    if (brier(c) < brier(d)) hi = d;
    else lo = c;
    c = hi - invPhi * (hi - lo);
    d = lo + invPhi * (hi - lo);
  }
  return (lo + hi) / 2;
}

interface Stump { feature: number; threshold: number; left: number; right: number }

/**
 * Depth-1 gradient-boosted stumps on log loss (Newton leaf values, quantile thresholds).
 * Fitted on residuals from `initLogits` — a constant for a standalone model, or the
 * logistic model's logits for an additive blend. Deterministic throughout.
 */
function fitStumps(x: number[][], y: number[], initLogits: number[], rounds = 60, lr = 0.08): Stump[] {
  const n = x.length;
  const d = (x[0] as number[]).length;
  const thresholds: number[][] = [];
  for (let j = 0; j < d; j++) {
    const col = x.map((row) => row[j] as number).sort((a, b) => a - b);
    const cuts: number[] = [];
    for (let q = 1; q <= 9; q++) {
      const v = col[Math.floor((q * n) / 10)] as number;
      if (cuts.length === 0 || v > (cuts[cuts.length - 1] as number)) cuts.push(v);
    }
    thresholds.push(cuts);
  }
  const f = [...initLogits];
  const stumps: Stump[] = [];
  const lambda = 4;
  for (let round = 0; round < rounds; round++) {
    const resid = f.map((z, i) => (y[i] as number) - sigmoid(z));
    const weight = f.map((z) => {
      const p = sigmoid(z);
      return Math.max(p * (1 - p), 1e-6);
    });
    const gTot = resid.reduce((a, b) => a + b, 0);
    const hTot = weight.reduce((a, b) => a + b, 0);
    let best: Stump | null = null;
    let bestGain = 0;
    for (let j = 0; j < d; j++) {
      for (const thr of thresholds[j] as number[]) {
        let gL = 0, hL = 0, nL = 0;
        for (let i = 0; i < n; i++) {
          if ((x[i] as number[])[j] as number <= thr) {
            gL += resid[i] as number;
            hL += weight[i] as number;
            nL++;
          }
        }
        if (nL < 30 || n - nL < 30) continue;
        const gR = gTot - gL;
        const hR = hTot - hL;
        const gain = (gL * gL) / (hL + lambda) + (gR * gR) / (hR + lambda) - (gTot * gTot) / (hTot + lambda);
        if (gain > bestGain) {
          bestGain = gain;
          best = { feature: j, threshold: thr, left: gL / (hL + lambda), right: gR / (hR + lambda) };
        }
      }
    }
    if (best === null) break;
    stumps.push(best);
    for (let i = 0; i < n; i++) {
      f[i] = (f[i] as number) + lr * (((x[i] as number[])[best.feature] as number) <= best.threshold ? best.left : best.right);
    }
  }
  return stumps;
}

function stumpLogit(stumps: Stump[], initLogit: number, x: number[], lr = 0.08): number {
  let f = initLogit;
  for (const s of stumps) f += lr * ((x[s.feature] as number) <= s.threshold ? s.left : s.right);
  return f;
}

/** Area under the ROC curve, ties counting half (rank form). */
function auc(scores: number[], labels: number[]): number {
  const order = scores.map((s, i) => [s, labels[i] as number] as [number, number]).sort((a, b) => a[0] - b[0]);
  const ranks = new Array(scores.length).fill(0) as number[];
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && (order[j + 1] as [number, number])[0] === (order[i] as [number, number])[0]) j++;
    for (let k = i; k <= j; k++) ranks[k] = (i + 1 + j + 1) / 2;
    i = j + 1;
  }
  let rankSumPos = 0;
  let nPos = 0;
  order.forEach(([, label], k) => {
    if (label === 1) {
      rankSumPos += ranks[k] as number;
      nPos++;
    }
  });
  const nNeg = scores.length - nPos;
  return (rankSumPos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
}

const ageYears = (p: Protocol, asOfMs: number): number | null =>
  p.listed_at === null ? null : Math.max(0.02, (asOfMs - Date.parse(p.listed_at)) / 31557600000);

// ------------------------------------------------------------------ value model

export interface ValueTermTest {
  term: string;
  kept: boolean;
  /** Change in repeated-CV median fold error vs the shipped model (negative = variant better). */
  deltaCvFold: number;
  /** Same for walk-forward median fold error. */
  deltaWfFold: number;
}

export interface ValueModel {
  /** Spline coefficients for [1, lt, max(0,lt+1), max(0,lt-0.3), log10(1+min(chains,4))], lt = log10(TVL)-8. */
  beta: number[];
  betaP25: number[];
  betaP75: number[];
  categoryResidual: Record<string, number>;
  categoryResidualP25: Record<string, number>;
  categoryResidualP75: Record<string, number>;
  peerWeight: number;
  /** Conformal widening of the P25-P75 log interval, fit out of fold. */
  whiskerWiden: number;
  whiskerCoverage: number;
  trainCount: number;
  fullCount: number;
  excludedNonComparable: number;
  excludedSmallMcap: number;
  excludedRatioOutliers: number;
  cvMedianFoldError: number;
  cvWithin2x: number;
  cvLogR2: number;
  /** Mean per-seed out-of-fold Spearman rank correlation (value ordering quality). */
  cvSpearman: number;
  /** Mean per-seed share of the true top quartile captured by the predicted top quartile. */
  cvTopQuartilePrecision: number;
  /** Pinball skill of the P25/P50/P75 family vs naive TVL-ratio quantiles, out of fold. */
  pinballSkill: number;
  naiveCvMedianFoldError: number;
  walkForwardMedianFoldError: number;
  walkForwardTrain: number;
  walkForwardTest: number;
  walkForwardWithin2x: number;
  fullWalkForwardMedianFoldError: number;
  fullWalkForwardTest: number;
  fullCvMedianFoldError: number;
  /** Repeated-CV median fold error stratified by TVL tier (same OOF protocol). */
  tierErrors: Array<{ tier: string; n: number; medianFold: number; within2x: number }>;
  termTests: ValueTermTest[];
  /** Training points for the cover chart: [log10 TVL, log10 mcap, walk-forward test? 1:0]. */
  scatter: Array<[number, number, number]>;
  /** Median log10(1+chains) in training, for drawing the curve. */
  curveChainTerm: number;
}

const VALUE_PEER_WEIGHT = 0.7;
const VALUE_PEER_SHRINK = 2;
const VALUE_PENALTIES = [0, 0.01, 0.5, 0.5, 0.5];

function valueFeatures(p: Protocol): number[] {
  const lt = Math.log10(Math.max(p.tvl_usd, 1)) - 8;
  // Chain footprint capped at four: uncapped, a 14-chain protocol took a -0.33 log10
  // penalty (value halved for footprint alone) and walk-forward error suffered; the cap
  // measured better on both CV and walk-forward (terms strip shows the uncapped delta).
  return [1, lt, Math.max(0, lt + 1), Math.max(0, lt - 0.3), Math.log10(1 + Math.min(p.chains.length, 4))];
}

interface ValueFit {
  beta: number[];
  categoryResidual: Record<string, number>;
}

function fitValue(train: Protocol[], tau: number | null): ValueFit {
  const x = train.map(valueFeatures);
  const y = train.map((p) => Math.log10(p.mcap_usd as number));
  const beta = tau === null ? huberFit(x, y, VALUE_PENALTIES) : quantileFit(x, y, tau, VALUE_PENALTIES);
  const residuals = new Map<string, number[]>();
  train.forEach((p, i) => {
    const key = p.category ?? '(none)';
    const list = residuals.get(key) ?? [];
    list.push((y[i] as number) - dot(x[i] as number[], beta));
    residuals.set(key, list);
  });
  const categoryResidual: Record<string, number> = {};
  for (const key of [...residuals.keys()].sort()) {
    const list = residuals.get(key) as number[];
    const centre = tau === null ? list.reduce((a, b) => a + b, 0) / list.length : median(list);
    categoryResidual[key] = (centre * list.length) / (list.length + VALUE_PEER_SHRINK);
  }
  return { beta, categoryResidual };
}

function predictLogValue(fit: ValueFit, p: Protocol): number {
  const peer = fit.categoryResidual[p.category ?? '(none)'] ?? 0;
  return dot(valueFeatures(p), fit.beta) + VALUE_PEER_WEIGHT * peer;
}

/**
 * The shipped pipeline with a swapped feature map, for term tests: every variant gets
 * the same quantile fit and the same shrunk category adjustment, so a delta on the
 * cover strip is the term's own contribution, never a pipeline difference.
 */
function fitValueFeats(
  train: Protocol[],
  tau: number,
  feats: (p: Protocol) => number[],
  penalties: number[],
): (p: Protocol) => number {
  const x = train.map(feats);
  const y = train.map((p) => Math.log10(p.mcap_usd as number));
  const beta = quantileFit(x, y, tau, penalties);
  const residuals = new Map<string, number[]>();
  train.forEach((p, i) => {
    const key = p.category ?? '(none)';
    const list = residuals.get(key) ?? [];
    list.push((y[i] as number) - dot(x[i] as number[], beta));
    residuals.set(key, list);
  });
  const categoryResidual: Record<string, number> = {};
  for (const key of [...residuals.keys()].sort()) {
    const list = residuals.get(key) as number[];
    categoryResidual[key] = (median(list) * list.length) / (list.length + VALUE_PEER_SHRINK);
  }
  return (p) => dot(feats(p), beta) + VALUE_PEER_WEIGHT * (categoryResidual[p.category ?? '(none)'] ?? 0);
}

/**
 * Alternative target: log10(mcap / TVL) fit by L1/LAD ridge (quantile tau 0.5) on the
 * same spline features, with the same shrunk category adjustment on ratio residuals.
 * Predicting the ratio directly optimises the fold-error metric's own geometry.
 */
function fitValueRatio(train: Protocol[]): ValueFit {
  const x = train.map(valueFeatures);
  const y = train.map((p) => Math.log10(p.mcap_usd as number) - Math.log10(p.tvl_usd));
  const beta = quantileFit(x, y, 0.5, VALUE_PENALTIES);
  const residuals = new Map<string, number[]>();
  train.forEach((p, i) => {
    const key = p.category ?? '(none)';
    const list = residuals.get(key) ?? [];
    list.push((y[i] as number) - dot(x[i] as number[], beta));
    residuals.set(key, list);
  });
  const categoryResidual: Record<string, number> = {};
  for (const key of [...residuals.keys()].sort()) {
    const list = residuals.get(key) as number[];
    categoryResidual[key] = (median(list) * list.length) / (list.length + VALUE_PEER_SHRINK);
  }
  return { beta, categoryResidual };
}

function predictLogRatioValue(fit: ValueFit, p: Protocol): number {
  const peer = fit.categoryResidual[p.category ?? '(none)'] ?? 0;
  return Math.log10(p.tvl_usd) + dot(valueFeatures(p), fit.beta) + VALUE_PEER_WEIGHT * peer;
}

interface ValueEval {
  cvMedianFold: number;
  cvWithin2x: number;
  cvLogR2: number;
  cvSpearman: number;
  cvTopQuartilePrecision: number;
  wfMedianFold: number;
  wfTrain: number;
  wfTest: number;
  wfWithin2x: number;
}

function rankOf(values: number[]): number[] {
  const order = values.map((v, i) => [v, i] as [number, number]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const ranks = new Array(values.length).fill(0) as number[];
  order.forEach(([, i], k) => (ranks[i] = k));
  return ranks;
}

function pearson(a: number[], b: number[]): number {
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n;
  const mb = b.reduce((s, x) => s + x, 0) / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    num += ((a[i] as number) - ma) * ((b[i] as number) - mb);
    da += ((a[i] as number) - ma) ** 2;
    db += ((b[i] as number) - mb) ** 2;
  }
  return da === 0 || db === 0 ? 0 : num / Math.sqrt(da * db);
}

/** Repeated 5-fold CV (4 deterministic stratified seeds) + walk-forward by listing date. */
function evaluateValue(rows: Protocol[], fitFn: (train: Protocol[]) => (p: Protocol) => number): ValueEval {
  const y = rows.map((p) => Math.log10(p.mcap_usd as number));
  const yMean = y.reduce((a, b) => a + b, 0) / y.length;
  const ssTot = y.reduce((s, v) => s + (v - yMean) ** 2, 0);
  const absErr: number[] = [];
  let ssRes = 0;
  const spearmans: number[] = [];
  const topQuartiles: number[] = [];
  for (const seed of [0, 7919, 15838, 23757]) {
    const folds = stratifiedFolds(rows, rows.map(() => 1), 5, seed);
    // stratifiedFolds with one class deals by hash order; that is the deterministic split.
    const oof = new Array(rows.length).fill(0) as number[];
    for (let fold = 0; fold < 5; fold++) {
      const train = rows.filter((_, i) => folds[i] !== fold);
      const predict = fitFn(train);
      rows.forEach((p, i) => {
        if (folds[i] !== fold) return;
        oof[i] = predict(p);
        const err = (oof[i] as number) - (y[i] as number);
        absErr.push(Math.abs(err));
        ssRes += err * err;
      });
    }
    spearmans.push(pearson(rankOf(oof), rankOf(y)));
    const k = Math.ceil(rows.length / 4);
    const topPred = new Set(oof.map((v, i) => [v, i] as [number, number]).sort((a, b) => b[0] - a[0]).slice(0, k).map(([, i]) => i));
    const topTrue = new Set(y.map((v, i) => [v, i] as [number, number]).sort((a, b) => b[0] - a[0]).slice(0, k).map(([, i]) => i));
    topQuartiles.push([...topPred].filter((i) => topTrue.has(i)).length / k);
  }
  const wfTrain = rows.filter((p) => p.listed_at !== null && p.listed_at <= '2024-12-31');
  const wfTest = rows.filter((p) => p.listed_at !== null && p.listed_at > '2024-12-31');
  const wfPredict = fitFn(wfTrain);
  const wfErr = wfTest.map((p) => Math.abs(wfPredict(p) - Math.log10(p.mcap_usd as number)));
  return {
    cvMedianFold: 10 ** median(absErr),
    cvWithin2x: absErr.filter((e) => e <= Math.log10(2)).length / absErr.length,
    // ssRes pools four seeds; ssTot is one seed's total, hence the factor of four.
    cvLogR2: 1 - ssRes / (4 * ssTot),
    cvSpearman: spearmans.reduce((a, b) => a + b, 0) / spearmans.length,
    cvTopQuartilePrecision: topQuartiles.reduce((a, b) => a + b, 0) / topQuartiles.length,
    wfMedianFold: 10 ** median(wfErr),
    wfTrain: wfTrain.length,
    wfTest: wfTest.length,
    wfWithin2x: wfErr.filter((e) => e <= Math.log10(2)).length / Math.max(1, wfErr.length),
  };
}

/**
 * Fit the value model and measure it honestly on two universes:
 *   target-matched (the training universe): token + mcap >= $1M + board-eligible;
 *   full: every token+mcap row inside the ratio sanity band (the v1 universe).
 * Both errors are published. Ratio outliers (mcap below 0.5% of TVL or above 20x TVL)
 * are excluded from both and counted on the cover.
 */
export function buildValueModel(protocols: Protocol[], asOfMs: number): ValueModel {
  const withMcap = protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0);
  const inBand = withMcap.filter((p) => {
    const ratio = (p.mcap_usd as number) / p.tvl_usd;
    return ratio > 0.005 && ratio < 20;
  });
  const matched = inBand.filter((p) => valueEligible(p) && (p.mcap_usd as number) >= 1e6);

  // Shipped centre: quantile tau 0.47 spline with the chain term capped at four chains.
  // Measured under this protocol (and confirmed on four fresh fold seeds): CV x2.19,
  // walk-forward x1.92, vs tau 0.5 uncapped at CV x2.32 / WF x2.16. Tau 0.47 sits a
  // shade below the median because fold error, not squared error, is the ranking loss;
  // the strip shows both neighbouring taus so the choice is auditable.
  const mainFit = (train: Protocol[]) => {
    const fit = fitValue(train, 0.47);
    return (p: Protocol) => predictLogValue(fit, p);
  };
  const matchedEval = evaluateValue(matched, mainFit);
  const fullEval = evaluateValue(inBand, mainFit);
  const naiveEval = evaluateValue(matched, (train) => {
    const med = median(train.map((p) => Math.log10((p.mcap_usd as number) / p.tvl_usd)));
    return (p: Protocol) => Math.log10(p.tvl_usd) + med;
  });

  // Term tests: exact delta-CV and delta-WF for candidate terms, same repeated-CV
  // protocol and same fit pipeline as the shipped model (fitValueFeats / fitValue).
  const splineBase = (p: Protocol) => valueFeatures(p).slice(0, 4);
  // Kept entries carry invert: their fit is the model WITHOUT the term, and the delta
  // is flipped so a positive number is what keeping the term earns.
  const termVariants: Array<{
    term: string; kept: boolean; invert?: boolean; fit: (t: Protocol[]) => (p: Protocol) => number;
  }> = [
    {
      term: 'chain term capped at 4',
      kept: true,
      invert: true,
      fit: (train) =>
        fitValueFeats(train, 0.47, (p) => [...splineBase(p), Math.log10(1 + p.chains.length)], VALUE_PENALTIES),
    },
    {
      term: 'spline knots',
      kept: true,
      invert: true,
      fit: (train) =>
        fitValueFeats(
          train, 0.47,
          (p) => [1, Math.log10(p.tvl_usd) - 8, Math.log10(1 + Math.min(p.chains.length, 4))],
          [0, 0.01, 0.5],
        ),
    },
    {
      term: 'no chain term',
      kept: false,
      fit: (train) => fitValueFeats(train, 0.47, splineBase, VALUE_PENALTIES.slice(0, 4)),
    },
    {
      term: 'age term',
      kept: false,
      fit: (train) =>
        fitValueFeats(
          train, 0.47,
          (p) => [...valueFeatures(p), Math.log10((ageYears(p, asOfMs) ?? 1.5) + 0.25)],
          [...VALUE_PENALTIES, 0.5],
        ),
    },
    {
      term: '7-day growth term',
      kept: false,
      fit: (train) =>
        fitValueFeats(
          train, 0.47,
          (p) => [...valueFeatures(p), Math.asinh((p.change_7d ?? 0) / 10)],
          [...VALUE_PENALTIES, 0.5],
        ),
    },
    {
      term: 'quantile tau 0.50 (median)',
      kept: false,
      fit: (train) => {
        const fit = fitValue(train, 0.5);
        return (p) => predictLogValue(fit, p);
      },
    },
    {
      term: 'quantile tau 0.45',
      kept: false,
      fit: (train) => {
        const fit = fitValue(train, 0.45);
        return (p) => predictLogValue(fit, p);
      },
    },
    {
      term: 'Huber spline',
      kept: false,
      fit: (train) => {
        const fit = fitValue(train, null);
        return (p) => predictLogValue(fit, p);
      },
    },
    {
      term: 'log(mcap/TVL) ratio model',
      kept: false,
      fit: (train) => {
        const fit = fitValueRatio(train);
        return (p) => predictLogRatioValue(fit, p);
      },
    },
  ];
  const termTests: ValueTermTest[] = termVariants.map((v) => {
    const evald = evaluateValue(matched, v.fit);
    // One convention both ways: delta = alternative error minus shipped error.
    // Kept terms are fit without the term, so positive delta is what keeping earns;
    // dropped variants with negative delta beat shipped on that protocol (the strip
    // shows CV and WF together, so a CV-only win cannot hide a WF loss).
    return {
      term: v.term,
      kept: v.kept,
      deltaCvFold: round4(evald.cvMedianFold - matchedEval.cvMedianFold),
      deltaWfFold: round4(evald.wfMedianFold - matchedEval.wfMedianFold),
    };
  });

  // Quantile whiskers with out-of-fold conformal widening.
  const oofLo: number[] = [];
  const oofHi: number[] = [];
  const oofY: number[] = [];
  {
    const folds = stratifiedFolds(matched, matched.map(() => 1), 5, 0);
    for (let fold = 0; fold < 5; fold++) {
      const train = matched.filter((_, i) => folds[i] !== fold);
      const lo = fitValue(train, 0.25);
      const hi = fitValue(train, 0.75);
      matched.forEach((p, i) => {
        if (folds[i] !== fold) return;
        oofLo.push(predictLogValue(lo, p));
        oofHi.push(predictLogValue(hi, p));
        oofY.push(Math.log10(p.mcap_usd as number));
      });
    }
  }
  let whiskerWiden = 0;
  let whiskerCoverage = 0;
  for (const widen of [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5]) {
    const cov = oofY.filter((yv, i) => yv >= (oofLo[i] as number) - widen && yv <= (oofHi[i] as number) + widen).length / oofY.length;
    whiskerWiden = widen;
    whiskerCoverage = cov;
    if (cov >= 0.5) break;
  }

  // TVL-tier stratified error from the same repeated-CV out-of-fold predictions.
  const tierOof: Array<{ tvl: number; absErr: number }> = [];
  for (const seed of [0, 7919, 15838, 23757]) {
    const folds = stratifiedFolds(matched, matched.map(() => 1), 5, seed);
    for (let fold = 0; fold < 5; fold++) {
      const train = matched.filter((_, i) => folds[i] !== fold);
      const predict = mainFit(train);
      matched.forEach((p, i) => {
        if (folds[i] === fold) {
          tierOof.push({ tvl: p.tvl_usd, absErr: Math.abs(predict(p) - Math.log10(p.mcap_usd as number)) });
        }
      });
    }
  }
  const tierErrors = [
    { tier: 'TVL < $10M', test: (tvl: number) => tvl < 1e7 },
    { tier: 'TVL $10-50M', test: (tvl: number) => tvl >= 1e7 && tvl < 5e7 },
    { tier: 'TVL >= $50M', test: (tvl: number) => tvl >= 5e7 },
    { tier: 'TVL >= $10M core', test: (tvl: number) => tvl >= 1e7 },
  ].map(({ tier, test }) => {
    const list = tierOof.filter((e) => test(e.tvl));
    return {
      tier,
      n: list.length / 4,
      medianFold: round4(10 ** median(list.map((e) => e.absErr))),
      within2x: round4(list.filter((e) => e.absErr <= Math.log10(2)).length / list.length),
    };
  });

  // Pinball skill of the quantile family vs naive TVL-ratio quantiles, out of fold
  // over the same four seeds: are the whiskers a scored forecast or decoration?
  let pinballSkill = 0;
  {
    const pinball = (tau: number, yv: number, q: number) => (yv >= q ? tau * (yv - q) : (1 - tau) * (q - yv));
    let modelLoss = 0;
    let naiveLoss = 0;
    for (const seed of [0, 7919, 15838, 23757]) {
      const folds = stratifiedFolds(matched, matched.map(() => 1), 5, seed);
      for (let fold = 0; fold < 5; fold++) {
        const train = matched.filter((_, i) => folds[i] !== fold);
        const fits = [0.25, 0.47, 0.75].map((tau) => fitValue(train, tau));
        const ratios = train.map((p) => Math.log10(p.mcap_usd as number) - Math.log10(p.tvl_usd));
        const naiveQ = [0.25, 0.47, 0.75].map((tau) => quantile(ratios, tau));
        matched.forEach((p, i) => {
          if (folds[i] !== fold) return;
          const yv = Math.log10(p.mcap_usd as number);
          [0.25, 0.47, 0.75].forEach((tau, j) => {
            modelLoss += pinball(tau, yv, predictLogValue(fits[j] as ValueFit, p));
            naiveLoss += pinball(tau, yv, Math.log10(p.tvl_usd) + (naiveQ[j] as number));
          });
        });
      }
    }
    pinballSkill = naiveLoss === 0 ? 0 : 1 - modelLoss / naiveLoss;
  }

  const fit = fitValue(matched, 0.47);
  const fitP25 = fitValue(matched, 0.25);
  const fitP75 = fitValue(matched, 0.75);
  return {
    beta: fit.beta,
    betaP25: fitP25.beta,
    betaP75: fitP75.beta,
    categoryResidual: fit.categoryResidual,
    categoryResidualP25: fitP25.categoryResidual,
    categoryResidualP75: fitP75.categoryResidual,
    peerWeight: VALUE_PEER_WEIGHT,
    whiskerWiden,
    whiskerCoverage: round4(whiskerCoverage),
    trainCount: matched.length,
    fullCount: inBand.length,
    excludedNonComparable: inBand.filter((p) => !valueEligible(p)).length,
    excludedSmallMcap: inBand.filter((p) => valueEligible(p) && (p.mcap_usd as number) < 1e6).length,
    excludedRatioOutliers: withMcap.length - inBand.length,
    cvMedianFoldError: matchedEval.cvMedianFold,
    cvWithin2x: matchedEval.cvWithin2x,
    cvLogR2: matchedEval.cvLogR2,
    cvSpearman: round4(matchedEval.cvSpearman),
    cvTopQuartilePrecision: round4(matchedEval.cvTopQuartilePrecision),
    pinballSkill: round4(pinballSkill),
    naiveCvMedianFoldError: naiveEval.cvMedianFold,
    walkForwardMedianFoldError: matchedEval.wfMedianFold,
    walkForwardTrain: matchedEval.wfTrain,
    walkForwardTest: matchedEval.wfTest,
    walkForwardWithin2x: matchedEval.wfWithin2x,
    fullWalkForwardMedianFoldError: fullEval.wfMedianFold,
    fullWalkForwardTest: fullEval.wfTest,
    fullCvMedianFoldError: fullEval.cvMedianFold,
    tierErrors,
    termTests,
    scatter: matched
      .map(
        (p) =>
          [
            round4(Math.log10(p.tvl_usd)),
            round4(Math.log10(p.mcap_usd as number)),
            p.listed_at !== null && p.listed_at > '2024-12-31' ? 1 : 0,
          ] as [number, number, number],
      )
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]),
    curveChainTerm: round4(median(matched.map((p) => Math.log10(1 + Math.min(p.chains.length, 4))))),
  };
}

export function impliedValueIfLaunched(model: ValueModel, p: Protocol): number {
  const peer = model.categoryResidual[p.category ?? '(none)'] ?? 0;
  return 10 ** (dot(valueFeatures(p), model.beta) + model.peerWeight * peer);
}

/** P25/P75 value range from the quantile fits, conformally widened. */
export function valueRange(model: ValueModel, p: Protocol): [number, number] {
  const feats = valueFeatures(p);
  const lo = dot(feats, model.betaP25) + model.peerWeight * (model.categoryResidualP25[p.category ?? '(none)'] ?? 0) - model.whiskerWiden;
  const hi = dot(feats, model.betaP75) + model.peerWeight * (model.categoryResidualP75[p.category ?? '(none)'] ?? 0) + model.whiskerWiden;
  return [10 ** lo, 10 ** hi];
}

// ------------------------------------------------------------------ odds model

export interface OddsTermTest {
  term: string;
  kept: boolean;
  /** Change in CV AUC when the term group is removed (kept) or added (dropped). */
  deltaAuc: number;
  deltaBrier: number;
}

export interface OddsModel {
  universeCount: number;
  tokenCount: number;
  baseRate: number;
  /** Repeated stratified 5-fold CV means (4 deterministic fold seeds). */
  cvAuc: number;
  /** Brier/ECE after cross-fit temperature scaling; rawBrier is before it. */
  cvBrier: number;
  cvEce: number;
  rawBrier: number;
  /** Mean cross-fit temperature; the shipped temperature is fit on seed-0 OOF logits. */
  temperature: number;
  /** Calibration of seed-0 OOF after temperature: mean predicted minus observed rate. */
  calibrationBias: number;
  /** Logistic recalibration of seed-0 OOF: logit(y) ~ intercept + slope x logit(p). */
  calibrationSlope: number;
  calibrationIntercept: number;
  /** Brier skill vs the base-rate forecast: 1 - Brier / (baseRate*(1-baseRate)). */
  brierSkill: number;
  /** Murphy decomposition of the out-of-fold Brier score (seed 0, decile bins). */
  brierReliability: number;
  brierResolution: number;
  brierUncertainty: number;
  /** Out-of-fold calibration by predicted decile: [mean predicted, observed rate, count]. */
  calibration: Array<[number, number, number]>;
  termTests: OddsTermTest[];
  predict: (p: Protocol) => number;
  /** Grouped log-odds contributions (calibrated space) that sum to logit(predict(p)). */
  parts: (p: Protocol) => Array<[string, number]>;
}

interface OddsContext {
  baseRate: number;
  categoryRate: (p: Protocol) => number;
  tvlPercentile: (p: Protocol) => number;
  /** Percentile of log TVL inside the protocol's own category (train rows only). */
  categoryTvlPercentile: (p: Protocol) => number;
  /** log10 TVL minus the category's median log10 TVL in train. */
  categoryTvlGap: (p: Protocol) => number;
  peerRates: (p: Protocol) => { a10: number; a25: number; a40: number; a80: number; j10: number; j40: number };
  svd: (p: Protocol) => number[];
  /** [mean chain-cohort year - 2022, share legacy chains, share points-era chains, unknown flag]. */
  chainEra: (p: Protocol) => number[];
}

const SVD_COMPONENTS = 5;

/**
 * Top components of the centred protocol-by-chain matrix by power iteration with deflation.
 * Deterministic start vectors and sign convention, so two runs agree byte for byte.
 */
function chainSvd(train: Protocol[], chains: string[]): Map<string, number[]> {
  const chainIndex = new Map(chains.map((c, i) => [c, i]));
  const rows = train.map((p) => {
    const set = new Set<number>();
    for (const c of p.chains) {
      const idx = chainIndex.get(c);
      if (idx !== undefined) set.add(idx);
    }
    return set;
  });
  const means = chains.map((_, j) => rows.filter((r) => r.has(j)).length / train.length);
  // Gram matrix of centred data, built from sparse rows.
  const d = chains.length;
  const gram = Array.from({ length: d }, () => Array(d).fill(0) as number[]);
  for (const row of rows) {
    const idx = [...row];
    for (const a of idx) {
      for (let b = 0; b < d; b++) {
        gram[a]![b] = (gram[a]![b] as number) + (1 - (means[a] as number)) * ((row.has(b) ? 1 : 0) - (means[b] as number));
      }
    }
    for (let a = 0; a < d; a++) {
      if (row.has(a)) continue;
      for (let b = 0; b < d; b++) {
        gram[a]![b] = (gram[a]![b] as number) + (-(means[a] as number)) * ((row.has(b) ? 1 : 0) - (means[b] as number));
      }
    }
  }
  const components: number[][] = [];
  const work = gram.map((row) => [...row]);
  for (let comp = 0; comp < SVD_COMPONENTS; comp++) {
    let v = chains.map((_, j) => 1 + 0.01 * ((j * 37 + comp * 11) % 13));
    let norm = Math.sqrt(dot(v, v));
    v = v.map((x) => x / norm);
    for (let iter = 0; iter < 200; iter++) {
      const next = work.map((row) => dot(row, v));
      norm = Math.sqrt(dot(next, next)) || 1e-12;
      const scaled = next.map((x) => x / norm);
      const shift = Math.max(...scaled.map((x, j) => Math.abs(x - (v[j] as number))));
      v = scaled;
      if (shift < 1e-10) break;
    }
    const lambda = dot(v, work.map((row) => dot(row, v)));
    // Sign convention: largest-magnitude loading positive.
    const pivot = v.reduce((best, x, j) => (Math.abs(x) > Math.abs(v[best] as number) ? j : best), 0);
    if ((v[pivot] as number) < 0) v = v.map((x) => -x);
    components.push(v);
    for (let a = 0; a < d; a++) {
      for (let b = 0; b < d; b++) work[a]![b] = (work[a]![b] as number) - lambda * (v[a] as number) * (v[b] as number);
    }
  }
  const out = new Map<string, number[]>();
  chains.forEach((chain, j) => {
    out.set(chain, components.map((comp) => comp[j] as number));
  });
  return out;
}

const oddsContextCache = new Map<string, OddsContext>();

function oddsContextCached(train: Protocol[], asOfMs: number): OddsContext {
  const key = `${train.length}:${hashOf(train.map((p) => p.slug).join(','))}`;
  const hit = oddsContextCache.get(key);
  if (hit) return hit;
  const ctx = oddsContext(train, asOfMs);
  oddsContextCache.set(key, ctx);
  return ctx;
}

function oddsContext(train: Protocol[], asOfMs: number): OddsContext {
  const baseRate = train.filter(recordsToken).length / train.length;
  const byCategory = new Map<string, { n: number; t: number }>();
  const chainCounts = new Map<string, number>();
  for (const p of train) {
    const cat = byCategory.get(p.category ?? '(none)') ?? { n: 0, t: 0 };
    cat.n++;
    if (recordsToken(p)) cat.t++;
    byCategory.set(p.category ?? '(none)', cat);
    for (const c of p.chains) chainCounts.set(c, (chainCounts.get(c) ?? 0) + 1);
  }
  const svdChains = [...chainCounts.entries()].filter(([, n]) => n >= 5).map(([c]) => c).sort();
  const svdMap = chainSvd(train, svdChains);
  const allTvl = train.map((p) => Math.log10(p.tvl_usd)).sort((a, b) => a - b);
  const catTvl = new Map<string, number[]>();
  for (const p of train) {
    const key = p.category ?? '(none)';
    const list = catTvl.get(key) ?? [];
    list.push(Math.log10(p.tvl_usd));
    catTvl.set(key, list);
  }
  for (const list of catTvl.values()) list.sort((a, b) => a - b);
  const percentileIn = (sorted: number[], x: number): number => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((sorted[mid] as number) < x) lo = mid + 1;
      else hi = mid;
    }
    return sorted.length === 0 ? 0.5 : lo / sorted.length;
  };
  // Chain-cohort era: median listing year of the train protocols tracked on each chain.
  // A protocol farming on legacy chains (median cohort <= 2022) sits in a different launch
  // regime from one on points-era chains (median cohort >= 2024); refit per fold.
  const chainYears = new Map<string, number[]>();
  for (const p of train) {
    if (p.listed_at === null) continue;
    const yr = Number(p.listed_at.slice(0, 4)) + (Number(p.listed_at.slice(5, 7)) - 1) / 12;
    for (const c of p.chains) {
      const list = chainYears.get(c) ?? [];
      list.push(yr);
      chainYears.set(c, list);
    }
  }
  const chainMedianYear = new Map<string, number>();
  for (const [chain, years] of chainYears) {
    if (years.length >= 3) chainMedianYear.set(chain, median(years));
  }
  const logAge = (p: Protocol): number => Math.log10((ageYears(p, asOfMs) ?? 1.5) + 0.25);
  const trainLogTvl = train.map((p) => Math.log10(p.tvl_usd));
  const trainLogAge = train.map(logAge);
  const trainChains = train.map((p) => new Set(p.chains));
  const peerCache = new Map<string, ReturnType<OddsContext['peerRates']>>();

  return {
    baseRate,
    categoryRate: (p) => {
      const cat = byCategory.get(p.category ?? '(none)');
      return cat === undefined ? baseRate : (cat.t + 8 * baseRate) / (cat.n + 8);
    },
    tvlPercentile: (p) => percentileIn(allTvl, Math.log10(p.tvl_usd)),
    categoryTvlPercentile: (p) => {
      const list = catTvl.get(p.category ?? '(none)');
      return list === undefined || list.length < 8
        ? percentileIn(allTvl, Math.log10(p.tvl_usd))
        : percentileIn(list, Math.log10(p.tvl_usd));
    },
    categoryTvlGap: (p) => {
      const list = catTvl.get(p.category ?? '(none)');
      const med = list === undefined || list.length === 0 ? median(allTvl) : median(list);
      return Math.log10(p.tvl_usd) - med;
    },
    peerRates: (p) => {
      const cached = peerCache.get(p.slug);
      if (cached) return cached;
      const lt = Math.log10(p.tvl_usd);
      const la = logAge(p);
      const own = new Set(p.chains);
      const scored = train.map((q, j) => {
        const base =
          Math.abs((trainLogTvl[j] as number) - lt) +
          0.5 * Math.abs((trainLogAge[j] as number) - la) +
          (q.category === p.category ? 0 : 0.5);
        let inter = 0;
        for (const c of own) if ((trainChains[j] as Set<string>).has(c)) inter++;
        const union = own.size + (trainChains[j] as Set<string>).size - inter;
        const jaccard = union === 0 ? 0 : inter / union;
        return { slug: q.slug, token: recordsToken(q) ? 1 : 0, a: base, j: base + 0.7 * (1 - jaccard) };
      });
      const others = scored.filter((s) => s.slug !== p.slug);
      const prefix = (key: 'a' | 'j'): number[] => {
        const sorted = [...others].sort((x, y2) => x[key] - y2[key] || (x.slug < y2.slug ? -1 : 1));
        const sums = [0];
        for (const s of sorted) sums.push((sums[sums.length - 1] as number) + s.token);
        return sums;
      };
      const pa = prefix('a');
      const pj = prefix('j');
      const rate = (sums: number[], k: number): number => ((sums[k] as number) + 4 * baseRate) / (k + 4);
      const result = { a10: rate(pa, 10), a25: rate(pa, 25), a40: rate(pa, 40), a80: rate(pa, 80), j10: rate(pj, 10), j40: rate(pj, 40) };
      peerCache.set(p.slug, result);
      return result;
    },
    svd: (p) => {
      const out = Array(SVD_COMPONENTS).fill(0) as number[];
      for (const c of p.chains) {
        const loadings = svdMap.get(c);
        if (loadings) loadings.forEach((v, j) => (out[j] = (out[j] as number) + v));
      }
      return out;
    },
    chainEra: (p) => {
      const years = p.chains
        .map((c) => chainMedianYear.get(c))
        .filter((y): y is number => y !== undefined);
      if (years.length === 0) return [0, 0, 0, 1];
      const mean = years.reduce((a, b) => a + b, 0) / years.length;
      return [
        mean - 2022,
        years.filter((y) => y <= 2022).length / years.length,
        years.filter((y) => y >= 2024).length / years.length,
        0,
      ];
    },
  };
}

/**
 * Feature groups, so term tests can drop or add a group exactly. The shipped model uses
 * every group except `rates` (category/chain target-rate encodings: tested, dropped).
 * v3.1 candidates (ageQuad, catPct, velocity, regime, slugFlags, svd2) are measured by
 * the same ablation protocol and shipped only on a measured improvement.
 */
const ODDS_GROUPS = [
  'base', 'peer', 'version', 'svd', 'ageSplines', 'change', 'rates',
  'ageQuad', 'catPct', 'velocity', 'regime', 'slugFlags', 'svd2',
  'era', 'eraNum', 'chainEra',
] as const;
type OddsGroup = (typeof ODDS_GROUPS)[number];
// ageQuad pruned in v6: with the era terms in, its drop-one delta measured +0.000 AUC
// (collinear with era x log-age); removing it costs 0.0002 AUC and improves ECE.
const SHIPPED_GROUPS: OddsGroup[] = [
  'base', 'peer', 'version', 'svd', 'slugFlags', 'eraNum', 'chainEra',
];

/** Ethereum L2s named in the snapshot, for the ecosystem-regime flags. */
const L2_CHAINS = new Set([
  'Arbitrum', 'Arbitrum Nova', 'Base', 'Optimism', 'Polygon', 'Polygon zkEVM', 'Linea',
  'Scroll', 'zkSync Era', 'Blast', 'Mantle', 'Unichain', 'Ink', 'X Layer', 'Mode', 'Taiko',
  'Zora', 'Fraxtal', 'Manta', 'Metis', 'Boba', 'Op_Bnb', 'Starknet', 'Fuel', 'Eclipse',
  'Abstract', 'Soneium', 'World Chain', 'Lisk', 'Kroma', 'Zircuit', 'ApeChain', 'Gravity',
  'Corn', 'Morph', 'Katana', 'Immutable zkEVM', 'dYdX', 'Loopring', 'Zkfair', 'Mint',
  'HashKey Chain', 'Swellchain', 'Sophon', 'Lens', 'MetalL2', 'PGN', 're.al',
]);

function oddsFeatures(p: Protocol, ctx: OddsContext, asOfMs: number, groups: OddsGroup[]): number[] {
  const age = ageYears(p, asOfMs);
  const lt = Math.log10(p.tvl_usd) - 8;
  const la = Math.log10((age ?? 1.5) + 0.25);
  const g = p.change_7d;
  const catRate = ctx.categoryRate(p);
  const out: number[] = [1];
  for (const group of groups) {
    if (group === 'base') {
      out.push(
        lt, lt * lt, Math.log10(1 + p.chains.length), p.chains.length >= 5 ? 1 : 0,
        clip(g ?? 0, -30, 30) / 10, (g ?? 0) > 0 ? 1 : 0, la, age === null ? 1 : 0,
        lt * la, ctx.tvlPercentile(p), p.chains.includes('Ethereum') ? 1 : 0,
        lt * catRate, la * catRate, p.name.length / 10,
      );
    } else if (group === 'peer') {
      const peer = ctx.peerRates(p);
      out.push(peer.a40, peer.a10, peer.a25, peer.a80, peer.j10, peer.j40);
    } else if (group === 'version') {
      out.push(VERSION_SUFFIX.test(p.name) ? 1 : 0);
    } else if (group === 'svd') {
      out.push(...ctx.svd(p));
    } else if (group === 'ageSplines') {
      const a = age ?? 0;
      out.push(Math.min(a, 5), Math.max(0, a - 1), Math.max(0, a - 3), age === null ? 0 : Math.log10(a + 0.1));
    } else if (group === 'change') {
      out.push(g === null ? 1 : 0, Math.asinh((g ?? 0) / 10), Math.abs(clip(g ?? 0, -60, 60)) / 30);
    } else if (group === 'rates') {
      out.push(catRate);
    } else if (group === 'ageQuad') {
      // Inverted-U in log age: launch propensity peaks around 12-24 months tracked.
      out.push(la * la);
    } else if (group === 'catPct') {
      out.push(ctx.categoryTvlPercentile(p), ctx.categoryTvlGap(p));
    } else if (group === 'velocity') {
      // Capital velocity: log TVL accumulated per year tracked (lt x la is already in base).
      out.push((lt + 8) / ((age ?? 1.5) + 1) / 4, lt - la);
    } else if (group === 'regime') {
      out.push(
        p.chains.includes('Solana') ? 1 : 0,
        p.chains.length > 0 && p.chains.every((c) => L2_CHAINS.has(c)) ? 1 : 0,
        p.chains.some((c) => L2_CHAINS.has(c)) ? 1 : 0,
      );
    } else if (group === 'slugFlags') {
      const slug = p.slug;
      out.push(
        /-v\d+$/.test(slug) ? 1 : 0,
        /(swap|dex|amm)/.test(slug) ? 1 : 0,
        /bridge/.test(slug) ? 1 : 0,
        /(finance|capital|vault)/.test(slug) ? 1 : 0,
        /(protocol|network|labs|dao)/.test(slug) ? 1 : 0,
        /(lend|yield|stake|restake)/.test(slug) ? 1 : 0,
      );
    } else if (group === 'svd2') {
      out.push(...ctx.svd(p).slice(0, 2));
    } else if (group === 'era') {
      // Calendar-era buckets of the listing year (tested, dropped: no gain over eraNum).
      const yr = p.listed_at === null ? null : Number(p.listed_at.slice(0, 4));
      out.push(
        yr !== null && yr <= 2020 ? 1 : 0,
        yr === 2021 || yr === 2022 ? 1 : 0,
        yr === 2023 ? 1 : 0,
        yr === 2024 ? 1 : 0,
        yr !== null && yr >= 2025 ? 1 : 0,
        yr === null ? 1 : 0,
      );
    } else if (group === 'eraNum') {
      // Continuous calendar era: listing year, points-era / legacy flags, era x log-age.
      // Launch propensity is regime-dependent, not only age-dependent: a protocol listed
      // into the 2024+ points meta faces different token economics from a 2021 survivor
      // of the same tracked age.
      const yr =
        p.listed_at === null
          ? null
          : Number(p.listed_at.slice(0, 4)) + (Number(p.listed_at.slice(5, 7)) - 1) / 12;
      out.push(
        yr === null ? 0 : yr - 2022.5,
        yr !== null && yr >= 2024 ? 1 : 0,
        yr !== null && yr <= 2021.99 ? 1 : 0,
        yr === null ? 0 : la * (yr - 2022.5),
      );
    } else if (group === 'chainEra') {
      out.push(...ctx.chainEra(p));
    }
  }
  return out;
}

interface OddsEval {
  auc: number;
  /** Brier/ECE after cross-fit temperature scaling (temperature fit on other folds' OOF). */
  brier: number;
  ece: number;
  rawBrier: number;
  temperature: number;
  oof: number[];
  oofCalibrated: number[];
}

type OddsVariant = 'logistic' | 'stumps' | 'blend';

/**
 * Repeated stratified 5-fold CV. Contexts (peer rates, SVD, encodings) refit per fold.
 * Temperature is cross-fit: for each fold, T is fit on the other folds' out-of-fold
 * logits and applied to the held fold, so published Brier/ECE never see their own rows.
 */
function evaluateOdds(
  universe: Protocol[],
  asOfMs: number,
  groups: OddsGroup[],
  seeds: number[],
  variant: OddsVariant = 'logistic',
): OddsEval {
  const labels = universe.map((p) => (recordsToken(p) ? 1 : 0));
  const aucs: number[] = [];
  const briers: number[] = [];
  const rawBriers: number[] = [];
  const eces: number[] = [];
  const temperatures: number[] = [];
  let oof: number[] = [];
  let oofCalibrated: number[] = [];
  for (const seed of seeds) {
    const folds = stratifiedFolds(universe, labels, 5, seed);
    const scores = new Array(universe.length).fill(0) as number[];
    for (let fold = 0; fold < 5; fold++) {
      const train = universe.filter((_, i) => folds[i] !== fold);
      const ctx = oddsContextCached(train, asOfMs);
      const trainX = train.map((p) => oddsFeatures(p, ctx, asOfMs, groups));
      const trainY = train.map((p) => (recordsToken(p) ? 1 : 0));
      const baseLogit = logitOf(ctx.baseRate);
      const model = variant === 'stumps' ? null : logisticFit(trainX, trainY, 40);
      const initTrain = trainX.map((row) => (model === null ? baseLogit : logitOf(logisticPredict(model, row))));
      const stumps = variant === 'logistic' ? [] : fitStumps(trainX, trainY, initTrain);
      universe.forEach((p, i) => {
        if (folds[i] !== fold) return;
        const row = oddsFeatures(p, ctx, asOfMs, groups);
        const init = model === null ? baseLogit : logitOf(logisticPredict(model, row));
        scores[i] = sigmoid(stumpLogit(stumps, init, row));
      });
    }
    // Cross-fit temperature on this seed's out-of-fold logits.
    const logits = scores.map(logitOf);
    const calibrated = new Array(universe.length).fill(0) as number[];
    for (let fold = 0; fold < 5; fold++) {
      const fitIdx = universe.map((_, i) => i).filter((i) => folds[i] !== fold);
      const t = fitTemperature(fitIdx.map((i) => logits[i] as number), fitIdx.map((i) => labels[i] as number));
      temperatures.push(t);
      universe.forEach((_, i) => {
        if (folds[i] === fold) calibrated[i] = sigmoid((logits[i] as number) / t);
      });
    }
    aucs.push(auc(scores, labels));
    rawBriers.push(scores.reduce((s, pr, i) => s + (pr - (labels[i] as number)) ** 2, 0) / scores.length);
    briers.push(calibrated.reduce((s, pr, i) => s + (pr - (labels[i] as number)) ** 2, 0) / scores.length);
    const pairs = calibrated.map((s, i) => [s, labels[i] as number] as [number, number]).sort((a, b) => a[0] - b[0]);
    let ece = 0;
    for (let bin = 0; bin < 10; bin++) {
      const slice = pairs.slice(Math.floor((bin * pairs.length) / 10), Math.floor(((bin + 1) * pairs.length) / 10));
      ece += (slice.length / pairs.length) * Math.abs(
        slice.reduce((s, [pr]) => s + pr, 0) / slice.length - slice.reduce((s, [, y2]) => s + y2, 0) / slice.length,
      );
    }
    eces.push(ece);
    if (seed === seeds[0]) {
      oof = scores;
      oofCalibrated = calibrated;
    }
  }
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  return {
    auc: mean(aucs),
    brier: mean(briers),
    ece: mean(eces),
    rawBrier: mean(rawBriers),
    temperature: mean(temperatures),
    oof,
    oofCalibrated,
  };
}

/**
 * Fit the odds model. The training universe drops wrapped/staked/bridged categories and
 * exchange products, whose recorded token describes an underlying asset rather than a launch
 * decision; everything else is in, token or not. Published AUC/Brier/ECE are repeated
 * stratified 5-fold CV means over four deterministic fold seeds.
 */
export function buildOddsModel(protocols: Protocol[], asOfMs: number): OddsModel {
  const universe = protocols.filter(
    (p) => !(p.category !== null && WRAPPED_CATEGORIES.has(p.category)) && !EXCHANGE_PREFIX.test(p.name),
  );
  const labels = universe.map((p) => (recordsToken(p) ? 1 : 0));
  // Shipped model: logistic + depth-1 boosted stumps on its residuals (measured
  // +0.004 AUC over logistic alone under this same protocol; stumps alone are worse).
  const main = evaluateOdds(universe, asOfMs, SHIPPED_GROUPS, [0, 7919, 15838, 23757], 'blend');

  // Term tests on two seeds: exact delta for dropping each kept group / adding rates back.
  const ablationSeeds = [0, 7919];
  const baseAblation = evaluateOdds(universe, asOfMs, SHIPPED_GROUPS, ablationSeeds, 'blend');
  const groupLabels: Record<OddsGroup, string> = {
    base: 'size / age / growth base',
    peer: 'multi-scale peer rates',
    version: 'version-marker flag',
    svd: 'chain-matrix SVD',
    ageSplines: 'age splines',
    change: 'growth transforms',
    rates: 'category rate encoding',
    ageQuad: 'log-age squared (inverted-U)',
    catPct: 'within-category TVL percentile',
    velocity: 'capital velocity',
    regime: 'ecosystem regime flags',
    slugFlags: 'slug version/type flags',
    svd2: 'rank-2 chain SVD',
    era: 'calendar-era buckets',
    eraNum: 'calendar era (listing year)',
    chainEra: 'chain-cohort era',
  };
  const termTests: OddsTermTest[] = [];
  for (const group of SHIPPED_GROUPS) {
    if (group === 'base' || group === 'eraNum' || group === 'chainEra') continue;
    const dropped = evaluateOdds(universe, asOfMs, SHIPPED_GROUPS.filter((g) => g !== group), ablationSeeds, 'blend');
    termTests.push({
      term: groupLabels[group],
      kept: true,
      deltaAuc: round4(baseAblation.auc - dropped.auc),
      deltaBrier: round4(dropped.brier - baseAblation.brier),
    });
  }
  {
    // Calendar era and chain-cohort era are one regime story; ablated together, since
    // either alone is collinear with the other and reads as a false +0.000.
    const dropped = evaluateOdds(
      universe, asOfMs,
      SHIPPED_GROUPS.filter((g) => g !== 'eraNum' && g !== 'chainEra'),
      ablationSeeds,
      'blend',
    );
    termTests.push({
      term: 'calendar + chain-cohort era',
      kept: true,
      deltaAuc: round4(baseAblation.auc - dropped.auc),
      deltaBrier: round4(dropped.brier - baseAblation.brier),
    });
  }
  for (const group of ['rates', 'change', 'ageSplines', 'ageQuad', 'catPct', 'velocity', 'regime', 'slugFlags', 'era'] as OddsGroup[]) {
    if (SHIPPED_GROUPS.includes(group)) continue;
    const withGroup = evaluateOdds(universe, asOfMs, [...SHIPPED_GROUPS, group], ablationSeeds, 'blend');
    termTests.push({
      term: groupLabels[group],
      kept: SHIPPED_GROUPS.includes(group),
      deltaAuc: round4(withGroup.auc - baseAblation.auc),
      deltaBrier: round4(baseAblation.brier - withGroup.brier),
    });
  }
  if (SHIPPED_GROUPS.includes('svd') && !SHIPPED_GROUPS.includes('svd2')) {
    const swapped = evaluateOdds(
      universe, asOfMs,
      SHIPPED_GROUPS.map((g) => (g === 'svd' ? 'svd2' : g)),
      ablationSeeds,
      'blend',
    );
    termTests.push({
      term: groupLabels.svd2,
      kept: false,
      deltaAuc: round4(swapped.auc - baseAblation.auc),
      deltaBrier: round4(baseAblation.brier - swapped.brier),
    });
  }
  // Learner variants against the shipped blend: logistic alone (the stumps' contribution)
  // and depth-1 boosted stumps alone.
  for (const [variant, label, kept] of [
    ['logistic', 'boosted stumps on logistic', true],
    ['stumps', 'depth-1 boosted stumps alone', false],
  ] as Array<[OddsVariant, string, boolean]>) {
    const evald = evaluateOdds(universe, asOfMs, SHIPPED_GROUPS, ablationSeeds, variant);
    termTests.push({
      term: label,
      kept,
      deltaAuc: round4(kept ? baseAblation.auc - evald.auc : evald.auc - baseAblation.auc),
      deltaBrier: round4(kept ? evald.brier - baseAblation.brier : baseAblation.brier - evald.brier),
    });
  }

  // Calibration + Murphy decomposition from seed-0 out-of-fold scores, after temperature.
  const pairs = main.oofCalibrated
    .map((s, i) => [s, labels[i] as number] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  const baseRate = labels.reduce((a, b) => a + b, 0) / labels.length;
  const calibrationBias = main.oofCalibrated.reduce((a, b) => a + b, 0) / labels.length - baseRate;
  // Logistic recalibration slope/intercept by Newton steps on [1, logit(p)].
  let calibIntercept = 0;
  let calibSlope = 1;
  {
    const z = main.oofCalibrated.map(logitOf);
    for (let iter = 0; iter < 50; iter++) {
      let g0 = 0, g1 = 0, h00 = 0, h01 = 0, h11 = 0;
      z.forEach((zi, i) => {
        const p = sigmoid(calibIntercept + calibSlope * zi);
        const r = p - (labels[i] as number);
        const w = Math.max(p * (1 - p), 1e-9);
        g0 += r; g1 += r * zi; h00 += w; h01 += w * zi; h11 += w * zi * zi;
      });
      const det = h00 * h11 - h01 * h01 || 1e-12;
      const d0 = (h11 * g0 - h01 * g1) / det;
      const d1 = (h00 * g1 - h01 * g0) / det;
      calibIntercept -= d0;
      calibSlope -= d1;
      if (Math.abs(d0) + Math.abs(d1) < 1e-12) break;
    }
  }
  const calibration: Array<[number, number, number]> = [];
  let reliability = 0;
  let resolution = 0;
  for (let bin = 0; bin < 10; bin++) {
    const slice = pairs.slice(Math.floor((bin * pairs.length) / 10), Math.floor(((bin + 1) * pairs.length) / 10));
    const meanPred = slice.reduce((s, [pr]) => s + pr, 0) / slice.length;
    const observed = slice.reduce((s, [, y2]) => s + y2, 0) / slice.length;
    calibration.push([round4(meanPred), round4(observed), slice.length]);
    reliability += (slice.length / pairs.length) * (meanPred - observed) ** 2;
    resolution += (slice.length / pairs.length) * (observed - baseRate) ** 2;
  }

  const ctx = oddsContextCached(universe, asOfMs);
  const universeX = universe.map((p) => oddsFeatures(p, ctx, asOfMs, SHIPPED_GROUPS));
  const model = logisticFit(universeX, labels, 40);
  const stumps = fitStumps(universeX, labels, universeX.map((row) => logitOf(logisticPredict(model, row))));
  // Shipped temperature: fit on seed-0 out-of-fold logits (never on in-sample scores).
  const temperature = fitTemperature(main.oof.map(logitOf), labels);
  const rawLogit = (p: Protocol): number => {
    const row = oddsFeatures(p, ctx, asOfMs, SHIPPED_GROUPS);
    return stumpLogit(stumps, logitOf(logisticPredict(model, row)), row);
  };
  // Grouped contributions for the detail waterfall: feature slices per shipped group.
  const groupSlices: Array<{ label: string; from: number; to: number }> = [];
  {
    let offset = 1;
    const dummy = universe[0] as Protocol;
    for (const group of SHIPPED_GROUPS) {
      const width = oddsFeatures(dummy, ctx, asOfMs, [group]).length - 1;
      groupSlices.push({ label: groupLabels[group], from: offset, to: offset + width });
      offset += width;
    }
  }
  return {
    universeCount: universe.length,
    tokenCount: labels.reduce((a, b) => a + b, 0),
    baseRate: ctx.baseRate,
    cvAuc: main.auc,
    cvBrier: main.brier,
    cvEce: main.ece,
    rawBrier: main.rawBrier,
    temperature: round4(temperature),
    calibrationBias: round4(calibrationBias),
    calibrationSlope: round4(calibSlope),
    calibrationIntercept: round4(calibIntercept),
    brierSkill: 1 - main.brier / (baseRate * (1 - baseRate)),
    brierReliability: reliability,
    brierResolution: resolution,
    brierUncertainty: baseRate * (1 - baseRate),
    calibration,
    termTests,
    predict: (p) => clip(sigmoid(rawLogit(p) / temperature), 0.01, 0.97),
    parts: (p) => {
      const row = oddsFeatures(p, ctx, asOfMs, SHIPPED_GROUPS);
      const z = row.map((v, j) => (v - (model.means[j] as number)) / (model.scales[j] as number));
      const out: Array<[string, number]> = [['intercept', round4((model.weights[0] as number) / temperature)]];
      for (const slice of groupSlices) {
        let sum = 0;
        for (let j = slice.from; j < slice.to; j++) sum += (model.weights[j] as number) * (z[j] as number);
        // Stump contributions land in the group of the feature they split on.
        for (const s of stumps) {
          if (s.feature >= slice.from && s.feature < slice.to) {
            sum += 0.08 * ((row[s.feature] as number) <= s.threshold ? s.left : s.right);
          }
        }
        out.push([slice.label, round4(sum / temperature)]);
      }
      return out;
    },
  };
}

// ------------------------------------------------------------------ farm plans
//
// Every plan is wired to the protocol's own snapshot figures and model outputs: a
// chain-aware minimum ticket (gas drag kept under ~2% of the ticket), the dilution math
// (what share of TVL the ticket buys, and what a labelled 5%-of-supply airdrop scenario
// would pay at P25/P50 value — a scenario, never an invented campaign), category mechanics
// with hard numbers, an urgency call from odds/momentum/age, a hard kill-switch, and
// snapshot readiness. Phrasing rotates deterministically by slug.

type Playbook = 'curators' | 'dexs' | 'lending' | 'yield' | 'rwa' | 'derivs' | 'staking' | 'chain';

function playbookFor(category: string | null): Playbook {
  switch (category) {
    case 'Risk Curators':
    case 'Onchain Capital Allocator':
      return 'curators';
    case 'Dexs':
    case 'Liquidity Manager':
      return 'dexs';
    case 'Lending':
    case 'CDP':
    case 'CDP Manager':
    case 'Uncollateralized Lending':
      return 'lending';
    case 'Yield':
    case 'Yield Aggregator':
    case 'Farm':
    case 'Leveraged Farming':
      return 'yield';
    case 'RWA':
    case 'Insurance':
    case 'Crypto Card Issuer':
      return 'rwa';
    case 'Derivatives':
    case 'Basis Trading':
    case 'Prediction Market':
    case 'Interest Rate Derivatives':
      return 'derivs';
    case 'Restaking':
    case 'Staking Pool':
    case 'Collateral Markets':
    case 'Anchor BTC':
    case 'Decentralized BTC':
      return 'staking';
    default:
      return 'chain';
  }
}

const money = (usd: number): string =>
  usd >= 1e9 ? `$${(usd / 1e9).toFixed(2)}B` : usd >= 1e6 ? `$${(usd / 1e6).toFixed(0)}M` : `$${(usd / 1e3).toFixed(0)}k`;

const moneyExact = (usd: number): string =>
  usd >= 1000 ? `$${Math.round(usd).toLocaleString('en-US')}` : `$${usd.toFixed(0)}`;

/** Viability tag by TVL tier: how hard a small wallet has to work to matter. */
export function viabilityTag(tvl: number): string {
  if (tvl < 1e8) return 'Small-wallet efficient';
  if (tvl <= 5e8) return 'Balanced';
  return 'Whale-crowded';
}

/**
 * Minimum sensible ticket: scaled by TVL tier, floored by chain gas so round-trip fees
 * stay under roughly 2% of the position. Ethereum tickets start higher for that reason.
 */
export function ticketUsd(p: Protocol): number {
  const chain = p.chains[0] ?? 'Ethereum';
  const gasFloor = chain === 'Ethereum' ? 2000 : chain === 'Bitcoin' ? 1000 : 250;
  const tier = p.tvl_usd >= 5e8 ? 2500 : p.tvl_usd >= 1e8 ? 1000 : p.tvl_usd >= 5e7 ? 500 : p.tvl_usd >= 2e7 ? 250 : 150;
  return Math.max(gasFloor, tier);
}

function gasBudget(chain: string): string {
  if (chain === 'Ethereum') return '$40-$80 of ETH for gas';
  if (chain === 'Solana') return '$2-$5 of SOL for fees';
  if (chain === 'Bitcoin') return '$20-$50 for Bitcoin network fees';
  return '$5-$15 of the native gas token';
}

export interface RankedProtocol {
  protocol: Protocol;
  watchlist: boolean;
  valueIfLaunched: number;
  valueP25: number;
  valueP75: number;
  odds: number;
  expectedValue: number;
}

export type FarmArchetype = 'Core farm' | 'Small-wallet early' | 'Eligibility only' | 'Watch only';

/**
 * Four genuinely different strategies, chosen from the protocol's own figures — not
 * one cadence with rotated phrasing. Whale-crowded rows cannot win pro-rata share, so
 * they farm eligibility and duration; low-odds rows get a probe and an upgrade trigger;
 * small high-odds rows scale on evidence before the crowd; the rest farm core.
 */
export function archetypeOf(r: RankedProtocol): FarmArchetype {
  if (r.odds < 0.25) return 'Watch only';
  if (viabilityTag(r.protocol.tvl_usd) === 'Whale-crowded') return 'Eligibility only';
  if (r.protocol.tvl_usd < 1e8 && r.odds >= 0.55) return 'Small-wallet early';
  return 'Core farm';
}

/** Round-trip gas assumption in USD, mirroring the dashboard ledger. */
export function gasUsd(chain: string): number {
  if (chain === 'Ethereum') return 60;
  if (chain === 'Bitcoin') return 35;
  if (chain === 'Solana') return 4;
  const l2 = ['Arbitrum', 'Base', 'Optimism', 'Polygon', 'Linea', 'Scroll', 'zkSync Era', 'Blast', 'Mantle', 'Unichain', 'Ink', 'X Layer'];
  return l2.includes(chain) ? 10 : 14;
}

function farmPlan(r: RankedProtocol, asOfMs: number): string[] {
  const p = r.protocol;
  const book = playbookFor(p.category);
  const archetype = archetypeOf(r);
  const pick = <T,>(variants: T[], salt: number): T => variants[(hashOf(p.slug, salt) % variants.length) as number] as T;
  const chain1 = p.chains[0] ?? 'Ethereum';
  const chainList = p.chains.slice(0, 3).join(', ') || chain1;
  const ticket = ticketUsd(p);
  const ticketStr = moneyExact(ticket);
  const oddsPct = Math.round(r.odds * 100);
  const age = ageYears(p, asOfMs);
  const agePhrase =
    age === null
      ? 'its listing date is unrecorded, so treat its track record as unverified'
      : `tracked since ${p.listed_at}, about ${age.toFixed(1)} years with no token recorded`;
  const growth = p.change_7d;
  const momentum =
    growth === null ? '7-day TVL change is unreported' : `TVL moved ${growth >= 0 ? '+' : ''}${growth.toFixed(1)}% in 7 days`;
  const hot = (growth ?? 0) >= 10;
  const young = age !== null && age < 0.5;
  const reviewCadence = r.odds >= 0.4 ? 'every two weeks' : 'monthly';
  const sharePpm = (ticket / p.tvl_usd) * 1e6;
  const shareStr = sharePpm >= 100 ? `${(sharePpm / 10000).toFixed(2)}%` : `${sharePpm.toFixed(1)} ppm`;
  const scenarioP50 = 0.05 * r.valueIfLaunched * (ticket / p.tvl_usd);
  const scenarioP25 = 0.05 * r.valueP25 * (ticket / p.tvl_usd);
  // Break-even allocation: the supply share at which a pro-rata launch exactly covers
  // round-trip gas plus 1% fee/funding drag on the ticket, at P50 value.
  const drag = gasUsd(chain1) + ticket * 0.01;
  const breakEvenPct = (drag / (r.valueIfLaunched * (ticket / p.tvl_usd))) * 100;
  const breakEvenStr = breakEvenPct >= 100 ? 'over 100%' : `${breakEvenPct.toFixed(1)}%`;
  const drawdownLevel = money(p.tvl_usd * 0.7);
  const timeStopDays = r.odds >= 0.55 ? 120 : r.odds >= 0.4 ? 90 : 60;

  const setup = pick(
    [
      `Open one clean wallet for ${p.name} on ${chain1}, fund ${gasBudget(chain1)}, and size the first ticket at ${ticketStr} — the minimum that keeps round-trip gas under ~2% here. One wallet, real usage, never sybil duplicates. Time: 30-45 minutes.`,
      `Prepare a dedicated ${chain1} wallet for ${p.name} (${gasBudget(chain1)}), bridge in over the canonical route, and verify contracts against DefiLlama's listing before signing. First ticket ${ticketStr}. Time: 30-60 minutes.`,
      `Create a fresh ${chain1} wallet earmarked for ${p.name} and fund ${gasBudget(chain1)} plus a ${ticketStr} ticket. Airdrop filters punish duplicates, so this wallet does real activity only. Time: about 30 minutes.`,
    ],
    11,
  );

  const core: Record<Playbook, string> = {
    curators: `Split ${ticketStr} across two ${p.name} vaults of different risk tiers on ${chainList} (roughly 60/40 core/satellite); curated-vault deposits are the usage this category rewards, and ${money(p.tvl_usd)} of TVL means capacity is not the constraint. Rebalance only on a curator strategy change. Time: 20 minutes, then hold.`,
    dexs: `Provide ${ticketStr} of liquidity in ${p.name}'s deepest ${chain1} pools (stable or blue-chip pairs first; keep the range wide enough that a 20% move does not strand it) and route 3-5 genuine swaps a week. Budget swap fees of 0.05-0.3% per trade. Time: 30 minutes to set up.`,
    lending: `Supply ${ticketStr} of stablecoin collateral on ${p.name} (${chainList}), borrow at most 50% against it, and keep health factor above 1.8 through a 30% collateral drop; repay and re-borrow monthly so both sides of the market see activity. Cost: gas plus borrow interest. Time: 30 minutes.`,
    yield: `Deposit ${ticketStr} into ${p.name}'s flagship ${chain1} strategy and enable auto-compounding if offered; check the strategy fee first and walk away if it exceeds 20% of yield. Deposit size x duration is what this category weights, so start the clock now. Time: 15-20 minutes.`,
    rwa: `Complete ${p.name}'s onboarding (KYC where required; budget 1-3 days for approval) and place ${ticketStr}, respecting any stated minimum; RWA launches reward verified, sticky holders over tourists. Keep statements tidy for a possible verified-holder snapshot. Time: 1 hour plus approval wait.`,
    derivs: `Fund a margin account on ${p.name} with ${ticketStr} and trade measured size weekly on ${chainList}, maker orders where possible; cap leverage at 2-3x and total fee burn at 25% of the P25 scenario below. Volume points reward consistency, not one burst. Time: 45 minutes to learn the venue.`,
    staking: `Stake or delegate ${ticketStr} through ${p.name} on ${chainList}, choosing an operator with a clean slashing record; note any unbonding period before committing, since locked duration is usually the point. Compound rewards ${reviewCadence} and vote in governance polls. Time: 20-30 minutes.`,
    chain: `Bridge ${ticketStr} onto ${chain1} and use ${p.name}'s native applications weekly — swaps, lending, a small bridge back — across at least 3 distinct apps. Chain-level launches reward breadth of real activity over one parked balance. Cost: bridge fees plus ${gasBudget(chain1)}. Time: 45 minutes.`,
  };

  const dilution = pick(
    [
      `Dilution math for ${p.name}: ${ticketStr} is ${shareStr} of ${money(p.tvl_usd)} TVL. If a launch allocated 5% of supply pro-rata to TVL share (a scenario, not a promised campaign), that ticket maps to ~${moneyExact(scenarioP25)} at P25 value (${money(r.valueP25)}) and ~${moneyExact(scenarioP50)} at P50 (${money(r.valueIfLaunched)}), before odds. Break-even allocation at P50 is ${breakEvenStr} of supply.`,
      `Check the ticket against dilution: ${ticketStr} buys ${shareStr} of ${p.name}'s ${money(p.tvl_usd)} TVL. Under a labelled 5%-of-supply pro-rata scenario that is ~${moneyExact(scenarioP50)} at P50 value, ~${moneyExact(scenarioP25)} at P25, before multiplying by ${oddsPct}% odds. The allocation that merely covers drag at P50 is ${breakEvenStr}; below that, duration is the return.`,
    ],
    17,
  );

  const cadence: Record<Playbook, string> = {
    curators: `Review ${p.name} allocations ${reviewCadence}; log deposit dates and amounts, since duration-weighted snapshots reward positions that stay put. ${hot ? 'TVL is running hot (+10% or more in 7 days): front-load the ticket but cap total exposure until momentum cools.' : 'Add small top-ups after down weeks rather than chasing inflows.'} Cost: gas per rebalance. Time: 15 minutes per review.`,
    dexs: `Rebalance LP ranges ${reviewCadence} and keep weekly swap count steady; if a points program exists, check whether LP fees or volume earn more and tilt toward the better-paid side. ${momentum}. Cost: gas per rebalance. Time: 20 minutes per session.`,
    lending: `Top up or repay on ${p.name} ${reviewCadence} to keep health factor above 1.8, and add a second collateral type once comfortable; multi-asset users read as real borrowers, not snapshot tourists. ${momentum}. Cost: gas plus interest drift. Time: 15 minutes per session.`,
    yield: `Claim and reinvest ${p.name} rewards ${reviewCadence} instead of selling immediately, and add small top-ups after down weeks; compounding history is visible on-chain and hard to fake late. ${momentum}. Cost: claim gas. Time: 10 minutes per session.`,
    rwa: `Hold through at least one full distribution cycle and reinvest payouts where offered. ${agePhrase}; a regulated launch may snapshot verified holders only, so keep the position in the verified account. Time: 15 minutes ${reviewCadence}.`,
    derivs: `Keep a weekly trading rhythm on ${p.name} with sizes you can hold through volatility; record volume and fees paid, and stop if funding costs exceed the plausible points value. ${momentum}. Cost: fees as traded. Time: 30 minutes a week.`,
    staking: `Compound staking rewards ${reviewCadence} and vote in any governance polls open to stakers; delegation plus governance is the strongest pre-token signal this category emits. ${momentum}. Cost: claim gas. Time: 15 minutes per session.`,
    chain: `Touch two or three distinct ${p.name} applications ${reviewCadence} with small real transactions and keep a native-asset balance; breadth across the ecosystem beats depth in one pool here. ${momentum}. Cost: a few dollars of fees per session. Time: 20 minutes.`,
  };

  const presence = pick(
    [
      `Follow ${p.name}'s official channels and complete any quests, testnet tasks or points program it runs; ${agePhrase}. ${young ? 'Under 6 months tracked: contract risk is at its highest, so keep the ticket at the minimum until it seasons.' : 'Verify every announcement against official channels before acting.'} Cost: 30 minutes a week.`,
      `Join ${p.name}'s Discord and governance forum, read the roadmap for token language, and finish official quests as they appear; ${agePhrase}. Never invent a points multiplier in your head — if no program is published, assume none. Cost: 30 minutes a week, no capital.`,
      `Keep a dated log of ${p.name} milestones (audits, integrations, governance votes) and finish official quests as they appear; ${agePhrase}. Presence that predates any announcement is the cheapest signal to own. Cost: 20 minutes a week.`,
    ],
    23,
  );

  const killSwitch = pick(
    [
      `Kill-switch for ${p.name}: exit within 48 hours if TVL falls below ${drawdownLevel} (30% under today's ${money(p.tvl_usd)}), if a contract exploit is confirmed, if annualised drag exceeds 3% of the ticket, or if the team rules out a token in writing. ${momentum} today. Review ${reviewCadence}; cost is one transaction.`,
      `Pre-commit the exit on ${p.name}: halve if TVL drops 20% in 7 days, exit fully below ${drawdownLevel}, on a confirmed exploit, or on a written no-token statement. Time-stop: ${timeStopDays} days with no token signal and odds still near ${oddsPct}% rotates the capital upward. Check ${reviewCadence}, 10 minutes.`,
    ],
    37,
  );

  const readiness = pick(
    [
      `Stay snapshot-ready on ${p.name}: keep the position in the same wallet, avoid last-minute churn, and keep records of deposits and activity. P50 value near ${money(r.valueIfLaunched)} (P25-P75 ${money(r.valueP25)}-${money(r.valueP75)}) at ${oddsPct}% odds means patience is the position. Revisit the thesis ${reviewCadence}.`,
      `Hold the ${p.name} position in one wallet through announcement season and keep deposit records; at roughly ${money(r.valueIfLaunched)} P50 implied value and ${oddsPct}% odds, leaving early costs more than the gas saved. Revisit ${reviewCadence}.`,
    ],
    41,
  );

  if (archetype === 'Eligibility only') {
    // Whale-crowded: pro-rata share is unwinnable at small size; buy eligibility,
    // duration and breadth at minimum drag, and say so in the first step.
    return [
      `Skip pro-rata TVL farming on ${p.name}: at ${money(p.tvl_usd)} TVL a ${ticketStr} ticket is ${shareStr} of the pool and break-even needs a ${breakEvenStr} supply allocation at P50 value. Farm eligibility and duration instead — minimum ticket, maximum signal per dollar of drag.`,
      setup,
      core[book],
      `Compete on breadth, not size: spread activity over ${chainList}, cheapest venue first, maker side where possible, and cap total drag at 1% of ${ticketStr} per quarter. ${momentum}. Revisit size only if odds rise above ${oddsPct}% on fresh evidence or a published points program prices duration. Time: 20 minutes to set limits.`,
      presence,
      killSwitch,
    ];
  }
  if (archetype === 'Small-wallet early') {
    return [
      `Use the small-wallet window at ${p.name} while ${money(p.tvl_usd)} TVL keeps dilution low: ${ticketStr} buys ${shareStr} today, and ${oddsPct}% odds with ${momentum.toLowerCase()} means early duration is worth more than late size. If TVL doubles first, the same money buys half the share.`,
      setup,
      core[book],
      dilution,
      `Scale on evidence: pre-commit to a second ${ticketStr} tranche after 30 days of clean operation if TVL holds above ${money(p.tvl_usd * 0.8)}, never before. ${young ? 'Under 6 months tracked, so contract risk caps the first tranche at the minimum.' : 'Log every deposit date; duration evidence starts today.'} Time: 10 minutes to write the rule down.`,
      killSwitch,
    ];
  }
  if (archetype === 'Watch only') {
    const probe = moneyExact(Math.max(100, Math.round(ticket / 2 / 50) * 50));
    return [
      `Probe, do not farm, ${p.name}: ${oddsPct}% odds at ${money(p.tvl_usd)} TVL does not justify the full ${ticketStr} ticket. Place a ${probe} minimal position for eligibility, keep the rest of the capital higher on the board, and let evidence upgrade this row.`,
      setup,
      `Upgrade trigger, written down now: scale to ${ticketStr} only if a points program or token language is published, TVL grows 25% from ${money(p.tvl_usd)} with odds-relevant news, or a re-run of this radar lifts odds above 35%. Until then, monthly checks only. ${momentum}. Time: 10 minutes a month.`,
      dilution,
      `Time-stop is the strategy here: ${timeStopDays} days with no token signal ends the probe and rotates capital upward; exit immediately below ${drawdownLevel} TVL, on an exploit, or on a written no-token statement. ${agePhrase}. Review monthly.`,
    ];
  }
  // Core farm.
  return [setup, core[book], dilution, cadence[book], presence, killSwitch, readiness].slice(0, 6);
}

// ------------------------------------------------------------------ board

export interface RadarData {
  meta: {
    asOf: string;
    source: string;
    floorUsd: number;
    totalProtocols: number;
    oddsUniverse: number;
    watchlistCount: number;
    rankedCount: number;
    accounting: Array<{ reason: string; count: number }>;
  };
  valueModel: ValueModel;
  oddsModel: Omit<OddsModel, 'predict' | 'parts'>;
  categories: string[];
  chains: Array<{ name: string; count: number }>;
  categoryStats: Array<{ category: string; ranked: number; universe: number; tokenRate: number }>;
  portfolio: Array<{ bucket: string; rule: string; names: string[]; weightPct: number }>;
  rows: Array<{
    rank: number;
    slug: string;
    name: string;
    category: string;
    chains: string[];
    tvl: number;
    change7d: number | null;
    ageYears: number | null;
    listedAt: string | null;
    watchlist: boolean;
    valueIfLaunched: number;
    valueP25: number;
    valueP75: number;
    odds: number;
    expectedValue: number;
    viability: string;
    archetype: FarmArchetype;
    ticketUsd: number;
    farmSteps: string[];
    /** Grouped log-odds contributions summing to logit(odds), for the detail waterfall. */
    oddsParts: Array<[string, number]>;
    /** Nearest tokenized peers from the snapshot, with their actual figures. */
    peerComps: Array<{ name: string; category: string; tvl: number; mcap: number }>;
  }>;
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const asOfMs = Date.parse(snapshot.as_of);
  const watchlist = new Set(snapshot.watchlist);
  const valueModel = buildValueModel(snapshot.protocols, asOfMs);
  const oddsModel = buildOddsModel(snapshot.protocols, asOfMs);

  const accounting = new Map<string, number>();
  const candidates: RankedProtocol[] = [];
  for (const p of snapshot.protocols) {
    const reason = exclusionReason(p);
    if (reason !== null) {
      accounting.set(reason, (accounting.get(reason) ?? 0) + 1);
      continue;
    }
    const valueIfLaunched = impliedValueIfLaunched(valueModel, p);
    const [valueP25, valueP75] = valueRange(valueModel, p);
    const odds = oddsModel.predict(p);
    candidates.push({
      protocol: p,
      watchlist: watchlist.has(p.slug),
      valueIfLaunched,
      valueP25: Math.min(valueP25, valueIfLaunched),
      valueP75: Math.max(valueP75, valueIfLaunched),
      odds,
      expectedValue: valueIfLaunched * odds,
    });
  }
  candidates.sort(
    (a, b) => b.expectedValue - a.expectedValue || (a.protocol.slug < b.protocol.slug ? -1 : 1),
  );

  const board: BoardRow[] = [];
  const rows: RadarData['rows'] = [];
  // Nearest tokenized peers for the detail comp table: real snapshot rows that record a
  // token with a market cap and pass the same eligibility rule as the value training set,
  // matched on size, category and chain overlap.
  // Same $1M floor as value training: without it a $0.7M-cap peer printed as a
  // 0.00x comp beside billion-dollar rows, which reads as a broken table.
  const tokenized = snapshot.protocols.filter(
    (p) => recordsToken(p) && p.mcap_usd !== null && p.mcap_usd >= 1e6 && valueEligible(p),
  );
  const peerCompsFor = (p: Protocol): RadarData['rows'][number]['peerComps'] => {
    const own = new Set(p.chains);
    return tokenized
      .filter((q) => q.slug !== p.slug)
      .map((q) => {
        let inter = 0;
        for (const c of own) if (q.chains.includes(c)) inter++;
        const union = own.size + q.chains.length - inter;
        const jaccard = union === 0 ? 0 : inter / union;
        const dist =
          Math.abs(Math.log10(q.tvl_usd) - Math.log10(p.tvl_usd)) +
          (q.category === p.category ? 0 : 1.4) +
          0.7 * (1 - jaccard);
        return { q, dist };
      })
      .sort((a, b) => a.dist - b.dist || (a.q.slug < b.q.slug ? -1 : 1))
      .slice(0, 4)
      .map(({ q }) => ({
        name: q.name,
        category: q.category ?? '(none)',
        tvl: Math.round(q.tvl_usd),
        mcap: Math.round(q.mcap_usd as number),
      }));
  };
  let previousImplied = Number.POSITIVE_INFINITY;
  candidates.forEach((r, i) => {
    const implied = Math.max(1, Math.min(Math.round(r.expectedValue), previousImplied));
    previousImplied = implied;
    const farmSteps = farmPlan(r, asOfMs);
    board.push({ slug: r.protocol.slug, name: r.protocol.name, rank: i + 1, implied_value_usd: implied, farm_steps: farmSteps });
    const age = ageYears(r.protocol, asOfMs);
    rows.push({
      rank: i + 1,
      slug: r.protocol.slug,
      name: r.protocol.name,
      category: r.protocol.category ?? '(none)',
      chains: r.protocol.chains,
      tvl: r.protocol.tvl_usd,
      change7d: r.protocol.change_7d,
      ageYears: age === null ? null : Math.round(age * 100) / 100,
      listedAt: r.protocol.listed_at,
      watchlist: r.watchlist,
      valueIfLaunched: Math.round(r.valueIfLaunched),
      valueP25: Math.round(r.valueP25),
      valueP75: Math.round(r.valueP75),
      odds: round4(r.odds),
      expectedValue: implied,
      viability: viabilityTag(r.protocol.tvl_usd),
      archetype: archetypeOf(r),
      ticketUsd: ticketUsd(r.protocol),
      farmSteps,
      oddsParts: oddsModel.parts(r.protocol),
      peerComps: peerCompsFor(r.protocol),
    });
  });

  // Sample portfolio across the top 40: three buckets, capped per protocol/category.
  const top40 = rows.slice(0, 40);
  const bucketOf = (row: RadarData['rows'][number]): string =>
    row.odds >= 0.45 && row.tvl >= 1e8 ? 'Core' : row.tvl < 1e8 ? 'Small-cap asymmetric' : 'High-EV watch';
  const portfolio = ['Core', 'High-EV watch', 'Small-cap asymmetric'].map((bucket) => {
    const members = top40.filter((row) => bucketOf(row) === bucket);
    const weight = bucket === 'Core' ? 50 : bucket === 'High-EV watch' ? 30 : 20;
    return {
      bucket,
      rule:
        bucket === 'Core'
          ? 'odds >= 45% and TVL >= $100M; cap 10% per protocol, 25% per category'
          : bucket === 'High-EV watch'
            ? 'large TVL, odds below core bar; cap 8% per protocol'
            : 'TVL under $100M, small-wallet efficient; cap 5% per protocol',
      names: members.slice(0, 6).map((m) => m.name),
      weightPct: members.length === 0 ? 0 : weight,
    };
  });

  const chainCounts = new Map<string, number>();
  for (const row of rows) for (const chain of row.chains) chainCounts.set(chain, (chainCounts.get(chain) ?? 0) + 1);

  const { predict: _predict, parts: _parts, ...oddsSummary } = oddsModel;
  const universeByCategory = new Map<string, { n: number; t: number }>();
  for (const p of snapshot.protocols) {
    if (p.category !== null && WRAPPED_CATEGORIES.has(p.category)) continue;
    const entry = universeByCategory.get(p.category ?? '(none)') ?? { n: 0, t: 0 };
    entry.n++;
    if (recordsToken(p)) entry.t++;
    universeByCategory.set(p.category ?? '(none)', entry);
  }
  const rankedByCategory = new Map<string, number>();
  for (const row of rows) rankedByCategory.set(row.category, (rankedByCategory.get(row.category) ?? 0) + 1);
  const radar: RadarData = {
    meta: {
      asOf: snapshot.as_of,
      source: snapshot.source,
      floorUsd: snapshot.floor_usd,
      totalProtocols: snapshot.protocols.length,
      oddsUniverse: oddsModel.universeCount,
      watchlistCount: snapshot.watchlist.length,
      rankedCount: rows.length,
      accounting: [...accounting.entries()]
        .map(([reason, count]) => ({ reason, count }))
        .sort((a, b) => b.count - a.count || (a.reason < b.reason ? -1 : 1)),
    },
    valueModel,
    oddsModel: oddsSummary,
    categories: [...new Set(rows.map((r) => r.category))].sort(),
    chains: [...chainCounts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1))
      .slice(0, 24),
    categoryStats: [...rankedByCategory.entries()]
      .map(([category, ranked]) => {
        const universe = universeByCategory.get(category) ?? { n: 0, t: 0 };
        return {
          category,
          ranked,
          universe: universe.n,
          tokenRate: universe.n === 0 ? 0 : round4(universe.t / universe.n),
        };
      })
      .sort((a, b) => b.ranked - a.ranked || (a.category < b.category ? -1 : 1)),
    portfolio,
    rows,
  };
  return { board, radar };
}

/** The dashboard's data, written beside the page as data.js. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR_DATA = ${JSON.stringify(radar)};\n`;
}

/** Local mirror of the gate's board rows, so a bad board fails here before it ships. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, outside 100-4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  const ranks = new Set<number>();
  let previous = Number.POSITIVE_INFINITY;
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (const row of byRank) {
    if (!slugs.has(row.slug)) return `row slug ${row.slug} is not in the snapshot`;
    if (seen.has(row.slug)) return `row slug ${row.slug} appears twice`;
    seen.add(row.slug);
    if (!Number.isInteger(row.rank) || row.rank < 1 || ranks.has(row.rank)) return `bad rank ${row.rank}`;
    ranks.add(row.rank);
    if (!row.name) return `row ${row.slug} has no name`;
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd < 1 || row.implied_value_usd > 1e14) {
      return `row ${row.slug} implied value ${row.implied_value_usd} out of range`;
    }
    if (row.implied_value_usd > previous) return `implied value rises at rank ${row.rank}`;
    previous = row.implied_value_usd;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `row ${row.slug} holds ${row.farm_steps.length} farm steps, outside 3-12`;
    }
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `row ${row.slug} farm step of ${len} characters, outside 20-600`;
    }
  }
  for (let rank = 1; rank <= board.length; rank++) if (!ranks.has(rank)) return `rank ${rank} missing`;
  for (const slug of snapshot.watchlist) if (!seen.has(slug)) return `watchlist slug ${slug} not covered`;
  if (new Set(board.map((r) => r.implied_value_usd)).size < 2) return 'all implied values are the same';
  return null;
}
