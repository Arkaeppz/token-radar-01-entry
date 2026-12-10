// Token Launch Radar — entry program.
//
// Reads the sealed DefiLlama snapshot, runs the model in lib/model.ts
// (Huber size-curve value model + fitted launch-odds layer, both
// term-laddered against two held-out tests with placebo controls),
// and writes everything the bounty asks for:
//
//   /output/board.json      the ranked board with a farm plan per row
//   /output/dashboard/      the page, its source, and zz-data.js (the
//                           generated data the page renders; named to
//                           sort after the authored source so the
//                           dossier text shows the source whole)
//   /output/screenshots/    the three screenshots
//   /output/dossier.json    buildDossier from vendor/makefun-board.ts
//
// Local run:  MAKEFUN_OUTPUT_DIR=out node main.ts --input input/snapshot.json
// The grader runs it with /input/snapshot.json and /output in place.
// Two runs write byte-identical output: the model is seeded and every
// file below is written from sorted, rounded data.

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DROP_SHARE,
  FARM_HOURLY_HURDLE,
  HORIZON_WEEKS,
  TBILL_RATE,
  TICKET_USD,
  partition,
  planShape,
  runModel,
  type BoardRow,
  type Protocol,
  type Snapshot,
} from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = dirname(fileURLToPath(import.meta.url));

function argValue(flag: string): string | null {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const inputPath =
  argValue('--input') ??
  (existsSync('/input/snapshot.json')
    ? '/input/snapshot.json'
    : join(here, 'input', 'snapshot.json'));
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const snapshot = JSON.parse(readFileSync(inputPath, 'utf8')) as Snapshot;
const result = runModel(snapshot);
const parts = partition(snapshot);
const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));

// ---------------------------------------------------------------------
// Farm plans. One concrete, costed, timed plan per ranked row. The
// steps name the protocol, its cheapest chain, the ticket and the
// horizon from the model's stated assumptions; the dashboard prints
// the same steps, so the board file and the page agree word for word.
// ---------------------------------------------------------------------

function money(n: number): string {
  return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function depositStep(p: Protocol): string {
  const cat = p.category ?? '';
  if (['Dexs', 'Liquidity Manager', 'Farm', 'Leveraged Farming'].includes(cat)) {
    return (
      `Add the ${money(TICKET_USD)} as liquidity to the deepest pool and stake the LP ` +
      `token wherever the protocol runs a points program; allow 20 minutes.`
    );
  }
  if (['Derivatives', 'Options', 'Prediction Market'].includes(cat)) {
    return (
      `Deposit the ${money(TICKET_USD)} as margin and open a small delta-neutral position ` +
      `so activity accrues without directional exposure; allow 25 minutes.`
    );
  }
  if (
    ['Risk Curators', 'Onchain Capital Allocator', 'Yield', 'Yield Aggregator', 'Basis Trading'].includes(cat)
  ) {
    return (
      `Deposit the ${money(TICKET_USD)} into the main vault or strategy and confirm the ` +
      `receipt token lands in the wallet; allow 15 minutes.`
    );
  }
  return (
    `Put the ${money(TICKET_USD)} to work in the protocol's core product — deposit, ` +
    `supply or stake — and confirm the position is recorded; allow 15 minutes.`
  );
}

function farmSteps(row: BoardRow): string[] {
  const p = bySlug.get(row.slug) as Protocol;
  const chain = row.farm.chain;
  return [
    `Fund a fresh wallet on ${chain} with ${money(TICKET_USD)} in stablecoins plus a small gas reserve; the whole plan budgets ${money(row.farm.feesUsd)} of network fees and about ${row.farm.hours.toFixed(1)} hours of work.`,
    `Open ${row.name} (${row.category ?? 'uncategorised'}) on ${chain}, verify the contract addresses from the protocol's own documentation, and connect the fresh wallet; allow 10 minutes.`,
    depositStep(p),
    `Turn on every rewards, points or loyalty toggle the protocol offers and screenshot the starting balance and position; allow 5 minutes.`,
    `Check the position once a week for ${HORIZON_WEEKS} weeks, about 7 minutes each time: top up if your share of TVL falls, harvest interim rewards, and never loop leverage to chase points.`,
    `Hold the ticket for the full ${HORIZON_WEEKS}-week horizon; the modelled slice assumes a ${(DROP_SHARE * 100).toFixed(1)}% community drop share and charges ${(TBILL_RATE * 100).toFixed(0)}% T-bill carry on the ${money(TICKET_USD)}.`,
    `Watch for a token announcement or claim window at every weekly check; if a claim opens, claim promptly and record the amount against the modelled slice.`,
    `At the horizon, withdraw principal and rewards, sell or hold any token by your own rule, and log fees, hours and proceeds against this plan.`,
  ];
}

// ---------------------------------------------------------------------
// board.json — the ranked board the gate reads.
// ---------------------------------------------------------------------

const boardRows = result.board.map((row) => ({
  slug: row.slug,
  name: row.name,
  rank: row.rank,
  implied_value_usd: Math.round(row.impliedValueUsd),
  launch_value_usd: Math.round(row.launchValueUsd),
  launch_odds: Number(row.odds.toFixed(4)),
  verdict: row.farm.verdict,
  farm_steps: farmSteps(row),
}));

mkdirSync(outputDir, { recursive: true });
writeFileSync(
  join(outputDir, 'board.json'),
  JSON.stringify({ rows: boardRows }, null, 2) + '\n',
);

// ---------------------------------------------------------------------
// Dashboard data. Everything the page prints comes from the model
// result or the snapshot partition — no number is typed by hand.
// ---------------------------------------------------------------------

const groupOf = new Map<string, string>();
for (const row of result.board) {
  groupOf.set(
    row.slug,
    row.watchlist
      ? 'Ranked — watchlist'
      : row.offListAboveFloor
        ? 'Ranked — off-list above floor'
        : 'Ranked — early below floor',
  );
}
for (const p of parts.comps) groupOf.set(p.slug, 'Token trades — priced comp');
for (const p of parts.tokenNoCap) groupOf.set(p.slug, 'Token recorded — no usable cap');
const outLabels: Record<string, string> = {
  bridge: 'Set aside — bridge',
  'liquid-staking': 'Set aside — liquid staking',
  exchange: 'Set aside — exchange',
  'versioned/wrapped': 'Set aside — versioned/wrapped',
};
for (const [reason, list] of Object.entries(parts.out)) {
  for (const p of list) groupOf.set(p.slug, outLabels[reason]);
}

const ledger = snapshot.protocols.map((p) => ({
  slug: p.slug,
  name: p.name,
  category: p.category,
  chains: p.chains,
  tvlUsd: p.tvl_usd,
  change7d: p.change_7d,
  group: groupOf.get(p.slug) ?? 'Unclassified',
}));

const liveTokens = [...parts.comps, ...parts.tokenNoCap]
  .map((p) => ({
    slug: p.slug,
    name: p.name,
    symbol: p.symbol,
    category: p.category,
    chains: p.chains,
    tvlUsd: p.tvl_usd,
    change7d: p.change_7d,
    mcapUsd: p.mcap_usd,
    multiple:
      p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0
        ? p.mcap_usd / p.tvl_usd
        : null,
    priced: parts.comps.includes(p),
  }))
  .sort((a, b) => (b.mcapUsd ?? -1) - (a.mcapUsd ?? -1) || (a.slug < b.slug ? -1 : 1));

const compScatter = parts.comps
  .map((p) => ({
    name: p.name,
    tvlUsd: p.tvl_usd,
    multiple: (p.mcap_usd as number) / p.tvl_usd,
  }))
  .sort((a, b) => a.tvlUsd - b.tvlUsd);

function nearestPeers(row: BoardRow) {
  return parts.comps
    .map((p) => ({
      name: p.name,
      category: p.category,
      tvlUsd: p.tvl_usd,
      mcapUsd: p.mcap_usd as number,
      multiple: (p.mcap_usd as number) / p.tvl_usd,
      distance: Math.abs(Math.log(p.tvl_usd / row.tvlUsd)),
    }))
    .sort((a, b) => a.distance - b.distance || (a.name < b.name ? -1 : 1))
    .slice(0, 6)
    .map(({ distance, ...peer }) => peer);
}

const dashboardRows = result.board.map((row) => {
  const p = bySlug.get(row.slug) as Protocol;
  const shape = planShape(p);
  return {
    ...row,
    steps: farmSteps(row),
    plan: {
      transactions: shape.transactions,
      setupHours: shape.setupHours,
      txUsd: shape.transactions > 0 ? row.farm.feesUsd / shape.transactions : 0,
    },
    peers: nearestPeers(row),
  };
});

const data = {
  asOf: result.asOf,
  floorUsd: snapshot.floor_usd,
  assumptions: {
    ticketUsd: TICKET_USD,
    horizonWeeks: HORIZON_WEEKS,
    dropShare: DROP_SHARE,
    tbillRate: TBILL_RATE,
    hourlyHurdle: FARM_HOURLY_HURDLE,
  },
  accounting: result.accounting,
  valueLadder: result.valueLadder,
  oddsLadder: result.oddsLadder,
  rangeHonesty: result.rangeHonesty,
  constants: result.constants,
  verdictCounts: result.verdictCounts,
  totalImpliedUsd: result.totalImpliedUsd,
  totalRankedTvlUsd: result.totalRankedTvlUsd,
  watchlistCovered: result.watchlistCovered,
  watchlistTotal: result.watchlistTotal,
  checksum: result.checksum,
  bootstrapRefits: result.bootstrapRefits,
  offListNames: result.board.filter((r) => r.offListAboveFloor).map((r) => r.name),
  rows: dashboardRows,
  ledger,
  liveTokens,
  compScatter,
};

// Copy the authored dashboard and screenshots, then write the data
// file beside the page. zz-data.js sorts after index.html, so the
// dossier's text budget is spent on the authored source first.
const outDashboard = join(outputDir, 'dashboard');
const outShots = join(outputDir, 'screenshots');
mkdirSync(outDashboard, { recursive: true });
mkdirSync(outShots, { recursive: true });
for (const name of readdirSync(join(here, 'dashboard')).sort()) {
  copyFileSync(join(here, 'dashboard', name), join(outDashboard, name));
}
for (const name of readdirSync(join(here, 'screenshots')).sort()) {
  if (!name.startsWith('.')) {
    copyFileSync(join(here, 'screenshots', name), join(outShots, name));
  }
}
writeFileSync(
  join(outDashboard, 'zz-data.js'),
  'window.RADAR = ' + JSON.stringify(data) + ';\n',
);

writeFileSync(
  join(outputDir, 'dossier.json'),
  buildDossier(outputDir, { text_max_bytes: 65536 }),
);

console.log(
  `board ${boardRows.length} rows · checksum ${result.checksum} · ` +
    `verdicts ${result.verdictCounts.FARM} FARM / ${result.verdictCounts.MARGINAL} MARGINAL / ${result.verdictCounts.SKIP} SKIP`,
);
