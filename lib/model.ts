// Token Radar v3 — the model.
//
// Everything here is computed from the sealed snapshot at run time. No
// protocol name, multiple, odds figure or verdict is hardcoded: the value
// model is a Huber-robust log-log size curve fitted on the priced comps,
// the launch-odds model is a logistic fit on the dated peers, and every
// term in both models had to earn its place in two held-out tests
// (walk-forward by listed_at, and leave-one-out) before it was kept.
// A placebo term (another row's seven-day growth) is put through the
// same two tests and must fail them.
//
// The module is pure: runModel(snapshot) returns every number the board
// and the cover print, so the dashboard and board.json cannot drift from
// the model that produced them.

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

// ---------------------------------------------------------------------------
// Small deterministic helpers. The bootstrap and the placebo shuffles run
// on a seeded generator so two runs of the program write the same bytes.
// ---------------------------------------------------------------------------

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function quantile(xs: number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b);
  if (s.length === 1) return s[0];
  const pos = q * (s.length - 1);
  const lo = Math.floor(pos);
  const frac = pos - lo;
  return s[lo] + frac * (s[Math.min(lo + 1, s.length - 1)] - s[lo]);
}

export function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

export function std(xs: number[]): number {
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) * (x - m))));
}

// Median multiplicative miss: how far off a prediction is, as a factor,
// taking the median row. A miss of 2.20 means the typical prediction is
// within a factor of 2.20 of the recorded cap, high or low.
export function medianMiss(preds: number[], actuals: number[]): number {
  return median(preds.map((p, i) => Math.max(p / actuals[i], actuals[i] / p)));
}

// Solve A x = b by Gaussian elimination with partial pivoting.
export function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    }
    if (Math.abs(M[piv][col]) < 1e-12) continue;
    [M[col], M[piv]] = [M[piv], M[col]];
    const d = M[col][col];
    for (let j = col; j <= n; j++) M[col][j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (f === 0) continue;
      for (let j = col; j <= n; j++) M[r][j] -= f * M[col][j];
    }
  }
  return M.map((row) => row[n]);
}

// Weighted ridge regression: minimise sum w_i (y_i - x_i.b)^2 + sum
// penalty_j b_j^2. The penalty vector lets category dummies shrink
// toward zero while the intercept and the size slope stay unpenalised.
export function weightedRidge(
  X: number[][],
  y: number[],
  w: number[],
  penalty: number[],
): number[] {
  const k = X[0].length;
  const A: number[][] = Array.from({ length: k }, () => new Array(k).fill(0));
  const b: number[] = new Array(k).fill(0);
  for (let i = 0; i < X.length; i++) {
    for (let r = 0; r < k; r++) {
      b[r] += w[i] * X[i][r] * y[i];
      for (let c = 0; c < k; c++) A[r][c] += w[i] * X[i][r] * X[i][c];
    }
  }
  for (let j = 0; j < k; j++) A[j][j] += penalty[j];
  return solveLinear(A, b);
}

export function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

// Huber-robust regression by iteratively reweighted least squares. The
// scale is the MAD of the OLS residuals, held fixed; weights cap the
// pull of any one comp at 1.345 scale units, so a handful of giant or
// dust caps cannot bend the size curve.
export function huberFit(
  X: number[][],
  y: number[],
  penalty: number[],
): number[] {
  const ones = X.map(() => 1);
  let beta = weightedRidge(X, y, ones, penalty);
  const resid0 = y.map((yi, i) => yi - dot(X[i], beta));
  const scale = Math.max(1.4826 * median(resid0.map(Math.abs)), 1e-6);
  const cap = 1.345 * scale;
  for (let iter = 0; iter < 50; iter++) {
    const w = y.map((yi, i) => {
      const r = Math.abs(yi - dot(X[i], beta));
      return r <= cap ? 1 : cap / r;
    });
    const next = weightedRidge(X, y, w, penalty);
    const moved = Math.max(...next.map((v, j) => Math.abs(v - beta[j])));
    beta = next;
    if (moved < 1e-10) break;
  }
  return beta;
}

// Logistic regression by IRLS with a small ridge on every coefficient
// but the intercept, so a separating feature cannot run to infinity.
export function logisticFit(X: number[][], y: number[], ridge = 1): number[] {
  const k = X[0].length;
  let beta = new Array(k).fill(0);
  const p0 = Math.min(Math.max(mean(y), 1e-6), 1 - 1e-6);
  beta[0] = Math.log(p0 / (1 - p0));
  for (let iter = 0; iter < 100; iter++) {
    const grad = new Array(k).fill(0);
    const hess: number[][] = Array.from({ length: k }, () => new Array(k).fill(0));
    for (let i = 0; i < X.length; i++) {
      const p = sigmoid(dot(X[i], beta));
      const w = Math.max(p * (1 - p), 1e-9);
      for (let r = 0; r < k; r++) {
        grad[r] += X[i][r] * (y[i] - p);
        for (let c = 0; c < k; c++) hess[r][c] += w * X[i][r] * X[i][c];
      }
    }
    for (let j = 1; j < k; j++) {
      grad[j] -= ridge * beta[j];
      hess[j][j] += ridge;
    }
    const step = solveLinear(hess, grad);
    let moved = 0;
    for (let j = 0; j < k; j++) {
      beta[j] += step[j];
      moved = Math.max(moved, Math.abs(step[j]));
    }
    if (moved < 1e-10) break;
  }
  return beta;
}

export function sigmoid(z: number): number {
  if (z >= 0) return 1 / (1 + Math.exp(-z));
  const e = Math.exp(z);
  return e / (1 + e);
}

export function brierScore(probs: number[], y: number[]): number {
  return mean(probs.map((p, i) => (p - y[i]) * (p - y[i])));
}

// Area under the ROC curve by the Mann-Whitney rank statistic, ties
// counted half.
export function aucScore(probs: number[], y: number[]): number {
  const order = probs.map((p, i) => [p, y[i]] as const).sort((a, b) => a[0] - b[0]);
  let rankSumPos = 0;
  let nPos = 0;
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j++;
    const avgRank = (i + j) / 2 + 1;
    for (let t = i; t <= j; t++) {
      if (order[t][1] === 1) {
        rankSumPos += avgRank;
        nPos++;
      }
    }
    i = j + 1;
  }
  const nNeg = order.length - nPos;
  if (nPos === 0 || nNeg === 0) return 0.5;
  return (rankSumPos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
}

// ---------------------------------------------------------------------------
// The universe partition. Every protocol lands in exactly one group, so
// the accounting on the cover sums to the snapshot's 758 with nothing
// double-counted and nothing dropped.
//
// A protocol "records a token" when DefiLlama carries a gecko_id or a
// symbol for it. The exclusion rules are the watchlist's own: bridges,
// liquid staking/restaking, restaked BTC and CEX categories, versioned
// names, wrapped/staked/staking words, and exchange-name prefixes are
// products of a token that already trades, not launches still to come.
// ---------------------------------------------------------------------------

export const OUT_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

const EXCHANGE_PREFIXES = [
  'Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini',
];

export function recordsToken(p: Protocol): boolean {
  return p.gecko_id !== null || p.symbol !== null;
}

export type OutReason = 'bridge' | 'liquid-staking' | 'exchange' | 'versioned/wrapped';

export function outReason(p: Protocol): OutReason | null {
  if (p.category === 'Bridge' || p.category === 'Canonical Bridge') return 'bridge';
  if (
    p.category === 'Liquid Staking' ||
    p.category === 'Liquid Restaking' ||
    p.category === 'Restaked BTC'
  ) {
    return 'liquid-staking';
  }
  if (
    p.category === 'CEX' ||
    EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e))
  ) {
    return 'exchange';
  }
  if (
    /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/.test(p.name) ||
    /\b(wrapped|staked|staking)\b/i.test(p.name)
  ) {
    return 'versioned/wrapped';
  }
  return null;
}

export function passesExclusions(p: Protocol): boolean {
  return outReason(p) === null;
}

export interface Partition {
  ranked: Protocol[]; // pre-token, passes exclusions: the board
  comps: Protocol[]; // token trades, usable cap, passes exclusions
  tokenNoCap: Protocol[]; // records a token, no usable cap to price from
  out: Record<OutReason, Protocol[]>; // pre-token, set aside with a reason
}

export function partition(snap: Snapshot): Partition {
  const ranked: Protocol[] = [];
  const comps: Protocol[] = [];
  const tokenNoCap: Protocol[] = [];
  const out: Record<OutReason, Protocol[]> = {
    bridge: [],
    'liquid-staking': [],
    exchange: [],
    'versioned/wrapped': [],
  };
  for (const p of snap.protocols) {
    if (recordsToken(p)) {
      // A usable cap is a positive recorded market cap on a protocol
      // that passes the same exclusions as the board. A cap of zero or
      // less is DefiLlama recording a token it cannot price.
      if (p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && passesExclusions(p)) {
        comps.push(p);
      } else {
        tokenNoCap.push(p);
      }
    } else {
      const reason = outReason(p);
      if (reason === null) ranked.push(p);
      else out[reason].push(p);
    }
  }
  return { ranked, comps, tokenNoCap, out };
}

// Years between the day DefiLlama began tracking a protocol and the
// snapshot date. Null when the snapshot carries no listed_at.
export function ageYears(p: Protocol, asOf: string): number | null {
  if (p.listed_at === null) return null;
  const ms =
    new Date(asOf + 'T00:00:00Z').getTime() -
    new Date(p.listed_at + 'T00:00:00Z').getTime();
  return ms / (365.25 * 86400000);
}

// Seven-day TVL growth as a clipped fraction. The clip keeps one
// protocol's print error or incentive spike from owning the coefficient;
// a missing print reads as no growth.
export function growthFeature(p: Protocol): number {
  if (p.change_7d === null) return 0;
  return Math.min(Math.max(p.change_7d, -60), 120) / 100;
}

// ---------------------------------------------------------------------------
// The value model: what a token would be worth if it launched today,
// fitted on the priced comps whose tokens already trade.
//
// The spine is a size curve — ln(cap) on ln(TVL), Huber-robust — because
// a dollar of TVL in a giant protocol buys a thinner slice of its cap
// than a dollar in a small one. Every other term (category, seven-day
// growth, age, chain count, and a placebo made of another row's growth)
// is admitted only if it improves BOTH held-out tests: walk-forward
// (the older half of dated comps prices the newer half) and
// leave-one-out over all comps. The flat baseline is the median
// cap/TVL multiple, the number a reader would use with no model at all.
// ---------------------------------------------------------------------------

export type ValueTerm = 'size' | 'category' | 'growth' | 'age' | 'chains' | 'placebo';

export const VALUE_LADDER: ValueTerm[] = [
  'size',
  'category',
  'growth',
  'age',
  'chains',
  'placebo',
];

// Ridge penalty on category effects. With 93 comps spread over thirty
// categories, an unshrunk category effect is mostly noise; lambda 16
// keeps about half of a well-populated category's raw effect and almost
// none of a singleton's.
export const CATEGORY_RIDGE = 16;

interface FitContext {
  categories: string[];
  medianAge: number;
}

function makeContext(train: Protocol[], asOf: string): FitContext {
  const categories = [...new Set(train.map((p) => p.category ?? '(none)'))].sort();
  const ages = train
    .map((p) => ageYears(p, asOf))
    .filter((a): a is number => a !== null);
  return { categories, medianAge: ages.length ? median(ages) : 1 };
}

// The placebo feature: each row is handed another row's seven-day
// growth, shuffled on a fixed seed. It carries no information about the
// row it is attached to, so a sound ladder rejects it; if it ever
// "improved" both tests, the tests themselves would be suspect.
function placeboMap(pool: Protocol[], seed: number): Map<string, number> {
  const rng = mulberry32(seed);
  const growths = pool.map(growthFeature);
  for (let i = growths.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [growths[i], growths[j]] = [growths[j], growths[i]];
  }
  return new Map(pool.map((p, i) => [p.slug, growths[i]]));
}

function valueRow(
  p: Protocol,
  terms: ValueTerm[],
  ctx: FitContext,
  asOf: string,
  placeboGrowth: number,
): number[] {
  const row = [1];
  if (terms.includes('size')) row.push(Math.log(p.tvl_usd));
  if (terms.includes('category')) {
    const cat = p.category ?? '(none)';
    for (const c of ctx.categories) row.push(c === cat ? 1 : 0);
  }
  if (terms.includes('growth')) row.push(growthFeature(p));
  if (terms.includes('age')) {
    const age = ageYears(p, asOf) ?? ctx.medianAge;
    row.push(Math.log(1 + Math.max(age, 0)));
  }
  if (terms.includes('chains')) row.push(Math.log(Math.max(1, p.chains.length)));
  if (terms.includes('placebo')) row.push(placeboGrowth);
  return row;
}

function valuePenalty(terms: ValueTerm[], ctx: FitContext): number[] {
  const pen = [0];
  if (terms.includes('size')) pen.push(0);
  if (terms.includes('category')) {
    for (let i = 0; i < ctx.categories.length; i++) pen.push(CATEGORY_RIDGE);
  }
  if (terms.includes('growth')) pen.push(0);
  if (terms.includes('age')) pen.push(0);
  if (terms.includes('chains')) pen.push(0);
  if (terms.includes('placebo')) pen.push(0);
  return pen;
}

interface ValueFit {
  terms: ValueTerm[];
  ctx: FitContext;
  beta: number[] | null; // null for the flat-median model
  flatMultiple: number;
}

function fitValue(
  train: Protocol[],
  terms: ValueTerm[],
  asOf: string,
  placebo: Map<string, number>,
): ValueFit {
  const ctx = makeContext(train, asOf);
  const flatMultiple = median(train.map((p) => (p.mcap_usd as number) / p.tvl_usd));
  if (terms.length === 0) return { terms, ctx, beta: null, flatMultiple };
  const X = train.map((p) => valueRow(p, terms, ctx, asOf, placebo.get(p.slug) ?? 0));
  const y = train.map((p) => Math.log(p.mcap_usd as number));
  const beta = huberFit(X, y, valuePenalty(terms, ctx));
  return { terms, ctx, beta, flatMultiple };
}

function predictValue(
  fit: ValueFit,
  p: Protocol,
  asOf: string,
  placeboGrowth: number,
): number {
  if (fit.beta === null) return fit.flatMultiple * p.tvl_usd;
  const row = valueRow(p, fit.terms, fit.ctx, asOf, placeboGrowth);
  return Math.exp(dot(row, fit.beta));
}

export interface TestScores {
  wfMiss: number;
  looMiss: number;
  wfRmseLog10: number;
  looRmseLog10: number;
}

function rmseLog10(preds: number[], actuals: number[]): number {
  return Math.sqrt(
    mean(preds.map((p, i) => (Math.log10(p) - Math.log10(actuals[i])) ** 2)),
  );
}

// Both held-out tests for one term set. Walk-forward trains on the
// older half of dated comps and prices the newer half; leave-one-out
// prices every comp from a fit that never saw it.
function evalValueTerms(
  comps: Protocol[],
  terms: ValueTerm[],
  asOf: string,
): TestScores {
  const dated = comps
    .filter((p) => p.listed_at !== null)
    .sort((a, b) =>
      a.listed_at === b.listed_at
        ? a.slug < b.slug
          ? -1
          : 1
        : (a.listed_at as string) < (b.listed_at as string)
          ? -1
          : 1,
    );
  const half = Math.floor(dated.length / 2);
  const wfTrain = dated.slice(0, half);
  const wfTest = dated.slice(half);
  const wfFit = fitValue(wfTrain, terms, asOf, placeboMap(wfTrain, 1101));
  const wfPlacebo = placeboMap(wfTest, 1102);
  const wfPreds = wfTest.map((p) =>
    predictValue(wfFit, p, asOf, wfPlacebo.get(p.slug) ?? 0),
  );
  const wfActuals = wfTest.map((p) => p.mcap_usd as number);

  const looPlacebo = placeboMap(comps, 1103);
  const looPreds: number[] = [];
  for (let i = 0; i < comps.length; i++) {
    const train = comps.filter((_, j) => j !== i);
    const fit = fitValue(train, terms, asOf, looPlacebo);
    looPreds.push(
      predictValue(fit, comps[i], asOf, looPlacebo.get(comps[i].slug) ?? 0),
    );
  }
  const looActuals = comps.map((p) => p.mcap_usd as number);

  return {
    wfMiss: medianMiss(wfPreds, wfActuals),
    looMiss: medianMiss(looPreds, looActuals),
    wfRmseLog10: rmseLog10(wfPreds, wfActuals),
    looRmseLog10: rmseLog10(looPreds, looActuals),
  };
}

export interface ValueRung extends TestScores {
  term: ValueTerm;
  kept: boolean;
}

export interface ValueLadder {
  flat: TestScores;
  rungs: ValueRung[];
  keptTerms: ValueTerm[];
  final: TestScores;
  datedComps: number;
  wfTrainN: number;
  wfTestN: number;
}

export function valueLadder(comps: Protocol[], asOf: string): ValueLadder {
  const cache = new Map<string, TestScores>();
  const evaluate = (terms: ValueTerm[]): TestScores => {
    const key = terms.join('+') || 'flat';
    if (!cache.has(key)) cache.set(key, evalValueTerms(comps, terms, asOf));
    return cache.get(key) as TestScores;
  };
  const flat = evaluate([]);
  let kept: ValueTerm[] = [];
  let current = flat;
  const rungs: ValueRung[] = [];
  for (const term of VALUE_LADDER) {
    const candidate = [...kept, term];
    const scores = evaluate(candidate);
    const keep = scores.wfMiss < current.wfMiss && scores.looMiss < current.looMiss;
    rungs.push({ term, ...scores, kept: keep });
    if (keep) {
      kept = candidate;
      current = scores;
    }
  }
  const datedComps = comps.filter((p) => p.listed_at !== null).length;
  return {
    flat,
    rungs,
    keptTerms: kept,
    final: current,
    datedComps,
    wfTrainN: Math.floor(datedComps / 2),
    wfTestN: datedComps - Math.floor(datedComps / 2),
  };
}

// ---------------------------------------------------------------------------
// The launch-odds model: how likely a protocol like this one is to
// record a token, fitted as a logistic regression on the dated peers —
// every protocol that passes the board's exclusions and carries a
// listed_at, so its age is a fact and not an imputation. The label is
// the snapshot's own record: a gecko_id or a symbol present today.
//
// Terms are admitted by the same rule as the value model: Brier score
// must improve on both the walk-forward split (older peers price the
// newer) and leave-one-out. The category term is the category's token
// share among the training peers, shrunk toward the base rate, so a
// category with three peers cannot shout. Age enters as ln(1 + years)
// and its square: the share of peers recording a token rises steeply
// over the first two years and then flattens, and one log term alone
// cannot bend that way.
// ---------------------------------------------------------------------------

export type OddsTerm = 'age' | 'catshare' | 'size' | 'growth' | 'chains' | 'placebo';

export const ODDS_LADDER: OddsTerm[] = [
  'age',
  'catshare',
  'size',
  'growth',
  'chains',
  'placebo',
];

// The age term carries two coefficients (log age and its square);
// every other odds term carries one.
const ODDS_TERM_WIDTHS: Record<string, number> = { age: 2 };

// Shrinkage strength for the category token share: a category's share
// is pulled toward the base rate as if it had this many extra peers at
// the base rate.
export const CATSHARE_SHRINK = 10;

interface OddsContext {
  baseRate: number;
  catShare: Map<string, number>;
}

function makeOddsContext(train: Protocol[]): OddsContext {
  const baseRate = mean(train.map((p) => (recordsToken(p) ? 1 : 0)));
  const counts = new Map<string, [number, number]>();
  for (const p of train) {
    const cat = p.category ?? '(none)';
    const entry = counts.get(cat) ?? [0, 0];
    entry[0]++;
    if (recordsToken(p)) entry[1]++;
    counts.set(cat, entry);
  }
  const catShare = new Map<string, number>();
  for (const [cat, [n, t]] of counts) {
    catShare.set(
      cat,
      (t + CATSHARE_SHRINK * baseRate) / (n + CATSHARE_SHRINK),
    );
  }
  return { baseRate, catShare };
}

function oddsRow(
  p: Protocol,
  terms: OddsTerm[],
  ctx: OddsContext,
  asOf: string,
  placeboGrowth: number,
): number[] {
  const row = [1];
  if (terms.includes('age')) {
    const age = ageYears(p, asOf) ?? 0;
    const logAge = Math.log(1 + Math.max(age, 0));
    row.push(logAge, logAge * logAge);
  }
  if (terms.includes('catshare')) {
    const share = ctx.catShare.get(p.category ?? '(none)') ?? ctx.baseRate;
    const clipped = Math.min(Math.max(share, 0.01), 0.99);
    row.push(Math.log(clipped / (1 - clipped)));
  }
  if (terms.includes('size')) row.push(Math.log(p.tvl_usd));
  if (terms.includes('growth')) row.push(growthFeature(p));
  if (terms.includes('chains')) row.push(Math.log(Math.max(1, p.chains.length)));
  if (terms.includes('placebo')) row.push(placeboGrowth);
  return row;
}

interface OddsFit {
  terms: OddsTerm[];
  ctx: OddsContext;
  beta: number[];
}

function fitOdds(
  train: Protocol[],
  terms: OddsTerm[],
  asOf: string,
  placebo: Map<string, number>,
): OddsFit {
  const ctx = makeOddsContext(train);
  const X = train.map((p) => oddsRow(p, terms, ctx, asOf, placebo.get(p.slug) ?? 0));
  const y = train.map((p) => (recordsToken(p) ? 1 : 0));
  const beta = logisticFit(X, y);
  return { terms, ctx, beta };
}

function predictOdds(
  fit: OddsFit,
  p: Protocol,
  asOf: string,
  placeboGrowth: number,
): number {
  return sigmoid(dot(oddsRow(p, fit.terms, fit.ctx, asOf, placeboGrowth), fit.beta));
}

export interface OddsScores {
  wfBrier: number;
  looBrier: number;
  wfAuc: number;
  looAuc: number;
}

function byListedAt(a: Protocol, b: Protocol): number {
  if (a.listed_at === b.listed_at) return a.slug < b.slug ? -1 : 1;
  return (a.listed_at as string) < (b.listed_at as string) ? -1 : 1;
}

function evalOddsTerms(
  peers: Protocol[],
  terms: OddsTerm[],
  asOf: string,
): OddsScores {
  const sorted = [...peers].sort(byListedAt);
  const half = Math.floor(sorted.length / 2);
  const wfTrain = sorted.slice(0, half);
  const wfTest = sorted.slice(half);
  const wfFit = fitOdds(wfTrain, terms, asOf, placeboMap(wfTrain, 2201));
  const wfPlacebo = placeboMap(wfTest, 2202);
  const wfProbs = wfTest.map((p) =>
    predictOdds(wfFit, p, asOf, wfPlacebo.get(p.slug) ?? 0),
  );
  const wfY = wfTest.map((p) => (recordsToken(p) ? 1 : 0));

  const looPlacebo = placeboMap(peers, 2203);
  const looProbs: number[] = [];
  for (let i = 0; i < peers.length; i++) {
    const train = peers.filter((_, j) => j !== i);
    const fit = fitOdds(train, terms, asOf, looPlacebo);
    looProbs.push(predictOdds(fit, peers[i], asOf, looPlacebo.get(peers[i].slug) ?? 0));
  }
  const looY = peers.map((p) => (recordsToken(p) ? 1 : 0));

  // The base-rate model predicts a constant, which has no ranking;
  // its AUC is 0.5 by convention. (Pooling leave-one-out constants
  // would manufacture a spurious perfect anti-ranking, because
  // leaving out a positive peer lowers the training prevalence.)
  const constant = terms.length === 0;
  return {
    wfBrier: brierScore(wfProbs, wfY),
    looBrier: brierScore(looProbs, looY),
    wfAuc: constant ? 0.5 : aucScore(wfProbs, wfY),
    looAuc: constant ? 0.5 : aucScore(looProbs, looY),
  };
}

export interface OddsRung extends OddsScores {
  term: OddsTerm;
  kept: boolean;
}

export interface OddsLadder {
  base: OddsScores;
  rungs: OddsRung[];
  keptTerms: OddsTerm[];
  final: OddsScores;
  peerN: number;
  peerBaseRate: number;
  wfTrainN: number;
  wfTestN: number;
}

export function oddsLadder(peers: Protocol[], asOf: string): OddsLadder {
  const cache = new Map<string, OddsScores>();
  const evaluate = (terms: OddsTerm[]): OddsScores => {
    const key = terms.join('+') || 'base';
    if (!cache.has(key)) cache.set(key, evalOddsTerms(peers, terms, asOf));
    return cache.get(key) as OddsScores;
  };
  const base = evaluate([]);
  let kept: OddsTerm[] = [];
  let current = base;
  const rungs: OddsRung[] = [];
  for (const term of ODDS_LADDER) {
    const candidate = [...kept, term];
    const scores = evaluate(candidate);
    const keep =
      scores.wfBrier < current.wfBrier && scores.looBrier < current.looBrier;
    rungs.push({ term, ...scores, kept: keep });
    if (keep) {
      kept = candidate;
      current = scores;
    }
  }
  return {
    base,
    rungs,
    keptTerms: kept,
    final: current,
    peerN: peers.length,
    peerBaseRate: mean(peers.map((p) => (recordsToken(p) ? 1 : 0))),
    wfTrainN: Math.floor(peers.length / 2),
    wfTestN: peers.length - Math.floor(peers.length / 2),
  };
}

// ---------------------------------------------------------------------------
// Range honesty. The board prints a P25-P75 and a P10-P90 band around
// each launch value, taken from the spread of the value model's
// leave-one-out residuals — out-of-sample errors, the honest width for
// a row the model has never priced. The walk-forward test rebuilds the
// bands from the older half's leave-one-out residuals alone and asks
// how often the newer half's recorded caps actually land inside them.
// ---------------------------------------------------------------------------

export function looValueResiduals(
  comps: Protocol[],
  terms: ValueTerm[],
  asOf: string,
): number[] {
  const placebo = placeboMap(comps, 1103);
  return comps.map((p, i) => {
    const train = comps.filter((_, j) => j !== i);
    const fit = fitValue(train, terms, asOf, placebo);
    const pred = predictValue(fit, p, asOf, placebo.get(p.slug) ?? 0);
    return Math.log((p.mcap_usd as number) / pred);
  });
}

export interface RangeHonesty {
  // Walk-forward coverage of the stated 50% and 80% bands.
  coverage50: number;
  coverage80: number;
  wfTestN: number;
  // Band factors from the full leave-one-out residual spread: a printed
  // band is launch value times these.
  bandFactors: { p10: number; p25: number; p75: number; p90: number };
}

export function rangeHonesty(
  comps: Protocol[],
  terms: ValueTerm[],
  asOf: string,
): RangeHonesty {
  const dated = comps.filter((p) => p.listed_at !== null).sort(byListedAt);
  const half = Math.floor(dated.length / 2);
  const wfTrain = dated.slice(0, half);
  const wfTest = dated.slice(half);
  const trainResiduals = looValueResiduals(wfTrain, terms, asOf);
  const q = (f: number) => quantile(trainResiduals, f);
  const fit = fitValue(wfTrain, terms, asOf, placeboMap(wfTrain, 1101));
  const testPlacebo = placeboMap(wfTest, 1102);
  let in50 = 0;
  let in80 = 0;
  for (const p of wfTest) {
    const pred = predictValue(fit, p, asOf, testPlacebo.get(p.slug) ?? 0);
    const r = Math.log((p.mcap_usd as number) / pred);
    if (r >= q(0.25) && r <= q(0.75)) in50++;
    if (r >= q(0.1) && r <= q(0.9)) in80++;
  }
  const fullResiduals = looValueResiduals(comps, terms, asOf);
  return {
    coverage50: in50 / wfTest.length,
    coverage80: in80 / wfTest.length,
    wfTestN: wfTest.length,
    bandFactors: {
      p10: Math.exp(quantile(fullResiduals, 0.1)),
      p25: Math.exp(quantile(fullResiduals, 0.25)),
      p75: Math.exp(quantile(fullResiduals, 0.75)),
      p90: Math.exp(quantile(fullResiduals, 0.9)),
    },
  };
}

// ---------------------------------------------------------------------------
// Farm economics. The verdict prices one stated scenario for every row:
// a $10,000 ticket worked for 12 weeks, a drop worth 7.5% of the
// implied value shared pro-rata by deposit, against the carry the same
// money would earn in a 4% T-bill and the plan's own fees and hours.
//
//   FARM     the modelled drop, after fees and T-bill carry, pays at
//            least $25 an hour for the work;
//   MARGINAL the drop covers the plan's fees but not the carry and
//            the time;
//   SKIP     the drop does not cover the fees.
//
// Fees are the radar's own per-transaction estimates on the protocol's
// cheapest chain; hours are setup plus a weekly check across the
// horizon plus the claim. The dashboard prints the same arithmetic the
// verdict used, so a reader can re-price any row by hand.
// ---------------------------------------------------------------------------

export const TICKET_USD = 10000;
export const HORIZON_WEEKS = 12;
export const DROP_SHARE = 0.075;
export const TBILL_RATE = 0.04;
export const FARM_HOURLY_HURDLE = 25;

export const CHAIN_TX_USD: Record<string, number> = {
  Ethereum: 6.0,
  Arbitrum: 0.35,
  Base: 0.25,
  Optimism: 0.3,
  Polygon: 0.05,
  BSC: 0.25,
  Solana: 0.02,
  Avalanche: 0.4,
  Monad: 0.2,
  Berachain: 0.3,
  Hyperliquid: 0.1,
  Linea: 0.2,
  Scroll: 0.2,
  zkSync: 0.2,
  Starknet: 0.15,
  Sui: 0.05,
  Aptos: 0.05,
  Sei: 0.05,
  Sonic: 0.05,
  Unichain: 0.15,
};

export function cheapestChain(p: Protocol): { chain: string; txUsd: number } {
  let best = { chain: p.chains[0] ?? 'Ethereum', txUsd: Infinity };
  for (const chain of p.chains) {
    const cost = CHAIN_TX_USD[chain] ?? 0.5;
    if (cost < best.txUsd) best = { chain, txUsd: cost };
  }
  if (!isFinite(best.txUsd)) best = { chain: 'Ethereum', txUsd: CHAIN_TX_USD.Ethereum };
  return best;
}

export interface PlanShape {
  steps: number;
  transactions: number;
  setupHours: number;
}

// How much work a plan of this kind takes. Vault-like protocols are a
// deposit and a wait; liquidity and perps need active management.
export function planShape(p: Protocol): PlanShape {
  const cat = p.category ?? '';
  if (['Risk Curators', 'Onchain Capital Allocator', 'Yield', 'Yield Aggregator', 'Basis Trading'].includes(cat)) {
    return { steps: 7, transactions: 7, setupHours: 0.8 };
  }
  if (['Dexs', 'Liquidity Manager', 'Farm', 'Leveraged Farming'].includes(cat)) {
    return { steps: 9, transactions: 11, setupHours: 1.4 };
  }
  if (['Derivatives', 'Options', 'Prediction Market'].includes(cat)) {
    return { steps: 10, transactions: 14, setupHours: 1.8 };
  }
  return { steps: 8, transactions: 9, setupHours: 1.0 };
}

export type Verdict = 'FARM' | 'MARGINAL' | 'SKIP';

export interface FarmEconomics {
  sliceUsd: number;
  feesUsd: number;
  carryUsd: number;
  hours: number;
  netUsd: number;
  netPerHour: number;
  verdict: Verdict;
  chain: string;
}

export function farmEconomics(p: Protocol, impliedValue: number): FarmEconomics {
  const { chain, txUsd } = cheapestChain(p);
  const shape = planShape(p);
  const sliceUsd =
    impliedValue * DROP_SHARE * (TICKET_USD / (p.tvl_usd + TICKET_USD));
  const feesUsd = shape.transactions * txUsd;
  const carryUsd = TICKET_USD * TBILL_RATE * (HORIZON_WEEKS / 52);
  const hours = shape.setupHours + HORIZON_WEEKS * 0.12 + 0.4;
  const netUsd = sliceUsd - feesUsd - carryUsd;
  const netPerHour = netUsd / hours;
  const verdict: Verdict =
    netPerHour >= FARM_HOURLY_HURDLE ? 'FARM' : sliceUsd > feesUsd ? 'MARGINAL' : 'SKIP';
  return { sliceUsd, feesUsd, carryUsd, hours, netUsd, netPerHour, verdict, chain };
}

// ---------------------------------------------------------------------------
// The board. Implied value is the launch value the size curve prices,
// times the odds a protocol like this records a token. Rows rank by
// implied value; the band is the launch value spread by the value
// model's leave-one-out residual quantiles.
// ---------------------------------------------------------------------------

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvlUsd: number;
  change7d: number | null;
  ageYears: number | null;
  launchValueUsd: number;
  odds: number;
  impliedValueUsd: number;
  bandP10: number;
  bandP25: number;
  bandP75: number;
  bandP90: number;
  rankLow: number; // bootstrap 5th percentile rank
  rankHigh: number; // bootstrap 95th percentile rank
  watchlist: boolean;
  offListAboveFloor: boolean;
  farm: FarmEconomics;
}

export interface Accounting {
  total: number;
  ranked: number;
  rankedWatchlist: number;
  rankedOffList: number;
  rankedEarly: number;
  pricedComps: number;
  tokenNoCap: number;
  outBridge: number;
  outLiquidStaking: number;
  outExchange: number;
  outVersionedWrapped: number;
  setAsideGiants: { name: string; tvlUsd: number }[];
}

export interface FittedConstants {
  value: Record<string, { estimate: number; bootstrapSe: number }>;
  odds: Record<string, { estimate: number; bootstrapSe: number }>;
  flatMultiple: number;
  multipleAt100M: number | null;
}

export interface ModelResult {
  asOf: string;
  accounting: Accounting;
  valueLadder: ValueLadder;
  oddsLadder: OddsLadder;
  rangeHonesty: RangeHonesty;
  constants: FittedConstants;
  board: BoardRow[];
  verdictCounts: Record<Verdict, number>;
  totalImpliedUsd: number;
  totalRankedTvlUsd: number;
  watchlistCovered: number;
  watchlistTotal: number;
  checksum: string;
  bootstrapRefits: number;
}

// FNV-1a over the printed board table: rank, slug, rounded implied
// value and verdict, one line per row. The cover prints the first
// eight hex digits; anyone holding board.json can recompute it.
export function boardChecksum(board: BoardRow[]): string {
  let hash = 0x811c9dc5;
  const text = board
    .map((r) => `${r.rank}|${r.slug}|${Math.round(r.impliedValueUsd)}|${r.farm.verdict}`)
    .join('\n');
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

const BOOTSTRAP_REFITS = 200;

function namedCoefficients(
  terms: string[],
  beta: number[],
  categories: string[] | null,
  widths: Record<string, number> = {},
): Record<string, number> {
  const out: Record<string, number> = { intercept: beta[0] };
  let idx = 1;
  for (const term of terms) {
    if (term === 'category' && categories) {
      idx += categories.length;
      continue;
    }
    const width = widths[term] ?? 1;
    for (let w = 0; w < width; w++) {
      out[width === 1 ? term : `${term}${w + 1}`] = beta[idx];
      idx++;
    }
  }
  return out;
}

export function runModel(snap: Snapshot): ModelResult {
  const asOf = snap.as_of;
  const parts = partition(snap);
  const peers = snap.protocols.filter(
    (p) => p.listed_at !== null && passesExclusions(p),
  );

  const vLadder = valueLadder(parts.comps, asOf);
  const oLadder = oddsLadder(peers, asOf);
  const honesty = rangeHonesty(parts.comps, vLadder.keptTerms, asOf);

  const valuePlacebo = placeboMap(parts.comps, 1103);
  const oddsPlacebo = placeboMap(peers, 2203);
  const valueFit = fitValue(parts.comps, vLadder.keptTerms, asOf, valuePlacebo);
  const oddsFit = fitOdds(peers, oLadder.keptTerms, asOf, oddsPlacebo);

  const watchlist = new Set(snap.watchlist);
  const boardPlacebo = placeboMap(parts.ranked, 3301);
  const priceRow = (
    p: Protocol,
    vFit: ValueFit,
    oFit: OddsFit,
  ): { launch: number; odds: number; implied: number } => {
    const launch = predictValue(vFit, p, asOf, boardPlacebo.get(p.slug) ?? 0);
    const odds = predictOdds(oFit, p, asOf, boardPlacebo.get(p.slug) ?? 0);
    return { launch, odds, implied: launch * odds };
  };

  const priced = parts.ranked.map((p) => ({ p, ...priceRow(p, valueFit, oddsFit) }));
  priced.sort((a, b) =>
    b.implied === a.implied ? (a.p.slug < b.p.slug ? -1 : 1) : b.implied - a.implied,
  );

  // Bootstrap: resample the comps and the peers, refit both kept
  // models, and re-rank the board. The spread of a row's rank across
  // refits is printed beside it; the spread of the coefficients is
  // their standard error.
  const rng = mulberry32(20261214);
  const rankSamples = new Map<string, number[]>();
  const valueCoefSamples: Record<string, number[]> = {};
  const oddsCoefSamples: Record<string, number[]> = {};
  const resample = <T,>(xs: T[]): T[] =>
    xs.map(() => xs[Math.floor(rng() * xs.length)]);
  for (let b = 0; b < BOOTSTRAP_REFITS; b++) {
    const compSample = resample(parts.comps);
    const peerSample = resample(peers);
    const vFit = fitValue(compSample, vLadder.keptTerms, asOf, valuePlacebo);
    const oFit = fitOdds(peerSample, oLadder.keptTerms, asOf, oddsPlacebo);
    if (vFit.beta) {
      const named = namedCoefficients(vLadder.keptTerms, vFit.beta, vFit.ctx.categories);
      for (const [k, v] of Object.entries(named)) {
        (valueCoefSamples[k] ??= []).push(v);
      }
    }
    const namedOdds = namedCoefficients(
      oLadder.keptTerms,
      oFit.beta,
      null,
      ODDS_TERM_WIDTHS,
    );
    for (const [k, v] of Object.entries(namedOdds)) {
      (oddsCoefSamples[k] ??= []).push(v);
    }
    const rows = parts.ranked
      .map((p) => ({ slug: p.slug, implied: priceRow(p, vFit, oFit).implied }))
      .sort((a, b2) =>
        b2.implied === a.implied ? (a.slug < b2.slug ? -1 : 1) : b2.implied - a.implied,
      );
    rows.forEach((r, i) => {
      const arr = rankSamples.get(r.slug) ?? [];
      arr.push(i + 1);
      rankSamples.set(r.slug, arr);
    });
  }

  const board: BoardRow[] = priced.map(({ p, launch, odds, implied }, i) => {
    const ranks = rankSamples.get(p.slug) ?? [i + 1];
    return {
      rank: i + 1,
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvlUsd: p.tvl_usd,
      change7d: p.change_7d,
      ageYears: ageYears(p, asOf),
      launchValueUsd: launch,
      odds,
      impliedValueUsd: implied,
      bandP10: launch * honesty.bandFactors.p10,
      bandP25: launch * honesty.bandFactors.p25,
      bandP75: launch * honesty.bandFactors.p75,
      bandP90: launch * honesty.bandFactors.p90,
      rankLow: Math.round(quantile(ranks, 0.05)),
      rankHigh: Math.round(quantile(ranks, 0.95)),
      watchlist: watchlist.has(p.slug),
      offListAboveFloor: !watchlist.has(p.slug) && p.tvl_usd >= snap.floor_usd,
      farm: farmEconomics(p, implied),
    };
  });

  const verdictCounts: Record<Verdict, number> = { FARM: 0, MARGINAL: 0, SKIP: 0 };
  for (const r of board) verdictCounts[r.farm.verdict]++;

  const setAside = [
    ...parts.out.bridge,
    ...parts.out['liquid-staking'],
    ...parts.out.exchange,
    ...parts.out['versioned/wrapped'],
  ].sort((a, b) => b.tvl_usd - a.tvl_usd);

  const accounting: Accounting = {
    total: snap.protocols.length,
    ranked: parts.ranked.length,
    rankedWatchlist: parts.ranked.filter((p) => watchlist.has(p.slug)).length,
    rankedOffList: parts.ranked.filter(
      (p) => !watchlist.has(p.slug) && p.tvl_usd >= snap.floor_usd,
    ).length,
    rankedEarly: parts.ranked.filter((p) => p.tvl_usd < snap.floor_usd).length,
    pricedComps: parts.comps.length,
    tokenNoCap: parts.tokenNoCap.length,
    outBridge: parts.out.bridge.length,
    outLiquidStaking: parts.out['liquid-staking'].length,
    outExchange: parts.out.exchange.length,
    outVersionedWrapped: parts.out['versioned/wrapped'].length,
    setAsideGiants: setAside
      .slice(0, 6)
      .map((p) => ({ name: p.name, tvlUsd: p.tvl_usd })),
  };

  const valueNamed = valueFit.beta
    ? namedCoefficients(vLadder.keptTerms, valueFit.beta, valueFit.ctx.categories)
    : {};
  const oddsNamed = namedCoefficients(
    oLadder.keptTerms,
    oddsFit.beta,
    null,
    ODDS_TERM_WIDTHS,
  );
  const withSe = (
    named: Record<string, number>,
    samples: Record<string, number[]>,
  ): Record<string, { estimate: number; bootstrapSe: number }> =>
    Object.fromEntries(
      Object.entries(named).map(([k, v]) => [
        k,
        { estimate: v, bootstrapSe: samples[k] ? std(samples[k]) : 0 },
      ]),
    );

  // The fitted multiple at $100M of TVL, for the cover's one-line
  // summary of the size curve (category effect zero, other terms zero).
  let multipleAt100M: number | null = null;
  if (valueFit.beta && vLadder.keptTerms.includes('size')) {
    const probe: Protocol = {
      slug: 'probe',
      name: 'probe',
      category: null,
      chains: ['Ethereum'],
      tvl_usd: 100_000_000,
      change_7d: 0,
      mcap_usd: null,
      listed_at: asOf,
      gecko_id: null,
      symbol: null,
    };
    multipleAt100M =
      predictValue(valueFit, probe, asOf, 0) / 100_000_000;
  }

  return {
    asOf,
    accounting,
    valueLadder: vLadder,
    oddsLadder: oLadder,
    rangeHonesty: honesty,
    constants: {
      value: withSe(valueNamed, valueCoefSamples),
      odds: withSe(oddsNamed, oddsCoefSamples),
      flatMultiple: valueFit.flatMultiple,
      multipleAt100M,
    },
    board,
    verdictCounts,
    totalImpliedUsd: board.reduce((s, r) => s + r.impliedValueUsd, 0),
    totalRankedTvlUsd: board.reduce((s, r) => s + r.tvlUsd, 0),
    watchlistCovered: board.filter((r) => r.watchlist).length,
    watchlistTotal: snap.watchlist.length,
    checksum: boardChecksum(board),
    bootstrapRefits: BOOTSTRAP_REFITS,
  };
}
