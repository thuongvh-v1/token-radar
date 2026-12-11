// Token Launch Radar — model library.
//
// Everything on the board is derived from the sealed snapshot's own figures; there is no
// hand-kept list of names anywhere in this file.
//
// Two fitted models, both validated out of sample before their numbers are published:
//
//   VALUE  log10(market cap if launched) is fit on the protocols that already record a token
//          with a market cap, as a Huber-robust size curve in log10(TVL) plus a shrunk
//          category peer adjustment. Terms that did not survive held-out tests (chain count,
//          7-day growth, age) were dropped, not kept for decoration.
//
//   ODDS   P(records a token | features) is a logistic regression over size, growth, age,
//          chain footprint, category/chain peer token rates and a 40-nearest-peer token
//          rate, trained on the protocols that are not wrapped/staked/bridged products or
//          exchange products. Read it as peer-implied launch odds: how often a protocol that
//          looks like this already records a token among its peers. It is our 12-month
//          launch proxy, and the dashboard says exactly that.
//
//   RANK   expected value = value if launched x launch odds. board.json's implied_value_usd
//          is that expected value, so the board is sorted by the number it states.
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

// ------------------------------------------------------------------ small math

const clip = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
const dot = (a: number[], b: number[]): number => a.reduce((s, v, i) => s + v * (b[i] ?? 0), 0);

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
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
  for (let iter = 0; iter < 400; iter++) {
    const grad = Array(d).fill(0) as number[];
    z.forEach((row, i) => {
      const p = 1 / (1 + Math.exp(-dot(row, w)));
      for (let j = 0; j < d; j++) grad[j] = (grad[j] as number) + (p - (y[i] as number)) * (row[j] as number);
    });
    for (let j = 0; j < d; j++) {
      const g = (grad[j] as number) / x.length + (j === 0 ? 0 : (lambda * (w[j] as number)) / x.length);
      w[j] = (w[j] as number) - lr * g;
    }
  }
  return { weights: w, means, scales };
}

function logisticPredict(model: LogisticModel, x: number[]): number {
  const z = x.map((v, j) => (v - (model.means[j] as number)) / (model.scales[j] as number));
  return 1 / (1 + Math.exp(-dot(z, model.weights)));
}

/** Area under the ROC curve, ties counting half. */
function auc(scores: number[], labels: number[]): number {
  const pos = scores.filter((_, i) => labels[i] === 1);
  const neg = scores.filter((_, i) => labels[i] === 0);
  let wins = 0;
  for (const a of pos) for (const b of neg) wins += a > b ? 1 : a === b ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

const ageYears = (p: Protocol, asOfMs: number): number | null =>
  p.listed_at === null ? null : Math.max(0.02, (asOfMs - Date.parse(p.listed_at)) / 31557600000);

// ------------------------------------------------------------------ value model

export interface ValueModel {
  /** log10(value) = intercept + slope * (log10(TVL) - 8) + peerWeight * categoryResidual */
  intercept: number;
  slope: number;
  peerWeight: number;
  categoryResidual: Record<string, number>;
  trainCount: number;
  excludedOutliers: number;
  cvMedianFoldError: number;
  cvLogR2: number;
  cvWithin2x: number;
  walkForwardMedianFoldError: number;
  walkForwardTrain: number;
  walkForwardTest: number;
  /** Training points for the cover chart: [log10 TVL, log10 mcap, category]. */
  scatter: Array<[number, number, string]>;
}

const PEER_WEIGHT = 0.5;
const PEER_SHRINK = 4;

function valueFeatures(p: Protocol): number[] {
  return [1, Math.log10(Math.max(p.tvl_usd, 1)) - 8];
}

interface ValueFit {
  beta: number[];
  categoryResidual: Record<string, number>;
}

function fitValue(train: Protocol[]): ValueFit {
  const beta = huberFit(train.map(valueFeatures), train.map((p) => Math.log10(p.mcap_usd as number)), [0, 0.01]);
  const residuals = new Map<string, number[]>();
  for (const p of train) {
    const key = p.category ?? '(none)';
    const list = residuals.get(key) ?? [];
    list.push(Math.log10(p.mcap_usd as number) - dot(valueFeatures(p), beta));
    residuals.set(key, list);
  }
  const categoryResidual: Record<string, number> = {};
  for (const key of [...residuals.keys()].sort()) {
    const list = residuals.get(key) as number[];
    categoryResidual[key] = list.reduce((a, b) => a + b, 0) / (list.length + PEER_SHRINK);
  }
  return { beta, categoryResidual };
}

function predictLogValue(fit: ValueFit, p: Protocol): number {
  const peer = fit.categoryResidual[p.category ?? '(none)'] ?? 0;
  return dot(valueFeatures(p), fit.beta) + PEER_WEIGHT * peer;
}

/**
 * Fit the value model and measure it honestly: 5-fold cross-validation (folds by slug hash,
 * so the split is deterministic and reproducible) plus a walk-forward split that trains on
 * protocols listed through 2024 and tests on later listings.
 *
 * Training rows are the protocols that record a token with a market cap, minus ratio
 * outliers (market cap below 0.5% of TVL or above 20x TVL: data errors and non-comparable
 * issuers). The exclusion count is published on the cover, not hidden.
 */
export function buildValueModel(protocols: Protocol[]): ValueModel {
  const withMcap = protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0);
  const train = withMcap.filter((p) => {
    const ratio = (p.mcap_usd as number) / p.tvl_usd;
    return ratio > 0.005 && ratio < 20;
  });

  const logErrors: number[] = [];
  let ssRes = 0;
  let ssTot = 0;
  const yMean = train.reduce((s, p) => s + Math.log10(p.mcap_usd as number), 0) / train.length;
  for (let fold = 0; fold < 5; fold++) {
    const fit = fitValue(train.filter((p) => hashOf(p.slug) % 5 !== fold));
    for (const p of train.filter((p) => hashOf(p.slug) % 5 === fold)) {
      const y = Math.log10(p.mcap_usd as number);
      const err = predictLogValue(fit, p) - y;
      logErrors.push(Math.abs(err));
      ssRes += err * err;
      ssTot += (y - yMean) ** 2;
    }
  }

  const wfTrain = train.filter((p) => p.listed_at !== null && p.listed_at <= '2024-12-31');
  const wfTest = train.filter((p) => p.listed_at !== null && p.listed_at > '2024-12-31');
  const wfFit = fitValue(wfTrain);
  const wfErrors = wfTest.map((p) => Math.abs(predictLogValue(wfFit, p) - Math.log10(p.mcap_usd as number)));

  const fit = fitValue(train);
  return {
    intercept: fit.beta[0] as number,
    slope: fit.beta[1] as number,
    peerWeight: PEER_WEIGHT,
    categoryResidual: fit.categoryResidual,
    trainCount: train.length,
    excludedOutliers: withMcap.length - train.length,
    cvMedianFoldError: 10 ** median(logErrors),
    cvLogR2: 1 - ssRes / ssTot,
    cvWithin2x: logErrors.filter((e) => e <= Math.log10(2)).length / logErrors.length,
    walkForwardMedianFoldError: 10 ** median(wfErrors),
    walkForwardTrain: wfTrain.length,
    walkForwardTest: wfTest.length,
    scatter: train
      .map((p) => [round4(Math.log10(p.tvl_usd)), round4(Math.log10(p.mcap_usd as number)), p.category ?? '(none)'] as [number, number, string])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]),
  };
}

const round4 = (x: number): number => Math.round(x * 10000) / 10000;

export function impliedValueIfLaunched(model: ValueModel, p: Protocol): number {
  const peer = model.categoryResidual[p.category ?? '(none)'] ?? 0;
  const logValue = model.intercept + model.slope * (Math.log10(Math.max(p.tvl_usd, 1)) - 8) + model.peerWeight * peer;
  return 10 ** logValue;
}

// ------------------------------------------------------------------ odds model

export interface OddsModel {
  universeCount: number;
  tokenCount: number;
  baseRate: number;
  /** Repeated 5-fold cross-validation means (4 deterministic fold seeds). */
  cvAuc: number;
  cvBrier: number;
  /** Out-of-fold calibration by predicted decile: [mean predicted, observed rate, count]. */
  calibration: Array<[number, number, number]>;
  predict: (p: Protocol) => number;
}

interface OddsContext {
  baseRate: number;
  categoryRate: (p: Protocol) => number;
  categoryTvlPercentile: (p: Protocol) => number;
  primaryChainRate: (p: Protocol) => number;
  tvlPercentile: (p: Protocol) => number;
  peerRate: (p: Protocol) => number;
}

const PEER_K = 40;

function oddsContext(train: Protocol[], asOfMs: number): OddsContext {
  const baseRate = train.filter(recordsToken).length / train.length;

  const byCategory = new Map<string, { n: number; t: number; tvls: number[] }>();
  const byChain = new Map<string, { n: number; t: number }>();
  for (const p of train) {
    const cat = byCategory.get(p.category ?? '(none)') ?? { n: 0, t: 0, tvls: [] };
    cat.n++;
    if (recordsToken(p)) cat.t++;
    cat.tvls.push(Math.log10(p.tvl_usd));
    byCategory.set(p.category ?? '(none)', cat);
    const chain = byChain.get(p.chains[0] ?? '(none)') ?? { n: 0, t: 0 };
    chain.n++;
    if (recordsToken(p)) chain.t++;
    byChain.set(p.chains[0] ?? '(none)', chain);
  }
  for (const cat of byCategory.values()) cat.tvls.sort((a, b) => a - b);
  const allTvl = train.map((p) => Math.log10(p.tvl_usd)).sort((a, b) => a - b);
  const logAge = (p: Protocol): number => Math.log10((ageYears(p, asOfMs) ?? 1.5) + 0.25);

  return {
    baseRate,
    categoryRate: (p) => {
      const cat = byCategory.get(p.category ?? '(none)');
      return cat === undefined ? baseRate : (cat.t + 8 * baseRate) / (cat.n + 8);
    },
    categoryTvlPercentile: (p) => {
      const cat = byCategory.get(p.category ?? '(none)');
      if (cat === undefined || cat.tvls.length < 3) return 0.5;
      const x = Math.log10(p.tvl_usd);
      return cat.tvls.filter((t) => t < x).length / cat.tvls.length;
    },
    primaryChainRate: (p) => {
      const chain = byChain.get(p.chains[0] ?? '(none)');
      return chain === undefined ? baseRate : (chain.t + 10 * baseRate) / (chain.n + 10);
    },
    tvlPercentile: (p) => allTvl.filter((t) => t < Math.log10(p.tvl_usd)).length / allTvl.length,
    peerRate: (p) => {
      const near = train
        .filter((q) => q.slug !== p.slug)
        .map((q) => ({
          q,
          d:
            Math.abs(Math.log10(q.tvl_usd) - Math.log10(p.tvl_usd)) +
            0.5 * Math.abs(logAge(q) - logAge(p)) +
            (q.category === p.category ? 0 : 0.5),
        }))
        .sort((a, b) => a.d - b.d || (a.q.slug < b.q.slug ? -1 : 1))
        .slice(0, PEER_K);
      return (near.filter(({ q }) => recordsToken(q)).length + 4 * baseRate) / (PEER_K + 4);
    },
  };
}

function oddsFeatures(p: Protocol, ctx: OddsContext, asOfMs: number): number[] {
  const age = ageYears(p, asOfMs);
  const logTvl = Math.log10(p.tvl_usd) - 8;
  const logAge = Math.log10((age ?? 1.5) + 0.25);
  return [
    1,
    logTvl,
    logTvl * logTvl,
    Math.log10(1 + p.chains.length),
    p.chains.length >= 5 ? 1 : 0,
    clip(p.change_7d ?? 0, -30, 30) / 10,
    (p.change_7d ?? 0) > 0 ? 1 : 0,
    logAge,
    age === null ? 1 : 0,
    logTvl * logAge,
    ctx.categoryRate(p),
    ctx.categoryTvlPercentile(p),
    ctx.primaryChainRate(p),
    ctx.tvlPercentile(p),
    ctx.peerRate(p),
  ];
}

/**
 * Fit the odds model. The training universe drops wrapped/staked/bridged categories and
 * exchange products, whose recorded token describes an underlying asset rather than a launch
 * decision; everything else is in, token or not. Published AUC/Brier are repeated 5-fold
 * cross-validation means over four deterministic fold seeds, so the cover number is the
 * stable one, not the luckiest split.
 */
export function buildOddsModel(protocols: Protocol[], asOfMs: number): OddsModel {
  const universe = protocols.filter(
    (p) => !(p.category !== null && WRAPPED_CATEGORIES.has(p.category)) && !EXCHANGE_PREFIX.test(p.name),
  );
  const lambda = 60;

  const aucs: number[] = [];
  const briers: number[] = [];
  let calibration: Array<[number, number, number]> = [];
  for (const seed of [0, 7919, 15838, 23757]) {
    const scores: number[] = [];
    const labels: number[] = [];
    for (let fold = 0; fold < 5; fold++) {
      const train = universe.filter((p) => hashOf(p.slug, seed) % 5 !== fold);
      const test = universe.filter((p) => hashOf(p.slug, seed) % 5 === fold);
      const ctx = oddsContext(train, asOfMs);
      const model = logisticFit(
        train.map((p) => oddsFeatures(p, ctx, asOfMs)),
        train.map((p) => (recordsToken(p) ? 1 : 0)),
        lambda,
      );
      for (const p of test) {
        scores.push(logisticPredict(model, oddsFeatures(p, ctx, asOfMs)));
        labels.push(recordsToken(p) ? 1 : 0);
      }
    }
    aucs.push(auc(scores, labels));
    briers.push(scores.reduce((s, pr, i) => s + (pr - (labels[i] as number)) ** 2, 0) / scores.length);
    if (seed === 0) {
      const pairs = scores.map((s, i) => [s, labels[i] as number] as [number, number]).sort((a, b) => a[0] - b[0]);
      calibration = [];
      for (let bin = 0; bin < 10; bin++) {
        const slice = pairs.slice(Math.floor((bin * pairs.length) / 10), Math.floor(((bin + 1) * pairs.length) / 10));
        calibration.push([
          round4(slice.reduce((s, [pr]) => s + pr, 0) / slice.length),
          round4(slice.reduce((s, [, y]) => s + y, 0) / slice.length),
          slice.length,
        ]);
      }
    }
  }

  const ctx = oddsContext(universe, asOfMs);
  const model = logisticFit(
    universe.map((p) => oddsFeatures(p, ctx, asOfMs)),
    universe.map((p) => (recordsToken(p) ? 1 : 0)),
    lambda,
  );
  return {
    universeCount: universe.length,
    tokenCount: universe.filter(recordsToken).length,
    baseRate: ctx.baseRate,
    cvAuc: aucs.reduce((a, b) => a + b, 0) / aucs.length,
    cvBrier: briers.reduce((a, b) => a + b, 0) / briers.length,
    calibration,
    predict: (p) => clip(logisticPredict(model, oddsFeatures(p, ctx, asOfMs)), 0.01, 0.97),
  };
}

// ------------------------------------------------------------------ farm plans
//
// One playbook per category family, parameterized by the protocol's own figures: its chains,
// TVL tier (position size), launch odds (urgency and review cadence) and 7-day momentum
// (risk guardrail). Every step states what it costs and how long it takes. Phrasing rotates
// deterministically by slug so neighbouring rows do not read as copy-paste.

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

function sizeRange(tvl: number): string {
  if (tvl >= 5e8) return '$1,000-$5,000';
  if (tvl >= 1e8) return '$500-$2,000';
  if (tvl >= 5e7) return '$250-$1,000';
  if (tvl >= 2e7) return '$100-$500';
  return '$50-$250';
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
  odds: number;
  expectedValue: number;
}

function farmPlan(r: RankedProtocol, asOfMs: number): string[] {
  const p = r.protocol;
  const book = playbookFor(p.category);
  const pick = <T,>(variants: T[], salt: number): T => variants[(hashOf(p.slug, salt) % variants.length) as number] as T;
  const chain1 = p.chains[0] ?? 'Ethereum';
  const chainList = p.chains.slice(0, 3).join(', ') || chain1;
  const size = sizeRange(p.tvl_usd);
  const oddsPct = Math.round(r.odds * 100);
  const age = ageYears(p, asOfMs);
  const agePhrase =
    age === null
      ? 'its listing date is unrecorded, so treat its track record as unverified'
      : `tracked since ${p.listed_at}, about ${age.toFixed(1)} years with no token recorded`;
  const growth = p.change_7d;
  const momentum =
    growth === null
      ? '7-day TVL change is unreported'
      : `TVL moved ${growth >= 0 ? '+' : ''}${growth.toFixed(1)}% in 7 days`;
  const urgency =
    r.odds >= 0.55
      ? `odds near ${oddsPct}% argue for starting this week, not next quarter`
      : r.odds >= 0.4
        ? `odds near ${oddsPct}% argue for starting within two weeks`
        : r.odds >= 0.25
          ? `odds near ${oddsPct}% argue for a small test position now and scaling on evidence`
          : `odds near ${oddsPct}% argue for a minimal position and monthly reviews until the picture changes`;
  const reviewCadence = r.odds >= 0.4 ? 'every two weeks' : 'monthly';

  const setup = pick(
    [
      `Set up one clean wallet for ${p.name} on ${chain1} and fund it with ${gasBudget(chain1)} plus your farming capital; keep this wallet for real usage only, never sybil duplicates. Cost: the gas budget above. Time: 30-45 minutes.`,
      `Prepare a dedicated ${chain1} wallet for ${p.name} (${gasBudget(chain1)}), bridge in over the canonical route, and bookmark the official app from DefiLlama's listing to avoid phishing clones. Cost: bridge plus gas, budget $10-$30. Time: 30-60 minutes.`,
      `Create a fresh ${chain1} wallet earmarked for ${p.name}, fund ${gasBudget(chain1)}, and verify contract addresses against DefiLlama before signing anything. One wallet, real activity: airdrop filters punish duplicates. Time: about 30 minutes.`,
    ],
    11,
  );

  const core: Record<Playbook, string> = {
    curators: `Deposit ${size} split across two ${p.name} vaults of different risk tiers on ${chainList}; curated-vault deposits are the usage this category rewards, and ${money(p.tvl_usd)} of TVL means capacity is not the constraint. Cost: deposit plus ${chain1} gas. Time: 20 minutes, then hold.`,
    dexs: `Provide ${size} of liquidity in ${p.name}'s deepest ${chain1} pools (stable or blue-chip pairs first to limit impermanent loss) and route 3-5 genuine swaps a week through the venue. Cost: LP capital plus swap fees of roughly 0.05-0.3% per trade. Time: 30 minutes to set up.`,
    lending: `Supply ${size} of collateral on ${p.name} (${chainList}), then borrow a small amount against it and repay on schedule so both sides of the market see activity; keep health factor above 1.8. Cost: supply/borrow gas plus borrow interest. Time: 30 minutes.`,
    yield: `Deposit ${size} into ${p.name}'s flagship ${chain1} strategy and turn on auto-compounding if offered; yield protocols historically weight deposit size multiplied by duration, so start the clock now. Cost: deposit gas; check the strategy's own fee first. Time: 15-20 minutes.`,
    rwa: `Complete ${p.name}'s onboarding (KYC where required; budget 1-3 days for approval) and place ${size}, respecting any stated minimum; RWA launches reward verified, sticky holders over tourists. Cost: deposit plus possible onboarding fees. Time: 1 hour plus approval wait.`,
    derivs: `Fund a margin account on ${p.name} with ${size} and trade measured size weekly on ${chainList}; volume-based points reward consistency, so spread trades out instead of one burst, and cap leverage at 2-3x. Cost: trading fees and funding; budget 0.05% per round trip. Time: 45 minutes to learn the venue.`,
    staking: `Stake or delegate ${size} through ${p.name} on ${chainList}, choosing an operator with a clean slashing record; note any unbonding period before committing, since locked duration is usually the point. Cost: stake plus gas; rewards accrue in-kind. Time: 20-30 minutes.`,
    chain: `Bridge ${size} onto ${chain1} and use ${p.name}'s native applications weekly (swaps, lending, bridging back a small amount); chain-level launches reward breadth of real activity, not one parked balance. Cost: bridge fees plus ${gasBudget(chain1)}. Time: 45 minutes.`,
  };

  const cadence: Record<Playbook, string> = {
    curators: `Review allocations ${reviewCadence}: rebalance between ${p.name} vaults only when a curator changes strategy, and log deposit dates and amounts; duration-weighted snapshots reward positions that stay put. Cost: gas per rebalance. Time: 15 minutes per review.`,
    dexs: `Rebalance LP ranges ${reviewCadence} and keep weekly swap count steady; if a points program exists, check whether LP fees or volume earn more and tilt toward the better-paid side. Cost: gas per rebalance. Time: 20 minutes per session.`,
    lending: `Top up or repay ${reviewCadence} to keep the position healthy, and add a second collateral type once comfortable; multi-asset users read as real borrowers, not snapshot tourists. Cost: gas plus interest drift. Time: 15 minutes per session.`,
    yield: `Claim and reinvest any rewards ${reviewCadence} rather than selling them immediately, and add small top-ups after down weeks; compounding history is visible on-chain and hard to fake late. Cost: claim gas. Time: 10 minutes per session.`,
    rwa: `Hold through at least one full distribution cycle and reinvest payouts where offered; keep statements and KYC records tidy, since a regulated launch may snapshot verified holders only. Cost: none beyond the position. Time: 15 minutes ${reviewCadence}.`,
    derivs: `Keep a weekly trading rhythm on ${p.name} with position sizes you can hold through volatility; record volume and fees paid, and stop if funding costs exceed the points' plausible value. Cost: fees as traded. Time: 30 minutes a week.`,
    staking: `Compound staking rewards ${reviewCadence} and vote in any governance polls open to stakers; delegation plus governance is the strongest pre-token signal this category emits. Cost: claim gas. Time: 15 minutes per session.`,
    chain: `Touch two or three distinct ${p.name} applications ${reviewCadence} with small real transactions and keep a native-asset balance; breadth across the ecosystem beats depth in one pool here. Cost: a few dollars of fees per session. Time: 20 minutes.`,
  };

  const presence = pick(
    [
      `Follow ${p.name}'s official channels and complete any quests, testnet tasks or points program it runs; ${agePhrase}, and ${urgency}. Cost: mostly time, 30 minutes a week.`,
      `Join ${p.name}'s Discord and governance forum, read the roadmap for token language, and finish official quests as they appear; ${agePhrase}. Cost: 30 minutes a week, no capital.`,
      `Track ${p.name} announcements weekly and join its points or ambassador program if one opens; ${urgency}, so presence now is cheap optionality. Cost: 20-30 minutes a week.`,
    ],
    23,
  );

  const guardrail = pick(
    [
      `Guardrails for ${p.name}: ${momentum}. Exit or halve the position if TVL falls 35% from ${money(p.tvl_usd)}, if a contract exploit is confirmed, or if the team rules out a token in writing. Review ${reviewCadence}; cost is one transaction.`,
      `Risk check ${reviewCadence}: ${momentum}. Pre-commit to cutting the position on a confirmed exploit, a 35% TVL drawdown from ${money(p.tvl_usd)}, or an explicit no-token statement from the team. Time: 10 minutes.`,
      `Set alerts on ${p.name} TVL (${money(p.tvl_usd)} today; ${momentum}). A 35% TVL drop, an exploit, or a written no-token statement ends the farm; otherwise let duration compound. Review ${reviewCadence}, 10 minutes.`,
    ],
    37,
  );

  const readiness = pick(
    [
      `Stay snapshot-ready on ${p.name}: keep the position in the same wallet, avoid last-minute churn, and keep records of deposits and activity. With implied value near ${money(r.valueIfLaunched)} if it launches, patience is the position. Review the thesis ${reviewCadence}.`,
      `Hold the ${p.name} position in one wallet through announcement season and keep deposit records; implied value near ${money(r.valueIfLaunched)} if it launches means the cost of leaving early dwarfs the gas saved. Revisit ${reviewCadence}.`,
      `Do nothing clever near rumoured ${p.name} snapshot windows: same wallet, position intact, records kept. At roughly ${money(r.valueIfLaunched)} implied value if it launches, being present beats being clever. Review ${reviewCadence}.`,
    ],
    41,
  );

  return [setup, core[book], cadence[book], presence, guardrail, readiness];
}

// ------------------------------------------------------------------ board

export interface RadarData {
  meta: {
    asOf: string;
    source: string;
    floorUsd: number;
    totalProtocols: number;
    watchlistCount: number;
    rankedCount: number;
    accounting: Array<{ reason: string; count: number }>;
  };
  valueModel: Omit<ValueModel, 'categoryResidual'> & { categoryResidual: Record<string, number> };
  oddsModel: Omit<OddsModel, 'predict'>;
  categories: string[];
  chains: Array<{ name: string; count: number }>;
  categoryStats: Array<{ category: string; ranked: number; universe: number; tokenRate: number }>;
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
    odds: number;
    expectedValue: number;
    farmSteps: string[];
  }>;
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const asOfMs = Date.parse(snapshot.as_of);
  const watchlist = new Set(snapshot.watchlist);
  const valueModel = buildValueModel(snapshot.protocols);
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
    const odds = oddsModel.predict(p);
    candidates.push({
      protocol: p,
      watchlist: watchlist.has(p.slug),
      valueIfLaunched,
      odds,
      expectedValue: valueIfLaunched * odds,
    });
  }
  candidates.sort(
    (a, b) => b.expectedValue - a.expectedValue || (a.protocol.slug < b.protocol.slug ? -1 : 1),
  );

  const board: BoardRow[] = [];
  const rows: RadarData['rows'] = [];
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
      odds: round4(r.odds),
      expectedValue: implied,
      farmSteps,
    });
  });

  const chainCounts = new Map<string, number>();
  for (const row of rows) for (const chain of row.chains) chainCounts.set(chain, (chainCounts.get(chain) ?? 0) + 1);

  const { predict: _predict, ...oddsSummary } = oddsModel;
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
