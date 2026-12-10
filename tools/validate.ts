// Phase 1 validation harness: run the model on the sealed snapshot and
// print every number the cover will claim, then write them to a
// markdown file so they cannot be transcribed wrong.
//
//   node tools/validate.ts [snapshot.json] [numbers.md]
//
// The gate is the one set before the build: walk-forward median miss
// at most x2.6 and odds Brier at most 0.19. The harness reports the
// verdict either way; it does not tune anything to pass.

import { readFileSync, writeFileSync } from 'node:fs';
import { runModel, type ModelResult, type Snapshot } from '../lib/model.ts';

const snapshotPath = process.argv[2] ?? 'input/snapshot.json';
const outPath = process.argv[3];

const snap = JSON.parse(readFileSync(snapshotPath, 'utf8')) as Snapshot;
const started = Date.now();
const r: ModelResult = runModel(snap);
const elapsedMs = Date.now() - started;

const x = (v: number) => 'x' + v.toFixed(2);
const f3 = (v: number) => v.toFixed(3);
const pct = (v: number) => (v * 100).toFixed(1) + '%';
const usd = (v: number) =>
  v >= 1e9
    ? '$' + (v / 1e9).toFixed(2) + 'B'
    : v >= 1e6
      ? '$' + (v / 1e6).toFixed(1) + 'M'
      : '$' + Math.round(v).toLocaleString('en-US');

const lines: string[] = [];
const say = (s = '') => lines.push(s);

say('# Token Radar v3 — phase 1 model numbers');
say();
say(
  `Snapshot as of ${r.asOf}. ` +
    'All figures computed at run time from the snapshot; nothing hardcoded.',
);
say();

say('## Accounting (every protocol in exactly one group)');
const a = r.accounting;
say(
  `- ${a.total} protocols = ${a.ranked} ranked (${a.rankedWatchlist} watchlist + ` +
    `${a.rankedOffList} off-list above the floor + ${a.rankedEarly} early below it) + ` +
    `${a.pricedComps} priced comps + ${a.tokenNoCap} token recorded, no usable cap + ` +
    `${a.outBridge + a.outLiquidStaking + a.outExchange + a.outVersionedWrapped} set aside ` +
    `(bridge ${a.outBridge}, liquid staking ${a.outLiquidStaking}, exchange ${a.outExchange}, ` +
    `versioned/wrapped ${a.outVersionedWrapped})`,
);
say(
  `- Largest set aside: ${a.setAsideGiants.map((g) => `${g.name} (${usd(g.tvlUsd)})`).join(', ')}`,
);
say(`- Watchlist covered: ${r.watchlistCovered}/${r.watchlistTotal}`);
say();

say('## Value model ladder (priced comps, median multiplicative miss)');
say(
  `Comps ${a.pricedComps} (${r.valueLadder.datedComps} dated). ` +
    `Walk-forward: older ${r.valueLadder.wfTrainN} price newer ${r.valueLadder.wfTestN}. ` +
    'Leave-one-out over all comps. A term is kept only if both misses improve.',
);
say();
say('| Rung | Walk-forward miss | LOO miss | WF RMSE log10 | LOO RMSE log10 | Kept |');
say('|---|---|---|---|---|---|');
const v = r.valueLadder;
say(
  `| flat median multiple (${r.constants.flatMultiple.toFixed(3)}x TVL) | ${x(v.flat.wfMiss)} | ${x(v.flat.looMiss)} | ${f3(v.flat.wfRmseLog10)} | ${f3(v.flat.looRmseLog10)} | baseline |`,
);
for (const rung of v.rungs) {
  say(
    `| + ${rung.term} | ${x(rung.wfMiss)} | ${x(rung.looMiss)} | ${f3(rung.wfRmseLog10)} | ${f3(rung.looRmseLog10)} | ${rung.kept ? 'KEPT' : 'not kept'} |`,
  );
}
say();
say(
  `Kept terms: ${v.keptTerms.join(', ') || '(none — flat model)'} ` +
    `(${v.keptTerms.filter((t) => t !== 'placebo').length} of ${v.rungs.length - 1} real terms; ` +
    `placebo ${v.rungs[v.rungs.length - 1].kept ? 'KEPT — ALARM' : 'rejected'}).`,
);
say(
  `Final model: walk-forward miss ${x(v.final.wfMiss)} vs flat ${x(v.flat.wfMiss)}; ` +
    `LOO miss ${x(v.final.looMiss)} vs flat ${x(v.flat.looMiss)}.`,
);
if (r.constants.multipleAt100M !== null) {
  say(
    `Fitted multiple at $100M TVL: x${r.constants.multipleAt100M.toFixed(3)} ` +
      '(category effect zero, other terms zero).',
  );
}
say('Value coefficients (bootstrap SE, 200 refits):');
for (const [k, c] of Object.entries(r.constants.value)) {
  say(`- ${k}: ${c.estimate.toFixed(4)} ± ${c.bootstrapSe.toFixed(4)}`);
}
say();

say('## Launch-odds ladder (dated peers, logistic)');
const o = r.oddsLadder;
say(
  `Peers ${o.peerN} dated protocols passing the board exclusions; ` +
    `base rate ${pct(o.peerBaseRate)} record a token. ` +
    `Walk-forward: older ${o.wfTrainN} price newer ${o.wfTestN}. Leave-one-out over all peers. ` +
    'A term is kept only if Brier improves on both tests.',
);
say();
say('| Rung | WF Brier | LOO Brier | WF AUC | LOO AUC | Kept |');
say('|---|---|---|---|---|---|');
say(
  `| base rate | ${f3(o.base.wfBrier)} | ${f3(o.base.looBrier)} | ${f3(o.base.wfAuc)} | ${f3(o.base.looAuc)} | baseline |`,
);
for (const rung of o.rungs) {
  say(
    `| + ${rung.term} | ${f3(rung.wfBrier)} | ${f3(rung.looBrier)} | ${f3(rung.wfAuc)} | ${f3(rung.looAuc)} | ${rung.kept ? 'KEPT' : 'not kept'} |`,
  );
}
say();
say(
  `Kept terms: ${o.keptTerms.join(', ') || '(none — base rate)'} ` +
    `(${o.keptTerms.filter((t) => t !== 'placebo').length} of ${o.rungs.length - 1} real terms; ` +
    `placebo ${o.rungs[o.rungs.length - 1].kept ? 'KEPT — ALARM' : 'rejected'}).`,
);
say(
  `Final model: Brier ${f3(o.final.wfBrier)} walk-forward / ${f3(o.final.looBrier)} LOO ` +
    `(base rate ${f3(o.base.wfBrier)} / ${f3(o.base.looBrier)}); ` +
    `AUC ${f3(o.final.wfAuc)} / ${f3(o.final.looAuc)}.`,
);
say('Odds coefficients in logits (bootstrap SE, 200 refits):');
for (const [k, c] of Object.entries(r.constants.odds)) {
  say(`- ${k}: ${c.estimate.toFixed(4)} ± ${c.bootstrapSe.toFixed(4)}`);
}
say();

say('## Range honesty');
const h = r.rangeHonesty;
say(
  `Bands from leave-one-out residual quantiles. Walk-forward coverage ` +
    `(${h.wfTestN} newer comps): stated 50% band holds ${pct(h.coverage50)}; ` +
    `stated 80% band holds ${pct(h.coverage80)}.`,
);
say(
  `Printed band factors on launch value: P10 x${h.bandFactors.p10.toFixed(2)}, ` +
    `P25 x${h.bandFactors.p25.toFixed(2)}, P75 x${h.bandFactors.p75.toFixed(2)}, ` +
    `P90 x${h.bandFactors.p90.toFixed(2)}.`,
);
say();

say('## Board');
say(
  `${r.board.length} ranked rows, ${usd(r.totalRankedTvlUsd)} TVL, ` +
    `${usd(r.totalImpliedUsd)} total implied value. ` +
    `Verdicts on a $10,000 ticket over 12 weeks (drop share 7.5%, T-bill carry 4%): ` +
    `${r.verdictCounts.FARM} FARM (clears carry + $25/hr), ` +
    `${r.verdictCounts.MARGINAL} MARGINAL (drop covers fees only), ` +
    `${r.verdictCounts.SKIP} SKIP.`,
);
say(`Board checksum (FNV-1a over rank|slug|implied|verdict): ${r.checksum}`);
say();
say('Top 15 rows:');
say();
say('| # | Protocol | TVL | Launch value | Odds | Implied | Rank range (bootstrap) | Verdict | Net/hr |');
say('|---|---|---|---|---|---|---|---|---|');
for (const row of r.board.slice(0, 15)) {
  say(
    `| ${row.rank} | ${row.name} | ${usd(row.tvlUsd)} | ${usd(row.launchValueUsd)} | ` +
      `${pct(row.odds)} | ${usd(row.impliedValueUsd)} | ${row.rankLow}-${row.rankHigh} | ` +
      `${row.farm.verdict} | $${row.farm.netPerHour.toFixed(2)} |`,
  );
}
say();
say('FARM rows:');
for (const row of r.board.filter((row) => row.farm.verdict === 'FARM')) {
  say(
    `- #${row.rank} ${row.name}: implied ${usd(row.impliedValueUsd)}, slice $${row.farm.sliceUsd.toFixed(2)}, ` +
      `fees $${row.farm.feesUsd.toFixed(2)} on ${row.farm.chain}, carry $${row.farm.carryUsd.toFixed(2)}, ` +
      `${row.farm.hours.toFixed(1)} h, net $${row.farm.netUsd.toFixed(2)} ($${row.farm.netPerHour.toFixed(2)}/hr)`,
  );
}
say();

say('## Gate');
const wfPass = v.final.wfMiss <= 2.6;
const brierPass = o.final.wfBrier <= 0.19 && o.final.looBrier <= 0.19;
say(
  `- Walk-forward miss ${x(v.final.wfMiss)} vs gate x2.60 (leader prints x2.20): ${wfPass ? 'PASS' : 'FAIL'}`,
);
say(
  `- Odds Brier ${f3(o.final.wfBrier)} WF / ${f3(o.final.looBrier)} LOO vs gate 0.190 ` +
    `(leader prints 0.163/0.168): ${brierPass ? 'PASS' : 'FAIL'}`,
);
say(`- GATE ${wfPass && brierPass ? 'PASS' : 'FAIL'}`);
say();

const text = lines.join('\n');
console.log(text);
console.log(`\n(model run ${elapsedMs} ms)`);
if (outPath) {
  writeFileSync(outPath, text);
  console.log(`\n(written to ${outPath})`);
}
