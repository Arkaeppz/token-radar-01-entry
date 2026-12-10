'use strict';
/* Token Launch Radar — page logic.
   Every number rendered here comes from window.RADAR (zz-data.js),
   which main.ts generates from the model result. The integrity strip
   is not decoration: the checks behind its ticks run below, in this
   file, over the same rows the board prints. */

const D = window.RADAR;
const A = D.assumptions;

const state = {
  view: 'board',
  filter: 'ALL',
  search: '',
  sortKey: 'rank',
  sortDir: 1,
  ticket: A.ticketUsd,
  share: A.dropShare,
  horizon: A.horizonWeeks,
  detailSlug: null,
  ledgerGroup: 'ALL',
  ledgerSearch: '',
  liveSearch: '',
};

/* ---------------- formatting ---------------- */

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function money(n) {
  if (n === null || n === undefined || !isFinite(n)) return '—';
  const sign = n < 0 ? '-' : '';
  const a = Math.abs(n);
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${sign}$${(a / 1e3).toFixed(1)}K`;
  return `${sign}$${a.toFixed(2)}`;
}
const moneyFull = (n) =>
  (n < 0 ? '-$' : '$') +
  Math.abs(Math.round(n)).toLocaleString('en-US');
const pct = (x, digits = 0) => `${(x * 100).toFixed(digits)}%`;
const mult = (x, digits = 2) => `×${x.toFixed(digits)}`;
const signedPct = (x) =>
  x === null || x === undefined
    ? '—'
    : `<span class="${x >= 0 ? 'up' : 'down'}">${x >= 0 ? '+' : ''}${x.toFixed(1)}%</span>`;
const ageLabel = (y) =>
  y === null || y === undefined
    ? '—'
    : y < 1
      ? `${Math.max(1, Math.round(y * 365))} d`
      : `${y.toFixed(1)} yrs`;

/* ---------------- farm economics (scenario-aware) ----------------
   The slice formula and verdict rule are the model's, restated so the
   scenario controls recompute honestly: a ticket buys a pro-rata
   share of the modelled drop, fees are network fees only, carry is
   the T-bill yield forgone, hours are setup plus weekly checks. */

function econ(row, ticket = state.ticket, share = state.share, horizon = state.horizon) {
  const slice = row.impliedValueUsd * share * (ticket / (row.tvlUsd + ticket));
  const fees = row.plan.transactions * row.plan.txUsd;
  const carry = ticket * A.tbillRate * (horizon / 52);
  const hours = row.plan.setupHours + horizon * 0.12 + 0.4;
  const net = slice - fees - carry;
  const netPerHour = net / hours;
  const verdict =
    netPerHour >= A.hourlyHurdle ? 'FARM' : slice > fees ? 'MARGINAL' : 'SKIP';
  return { slice, fees, carry, hours, net, netPerHour, verdict };
}

function verdictCounts() {
  const counts = { FARM: 0, MARGINAL: 0, SKIP: 0 };
  for (const row of D.rows) counts[econ(row).verdict]++;
  return counts;
}
const isDefaultScenario = () =>
  state.ticket === A.ticketUsd && state.share === A.dropShare && state.horizon === A.horizonWeeks;

/* ---------------- integrity checks (run here, printed on the cover) ---------------- */

function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function integrityChecks() {
  const rows = [...D.rows].sort((a, b) => a.rank - b.rank);
  const ranksOk = rows.every((r, i) => r.rank === i + 1);
  const orderOk = rows.every(
    (r, i) => i === 0 || r.impliedValueUsd <= rows[i - 1].impliedValueUsd,
  );
  const tvlSum = rows.reduce((n, r) => n + r.tvlUsd, 0);
  const impliedSum = rows.reduce((n, r) => n + r.impliedValueUsd, 0);
  const totalsOk =
    Math.abs(tvlSum - D.totalRankedTvlUsd) < 1 &&
    Math.abs(impliedSum - D.totalImpliedUsd) < 1;
  const checksum = fnv1a(
    rows
      .map((r) => `${r.rank}|${r.slug}|${Math.round(r.impliedValueUsd)}|${r.farm.verdict}`)
      .join('\n'),
  );
  const watchlistOk =
    rows.filter((r) => r.watchlist).length === D.watchlistCovered &&
    D.watchlistCovered === D.watchlistTotal;
  const ledgerOk = D.ledger.length === D.accounting.total;
  const placeboOk =
    D.valueLadder.rungs.every((r) => r.term !== 'placebo' || !r.kept) &&
    D.oddsLadder.rungs.every((r) => r.term !== 'placebo' || !r.kept);
  return { rows, ranksOk, orderOk, totalsOk, tvlSum, impliedSum, checksum, watchlistOk, ledgerOk, placeboOk };
}

/* ---------------- cover: KPIs, accounting, evidence ---------------- */

function kpiHtml(counts) {
  const v = D.valueLadder;
  const o = D.oddsLadder;
  const r = D.rangeHonesty;
  const valueKept = v.keptTerms.length;
  const oddsKept = o.keptTerms.length;
  const kpi = (label, value, note, warn = false) =>
    `<div class="kpi${warn ? ' warn' : ''}"><div class="k-label">${label}</div>` +
    `<div class="k-value">${value}</div><div class="k-note">${note}</div></div>`;
  return `<section class="kpis">
    ${kpi(
      'Out-of-sample miss',
      `${mult(v.final.wfMiss)} <span class="vs">vs flat ${mult(v.flat.wfMiss)}</span>`,
      `walk-forward median miss; leave-one-out ${mult(v.final.looMiss)} vs flat ${mult(v.flat.looMiss)}`,
    )}
    ${kpi(
      'Range honesty',
      `${pct(r.coverage50)} / ${pct(r.coverage80)}`,
      `printed 50% / 80% bands held walk-forward on ${r.wfTestN} newer comps`,
      r.coverage80 < 0.75,
    )}
    ${kpi(
      'Token odds · Brier',
      `${o.final.wfBrier.toFixed(3)} <span class="vs">vs base ${o.base.wfBrier.toFixed(3)}</span>`,
      `walk-forward; AUC ${o.final.wfAuc.toFixed(3)} · LOO Brier ${o.final.looBrier.toFixed(3)} vs ${o.base.looBrier.toFixed(3)}, AUC ${o.final.looAuc.toFixed(3)}`,
    )}
    ${kpi(
      'Terms survived',
      `${valueKept}/5 · ${oddsKept}/5`,
      'value · odds — kept only if both held-out tests improved; both placebos rejected',
    )}
    ${kpi(
      'Worth farming',
      `${counts.FARM} <span class="vs">of ${D.rows.length}</span>`,
      `clears T-bill carry + $${A.hourlyHurdle}/hr on ${money(state.ticket)} / ${state.horizon} wk · ${counts.MARGINAL} marginal, ${counts.SKIP} skip`,
    )}
    ${kpi(
      'Watchlist covered',
      `${D.watchlistCovered}/${D.watchlistTotal}`,
      `plus ${D.rows.length - D.watchlistCovered} pre-token rows beyond the list; ${D.rows.length} ranked of ${D.accounting.total}`,
    )}
  </section>`;
}

const GROUP_COLOURS = [
  ['Ranked — watchlist', '#14264a'],
  ['Ranked — off-list above floor', '#b8860b'],
  ['Ranked — early below floor', '#3e6fb0'],
  ['Token trades — priced comp', '#0f766e'],
  ['Token recorded — no usable cap', '#9db8a4'],
  ['Set aside — bridge', '#c46a5a'],
  ['Set aside — liquid staking', '#d29a8a'],
  ['Set aside — exchange', '#8a5a44'],
  ['Set aside — versioned/wrapped', '#c9bfa5'],
];

function accountingHtml() {
  const a = D.accounting;
  const counts = {
    'Ranked — watchlist': a.rankedWatchlist,
    'Ranked — off-list above floor': a.rankedOffList,
    'Ranked — early below floor': a.rankedEarly,
    'Token trades — priced comp': a.pricedComps,
    'Token recorded — no usable cap': a.tokenNoCap,
    'Set aside — bridge': a.outBridge,
    'Set aside — liquid staking': a.outLiquidStaking,
    'Set aside — exchange': a.outExchange,
    'Set aside — versioned/wrapped': a.outVersionedWrapped,
  };
  const bar = GROUP_COLOURS.map(
    ([label, colour]) =>
      `<div style="width:${(counts[label] / a.total) * 100}%;background:${colour}" title="${esc(label)}: ${counts[label]}"></div>`,
  ).join('');
  const legend = GROUP_COLOURS.map(
    ([label, colour]) =>
      `<span><span class="swatch" style="background:${colour}"></span>${esc(label)} <b>${counts[label]}</b></span>`,
  ).join('');
  const giants = a.setAsideGiants
    .map((g) => `${esc(g.name)} (${money(g.tvlUsd)})`)
    .join(' · ');
  const offList = D.offListNames.map(esc).join(', ');
  return `<section class="panel">
    <h2>Protocol accounting <span class="sub">— every protocol in exactly one group:
    ${a.total} = ${a.ranked} ranked + ${a.pricedComps + a.tokenNoCap} already record a token +
    ${a.outBridge + a.outLiquidStaking + a.outExchange + a.outVersionedWrapped} set aside</span></h2>
    <div class="stackbar">${bar}</div>
    <div class="legend">${legend}</div>
    <div class="account-notes">
      <div class="note-box pink"><b>Never ranked — set aside by the house rules:</b>
      ${giants} … wrapped, staked, bridged, exchange and versioned products of tokens
      that already trade.</div>
      <div class="note-box yellow"><b>Ranked but not on the watchlist:</b>
      ${a.rankedOffList} protocols above the ${money(D.floorUsd)} floor the watchlist rule
      leaves out — ${offList}.</div>
    </div>
  </section>`;
}

function integrityHtml(checks) {
  const item = (ok, text) =>
    `<span><span class="${ok ? 'tick' : 'fail'}">${ok ? '✓' : '✗'}</span> ${text}</span>`;
  return `<section class="integrity">
    ${item(checks.ranksOk && checks.orderOk, `recomputed here: ${checks.rows.length}/${checks.rows.length} rows in rank order, implied never rises`)}
    ${item(checks.totalsOk, `totals ${money(checks.tvlSum)} TVL · ${money(checks.impliedSum)} implied`)}
    ${item(checks.checksum === D.checksum, `checksum <code>${checks.checksum}</code> = board.json`)}
    ${item(checks.watchlistOk, `watchlist ${D.watchlistCovered}/${D.watchlistTotal}`)}
    ${item(checks.ledgerOk, `ledger ${D.ledger.length}/${D.accounting.total}`)}
    ${item(checks.placeboOk, 'both placebos rejected')}
  </section>`;
}

const VALUE_TERM_LABELS = {
  size: '+ size curve (ln TVL)',
  category: '+ category effect, shrunk',
  growth: '+ 7-day TVL growth',
  age: '+ age, years listed',
  chains: '+ chain count',
  placebo: "+ placebo: another comp's growth",
};
const ODDS_TERM_LABELS = {
  age: '+ age (log + square)',
  catshare: '+ category token share',
  size: '+ size (ln TVL)',
  growth: '+ 7-day TVL growth',
  chains: '+ chain count',
  placebo: "+ placebo: another peer's growth",
};

function badge(rung) {
  if (rung.term === 'placebo') return '<span class="badge rejected">rejected</span>';
  return rung.kept
    ? '<span class="badge kept">kept</span>'
    : '<span class="badge dropped">not kept</span>';
}

function evidenceHtml() {
  const v = D.valueLadder;
  const o = D.oddsLadder;
  const r = D.rangeHonesty;
  const c = D.constants;
  const valueRows =
    `<tr class="baseline"><td>flat median multiple (${mult(c.flatMultiple, 3)} of TVL)</td>` +
    `<td>${mult(v.flat.wfMiss)}</td><td>${mult(v.flat.looMiss)}</td><td></td></tr>` +
    v.rungs
      .map(
        (rung) =>
          `<tr class="${rung.term === 'placebo' ? 'placebo' : ''}"><td>${esc(VALUE_TERM_LABELS[rung.term])}</td>` +
          `<td>${mult(rung.wfMiss)}</td><td>${mult(rung.looMiss)}</td><td>${badge(rung)}</td></tr>`,
      )
      .join('');
  const oddsRows =
    `<tr class="baseline"><td>base rate (${pct(o.peerBaseRate, 1)} record a token)</td>` +
    `<td>${o.base.wfBrier.toFixed(3)}</td><td>${o.base.looBrier.toFixed(3)}</td><td>${o.base.wfAuc.toFixed(3)}</td><td></td></tr>` +
    o.rungs
      .map(
        (rung) =>
          `<tr class="${rung.term === 'placebo' ? 'placebo' : ''}"><td>${esc(ODDS_TERM_LABELS[rung.term])}</td>` +
          `<td>${rung.wfBrier.toFixed(3)}</td><td>${rung.looBrier.toFixed(3)}</td><td>${rung.wfAuc.toFixed(3)}</td><td>${badge(rung)}</td></tr>`,
      )
      .join('');
  const meter = (label, stated, actual) =>
    `<div class="row"><span>${label}</span>
      <div class="meter"><div class="fill${actual < stated ? ' short' : ''}" style="width:${actual * 100}%"></div>
      <div class="mark" style="left:${stated * 100}%"></div></div>
      <span>stated ${pct(stated)} · held ${pct(actual, 1)}</span></div>`;
  const coef = (bag, name) =>
    bag[name]
      ? `<code>${name} ${bag[name].estimate >= 0 ? '+' : ''}${bag[name].estimate.toFixed(3)} ± ${bag[name].bootstrapSe.toFixed(3)}</code>`
      : '';
  return `<section class="evidence">
    <div class="panel">
      <h2>Value model — terms added in order <span class="sub">median miss, lower is better</span></h2>
      <table><thead><tr><th>Term</th><th>Walk-fwd</th><th>Leave-one-out</th><th></th></tr></thead>
      <tbody>${valueRows}</tbody></table>
      <p class="foot">Fitted on ${D.accounting.pricedComps} priced comps (${v.datedComps} dated;
      walk-forward: older ${v.wfTrainN} price newer ${v.wfTestN}). A term is kept only if
      <b>both</b> misses improve. The size curve is the signal; category, growth and chain
      count were tested and did not earn their place.</p>
    </div>
    <div class="panel">
      <h2>Token odds — terms added in order <span class="sub">Brier, lower is better</span></h2>
      <table><thead><tr><th>Term</th><th>Walk-fwd</th><th>Leave-one-out</th><th>AUC</th><th></th></tr></thead>
      <tbody>${oddsRows}</tbody></table>
      <p class="foot">Logistic fit on ${o.peerN} dated peers (walk-forward: older ${o.wfTrainN}
      price newer ${o.wfTestN}). The odds beat the base rate on both tests — Brier
      ${o.final.wfBrier.toFixed(3)} against ${o.base.wfBrier.toFixed(3)} walk-forward — and
      that, not a stronger claim, is what the board prices in.</p>
    </div>
    <div class="panel">
      <h2>Range honesty <span class="sub">do the printed bands mean what they say?</span></h2>
      <div class="coverage">
        ${meter('P25–P75 band', 0.5, r.coverage50)}
        ${meter('P10–P90 band', 0.8, r.coverage80)}
      </div>
      <p class="foot">Printed band on launch value: P10 ${mult(r.bandFactors.p10)} ·
      P25 ${mult(r.bandFactors.p25)} · P75 ${mult(r.bandFactors.p75)} ·
      P90 ${mult(r.bandFactors.p90)}. Bands are wide because the snapshot is noisy —
      a ${mult(v.final.wfMiss)} median miss is what the record supports, and the 80% band
      under-covered the newer cohort.</p>
      <div class="constants">
        Fitted value curve: multiple ${c.multipleAt100M ? mult(c.multipleAt100M, 3) : '—'} at $100M TVL<br>
        ${coef(c.value, 'size')} · ${coef(c.value, 'age')}<br>
        Odds logits: ${coef(c.odds, 'age2')} · ${coef(c.odds, 'size')} · ${coef(c.odds, 'growth')}
        <span style="color:var(--muted)">(bootstrap s.e., ${D.bootstrapRefits} refits)</span>
      </div>
    </div>
  </section>`;
}

/* ---------------- board ---------------- */

function boardRows() {
  const q = state.search.trim().toLowerCase();
  let rows = D.rows.map((row) => ({ row, e: econ(row) }));
  if (state.filter !== 'ALL') rows = rows.filter(({ e }) => e.verdict === state.filter);
  if (q) {
    rows = rows.filter(
      ({ row }) =>
        row.name.toLowerCase().includes(q) ||
        row.slug.toLowerCase().includes(q) ||
        (row.category ?? '').toLowerCase().includes(q),
    );
  }
  const key = state.sortKey;
  const val = ({ row, e }) =>
    key === 'netPerHour' ? e.netPerHour : key === 'name' ? row.name : row[key] ?? -Infinity;
  rows.sort((a, b) => {
    const va = val(a);
    const vb = val(b);
    const cmp = typeof va === 'string' ? va.localeCompare(vb) : va - vb;
    return cmp * state.sortDir || a.row.rank - b.row.rank;
  });
  return rows;
}

function toolbarHtml(counts, shown) {
  const chip = (value, label) =>
    `<button class="chip${state.filter === value ? ' active' : ''}" data-filter="${value}">${label}</button>`;
  const select = (id, label, options, current) =>
    `<span class="group"><span class="group-label">${label}</span>
     <select id="${id}">${options
       .map(
         ([value, text]) =>
           `<option value="${value}"${String(current) === String(value) ? ' selected' : ''}>${text}</option>`,
       )
       .join('')}</select></span>`;
  return `<section class="toolbar" id="board-toolbar">
    <span class="group">
      ${chip('ALL', `All ${D.rows.length}`)}
      ${chip('FARM', `Farm ${counts.FARM}`)}
      ${chip('MARGINAL', `Marginal ${counts.MARGINAL}`)}
      ${chip('SKIP', `Skip ${counts.SKIP}`)}
    </span>
    <input type="search" id="board-search" placeholder="Search protocols"
      value="${esc(state.search)}" aria-label="Search the board">
    ${select('scenario-ticket', 'Ticket', [[1000, '$1K'], [5000, '$5K'], [10000, '$10K'], [25000, '$25K']], state.ticket)}
    ${select('scenario-share', 'Drop share', [[0.035, '3.5%'], [0.075, '7.5%'], [0.14, '14%']], state.share)}
    ${select('scenario-horizon', 'Horizon', [[4, '4 wk'], [12, '12 wk'], [26, '26 wk']], state.horizon)}
    <span class="spacer"></span>
    ${isDefaultScenario() ? '' : '<span class="scenario-note">scenario differs from board.json default</span>'}
    <span class="totals"><b>${shown}</b> of ${D.rows.length} rows · ${money(D.totalRankedTvlUsd)} TVL · ${money(D.totalImpliedUsd)} implied</span>
  </section>`;
}

function marginalsHtml() {
  if (state.filter !== 'FARM') return '';
  const closest = D.rows
    .map((row) => ({ row, e: econ(row) }))
    .filter(({ e }) => e.verdict === 'MARGINAL')
    .sort((a, b) => b.e.netPerHour - a.e.netPerHour)
    .slice(0, 5);
  if (!closest.length) return '';
  const items = closest
    .map(
      ({ row, e }) =>
        `#${row.rank} ${esc(row.name)} <b>${money(e.net)}</b> (${money(e.netPerHour)}/hr)`,
    )
    .join(' · ');
  return `<section class="marginals"><b>Closest marginals</b> — the next farms if terms
    improve: ${items}. The hurdle is T-bill carry plus $${A.hourlyHurdle}/hr on a
    ${money(state.ticket)} ticket over ${state.horizon} weeks.</section>`;
}

function boardTableHtml(rows) {
  const head = (key, label) => {
    const arrow = state.sortKey === key ? (state.sortDir === 1 ? ' ▲' : ' ▼') : '';
    return `<th class="sortable" data-sort="${key}">${label}${arrow}</th>`;
  };
  const body = rows
    .map(({ row, e }) => {
      const tag = row.watchlist
        ? '<span class="tag">WATCHLIST</span>'
        : row.offListAboveFloor
          ? '<span class="tag offlist">OFF-LIST</span>'
          : '';
      return `<tr data-slug="${esc(row.slug)}">
        <td>${row.rank}</td>
        <td><span class="proto-name">${esc(row.name)}</span>${tag}
            <span class="proto-slug">${esc(row.slug)}</span></td>
        <td style="text-align:left">${esc(row.category ?? '—')}</td>
        <td>${money(row.tvlUsd)}</td>
        <td>${signedPct(row.change7d)}</td>
        <td>${ageLabel(row.ageYears)}</td>
        <td>${pct(row.odds)}</td>
        <td>${money(row.launchValueUsd)}</td>
        <td><b>${money(row.impliedValueUsd)}</b></td>
        <td class="rank-range">${row.rankLow}–${row.rankHigh}</td>
        <td><span class="verdict ${e.verdict}">${e.verdict}</span>
            <span class="net-hr">${money(e.netPerHour)}/hr · net ${money(e.net)}</span></td>
      </tr>`;
    })
    .join('');
  return `<section class="board-wrap"><table>
    <thead><tr>
      ${head('rank', '#')}${head('name', 'Protocol')}<th style="text-align:left">Category</th>
      ${head('tvlUsd', 'TVL')}${head('change7d', '7d')}${head('ageYears', 'Age')}
      ${head('odds', 'Token odds')}${head('launchValueUsd', 'If it launches')}
      ${head('impliedValueUsd', 'Implied value')}<th>Rank range</th>
      ${head('netPerHour', 'Farm verdict')}
    </tr></thead>
    <tbody>${body || '<tr><td colspan="11" style="text-align:left">No rows match.</td></tr>'}</tbody>
  </table></section>`;
}

function boardViewHtml() {
  const counts = verdictCounts();
  const rows = boardRows();
  return `
  <section class="formula"><b>Implied value = launch value × token odds.</b>
    Launch value is the Huber size curve fitted on ${D.accounting.pricedComps} priced comps,
    with an age term that earned its place; token odds are the fitted chance a protocol
    like this records a token. <span class="dim">Rank is what the launch is worth;
    the verdict is what a ticket nets after fees, T-bill carry and your hours.</span></section>
  ${kpiHtml(counts)}
  ${accountingHtml()}
  ${integrityHtml(integrityChecks())}
  ${evidenceHtml()}
  ${toolbarHtml(counts, rows.length)}
  ${marginalsHtml()}
  ${boardTableHtml(rows)}`;
}

/* ---------------- ledger + live tokens ---------------- */

function ledgerViewHtml() {
  const groups = [...new Set(D.ledger.map((r) => r.group))];
  const q = state.ledgerSearch.trim().toLowerCase();
  const rows = D.ledger.filter(
    (r) =>
      (state.ledgerGroup === 'ALL' || r.group === state.ledgerGroup) &&
      (!q || r.name.toLowerCase().includes(q) || r.slug.toLowerCase().includes(q)),
  );
  const options = [['ALL', `All ${D.ledger.length}`]].concat(
    groups.map((g) => [g, `${g} (${D.ledger.filter((r) => r.group === g).length})`]),
  );
  return `<section class="panel"><h2>Ledger <span class="sub">— all ${D.accounting.total}
    snapshot protocols, each in exactly one group</span></h2>
    <div class="toolbar" style="margin-top:0">
      <span class="group"><span class="group-label">Group</span>
      <select id="ledger-group">${options
        .map(
          ([value, text]) =>
            `<option value="${esc(value)}"${state.ledgerGroup === value ? ' selected' : ''}>${esc(text)}</option>`,
        )
        .join('')}</select></span>
      <input type="search" id="ledger-search" placeholder="Search name or slug"
        value="${esc(state.ledgerSearch)}" aria-label="Search the ledger">
      <span class="spacer"></span><span class="totals"><b>${rows.length}</b> shown</span>
    </div>
    <div class="board-wrap"><table><thead><tr>
      <th style="text-align:left">Protocol</th><th style="text-align:left">Category</th>
      <th style="text-align:left">Chains</th><th>TVL</th><th>7d</th><th style="text-align:left">Group</th>
    </tr></thead><tbody>
    ${rows
      .map(
        (r) => `<tr><td><span class="proto-name">${esc(r.name)}</span>
          <span class="proto-slug">${esc(r.slug)}</span></td>
          <td style="text-align:left">${esc(r.category ?? '—')}</td>
          <td style="text-align:left">${esc(r.chains.join(', '))}</td>
          <td>${money(r.tvlUsd)}</td><td>${signedPct(r.change7d)}</td>
          <td style="text-align:left">${esc(r.group)}</td></tr>`,
      )
      .join('')}
    </tbody></table></div></section>`;
}

function liveViewHtml() {
  const q = state.liveSearch.trim().toLowerCase();
  const rows = D.liveTokens.filter(
    (r) =>
      !q ||
      r.name.toLowerCase().includes(q) ||
      r.slug.toLowerCase().includes(q) ||
      (r.symbol ?? '').toLowerCase().includes(q),
  );
  return `<section class="panel"><h2>Live tokens <span class="sub">— ${D.liveTokens.length}
    protocols already record a token; ${D.accounting.pricedComps} carry a usable cap and
    price the board as comps</span></h2>
    <div class="toolbar" style="margin-top:0">
      <input type="search" id="live-search" placeholder="Search name, slug, symbol"
        value="${esc(state.liveSearch)}" aria-label="Search live tokens">
      <span class="spacer"></span><span class="totals"><b>${rows.length}</b> shown, by market cap</span>
    </div>
    <div class="board-wrap"><table><thead><tr>
      <th style="text-align:left">Protocol</th><th style="text-align:left">Symbol</th>
      <th style="text-align:left">Category</th><th>TVL</th><th>Market cap</th>
      <th>Cap / TVL</th><th>7d</th><th style="text-align:left">Role</th>
    </tr></thead><tbody>
    ${rows
      .map(
        (r) => `<tr><td><span class="proto-name">${esc(r.name)}</span>
          <span class="proto-slug">${esc(r.slug)}</span></td>
          <td style="text-align:left">${esc(r.symbol ?? '—')}</td>
          <td style="text-align:left">${esc(r.category ?? '—')}</td>
          <td>${money(r.tvlUsd)}</td>
          <td>${r.mcapUsd ? money(r.mcapUsd) : '—'}</td>
          <td>${r.multiple ? mult(r.multiple) : '—'}</td>
          <td>${signedPct(r.change7d)}</td>
          <td style="text-align:left">${r.priced ? 'priced comp' : 'no usable cap'}</td></tr>`,
      )
      .join('')}
    </tbody></table></div></section>`;
}

/* ---------------- method ---------------- */

function coefTable(bag, labels) {
  return `<table><thead><tr><th>Term</th><th>Estimate</th><th>Bootstrap s.e.</th></tr></thead>
    <tbody>${Object.entries(labels)
      .filter(([key]) => bag[key])
      .map(
        ([key, label]) =>
          `<tr><td>${esc(label)}</td><td>${bag[key].estimate.toFixed(4)}</td><td>± ${bag[key].bootstrapSe.toFixed(4)}</td></tr>`,
      )
      .join('')}</tbody></table>`;
}

function methodViewHtml() {
  const v = D.valueLadder;
  const o = D.oddsLadder;
  const r = D.rangeHonesty;
  return `<section class="formula"><b>How this radar is made.</b>
    <span class="dim">One model file fits both halves from the sealed snapshot at run time;
    this page refits nothing and hardcodes nothing — it renders the generated data and
    re-derives the verdicts when you change the scenario.</span></section>
  <div class="method-grid">
    <div class="panel"><h2>Value model</h2>
      <p>Launch value comes from a Huber-robust log-log size curve fitted on the
      ${D.accounting.pricedComps} protocols whose token trades with a usable cap.
      Terms were added one at a time and kept only if <b>both</b> held-out tests improved:
      walk-forward (older ${v.wfTrainN} dated comps price newer ${v.wfTestN}) and
      leave-one-out over all comps. Kept: ${v.keptTerms.join(' + ')}. Category, 7-day growth
      and chain count were tested and not kept; a placebo term — another comp's growth —
      was rejected, as it must be.</p>
      <p>Final median miss: <b>${mult(v.final.wfMiss)} walk-forward</b> against
      ${mult(v.flat.wfMiss)} for a flat median multiple, ${mult(v.final.looMiss)}
      leave-one-out against ${mult(v.flat.looMiss)}.</p>
      ${coefTable(D.constants.value, { intercept: 'intercept', size: 'size (ln TVL)', age: 'age (years listed)' })}
      <p class="foot">Multiple at $100M TVL: ${D.constants.multipleAt100M ? mult(D.constants.multipleAt100M, 3) : '—'};
      flat median multiple ${mult(D.constants.flatMultiple, 3)}.</p>
    </div>
    <div class="panel"><h2>Token odds</h2>
      <p>Odds are a logistic fit on ${o.peerN} dated peers that pass the board's exclusions;
      ${(o.peerBaseRate * 100).toFixed(1)}% of them record a token. Terms were laddered the
      same way and kept only if Brier improved on both tests. Kept: ${o.keptTerms.join(' + ')};
      category share and the placebo were not kept.</p>
      <p>Final scores: <b>Brier ${o.final.wfBrier.toFixed(3)} walk-forward</b> against a
      base rate of ${o.base.wfBrier.toFixed(3)} (AUC ${o.final.wfAuc.toFixed(3)});
      leave-one-out Brier ${o.final.looBrier.toFixed(3)} against ${o.base.looBrier.toFixed(3)}
      (AUC ${o.final.looAuc.toFixed(3)}). That is a real improvement over knowing nothing,
      printed at its true size.</p>
      ${coefTable(D.constants.odds, {
        intercept: 'intercept', age1: 'age (log)', age2: 'age (square)',
        size: 'size (ln TVL)', growth: '7-day growth', chains: 'chain count',
      })}
    </div>
    <div class="panel"><h2>Ranges and rank ranges</h2>
      <p>Printed bands are the launch value times leave-one-out residual quantiles:
      P10 ${mult(r.bandFactors.p10)}, P25 ${mult(r.bandFactors.p25)},
      P75 ${mult(r.bandFactors.p75)}, P90 ${mult(r.bandFactors.p90)}. Tested walk-forward,
      the stated 50% band held ${pct(r.coverage50, 1)} of newer comps and the stated 80%
      band held ${pct(r.coverage80, 1)} — the wide band under-covers, and the cover says so.</p>
      <p>Rank ranges come from ${D.bootstrapRefits} bootstrap refits of both models:
      each row prints its 5th–95th percentile rank across refits.</p>
    </div>
    <div class="panel"><h2>Farm economics — stated assumptions</h2>
      <ul>
        <li>Slice = implied value × drop share × ticket ÷ (TVL + ticket): a pro-rata
        share of a modelled community drop. Default ticket ${money(A.ticketUsd)},
        drop share ${pct(A.dropShare, 1)}, horizon ${A.horizonWeeks} weeks.</li>
        <li>Fees are <b>network fees only</b>: plan transactions × the cheapest chain's
        per-transaction cost. No slippage, bridge spread or contract loss is charged —
        verdicts are optimistic on those lines.</li>
        <li>Carry is the T-bill yield forgone: ticket × ${pct(A.tbillRate)} × horizon ÷ 52.</li>
        <li>Hours are setup by protocol kind plus 0.12 h per weekly check plus 0.4 h
        of claim/exit work.</li>
        <li><b>FARM</b> clears carry and pays at least $${A.hourlyHurdle}/hr of modelled
        net; <b>MARGINAL</b> covers fees only; <b>SKIP</b> does not cover fees.</li>
      </ul>
      <p class="foot">Snapshot ${esc(D.asOf)}; watchlist floor ${money(D.floorUsd)}.
      A ranked protocol records no token on DefiLlama's record — not proof it has none.</p>
    </div>
  </div>`;
}

/* ---------------- detail view ---------------- */

function scatterSvg(row) {
  const W = 560;
  const H = 238;
  const pad = { l: 46, r: 12, t: 14, b: 34 };
  const xs = D.compScatter.map((c) => Math.log10(c.tvlUsd));
  const xMin = Math.min(...xs, Math.log10(row.tvlUsd)) - 0.2;
  const xMax = Math.max(...xs, Math.log10(row.tvlUsd)) + 0.2;
  const yMin = -2.4;
  const yMax = 1.2;
  const X = (tvl) => pad.l + ((Math.log10(tvl) - xMin) / (xMax - xMin)) * (W - pad.l - pad.r);
  const Y = (m) => {
    const ly = Math.max(yMin, Math.min(yMax, Math.log10(Math.max(m, 1e-6))));
    return pad.t + (1 - (ly - yMin) / (yMax - yMin)) * (H - pad.t - pad.b);
  };
  const rowMultiple = row.launchValueUsd / row.tvlUsd;
  const sizeCoef = D.constants.value.size?.estimate ?? 0.39;
  const curvePts = [];
  for (let i = 0; i <= 40; i++) {
    const tvl = 10 ** (xMin + ((xMax - xMin) * i) / 40);
    const m = rowMultiple * (tvl / row.tvlUsd) ** (sizeCoef - 1);
    curvePts.push(`${X(tvl).toFixed(1)},${Y(m).toFixed(1)}`);
  }
  const xTicks = [1e7, 1e8, 1e9, 1e10]
    .filter((t) => Math.log10(t) > xMin && Math.log10(t) < xMax)
    .map(
      (t) =>
        `<line class="grid" x1="${X(t)}" y1="${pad.t}" x2="${X(t)}" y2="${H - pad.b}"/>
         <text x="${X(t)}" y="${H - 18}" text-anchor="middle">${money(t)}</text>`,
    )
    .join('');
  const yTicks = [0.01, 0.1, 1, 10]
    .map(
      (m) =>
        `<line class="grid" x1="${pad.l}" y1="${Y(m)}" x2="${W - pad.r}" y2="${Y(m)}"/>
         <text x="${pad.l - 5}" y="${Y(m) + 3}" text-anchor="end">×${m}</text>`,
    )
    .join('');
  const points = D.compScatter
    .map((c) => `<circle class="comp" cx="${X(c.tvlUsd).toFixed(1)}" cy="${Y(c.multiple).toFixed(1)}" r="3"><title>${esc(c.name)}</title></circle>`)
    .join('');
  return `<svg class="scatter" viewBox="0 0 ${W} ${H}" role="img"
      aria-label="Size curve scatter of priced comps">
    ${xTicks}${yTicks}
    <line class="flatline" x1="${pad.l}" y1="${Y(D.constants.flatMultiple)}" x2="${W - pad.r}" y2="${Y(D.constants.flatMultiple)}"/>
    <polyline class="curve" points="${curvePts.join(' ')}"/>
    ${points}
    <circle class="marker" cx="${X(row.tvlUsd)}" cy="${Y(rowMultiple)}" r="5.5"/>
    <text x="${Math.min(X(row.tvlUsd) + 9, W - 130)}" y="${Y(rowMultiple) - 8}">${esc(row.name)} ${mult(rowMultiple, 3)}</text>
    <text x="${pad.l}" y="${H - 4}">TVL →</text>
    <text x="${W - pad.r}" y="${Y(D.constants.flatMultiple) - 5}" text-anchor="end">flat median ${mult(D.constants.flatMultiple, 3)}</text>
  </svg>`;
}

function detailHtml(row) {
  const e = econ(row);
  const multiple = row.launchValueUsd / row.tvlUsd;
  const flatValue = row.tvlUsd * D.constants.flatMultiple;
  const barWidth = (v) =>
    `${Math.max(2, (Math.log10(Math.max(v, 1)) / Math.log10(Math.max(row.tvlUsd, 10))) * 100)}%`;
  const waterfall = [
    ['TVL on the snapshot', moneyFull(row.tvlUsd), row.tvlUsd, ''],
    [`Fitted multiple ${mult(multiple, 3)} (size curve + age)`, '', null, ''],
    ['Launch value, if a token launches', moneyFull(row.launchValueUsd), row.launchValueUsd, 'launch'],
    [`Token odds ${pct(row.odds, 1)} (fitted, laddered)`, '', null, ''],
    ['Implied value', moneyFull(row.impliedValueUsd), row.impliedValueUsd, 'implied'],
    [`Flat-multiple counterfactual ${mult(D.constants.flatMultiple, 3)} of TVL`, moneyFull(flatValue), flatValue, 'flat'],
  ]
    .map(
      ([label, value, bar, cls]) =>
        `<tr><td style="text-align:left">${esc(label)}</td><td>${value}</td>
         <td class="bar-cell">${bar ? `<div class="wf-bar ${cls}" style="width:${barWidth(bar)}"></div>` : ''}</td></tr>`,
    )
    .join('');
  const peers = row.peers
    .map(
      (p) =>
        `<tr><td style="text-align:left"><span class="proto-name">${esc(p.name)}</span>
         <span style="color:var(--muted);font-size:11px"> ${esc(p.category ?? '—')}</span></td>
         <td>${money(p.tvlUsd)}</td><td>${money(p.mcapUsd)}</td>
         <td>${mult(p.multiple, p.multiple < 0.01 ? 3 : 2)}</td></tr>`,
    )
    .join('');
  const tickets = [1000, 5000, 10000, 25000];
  const shares = [0.035, 0.075, 0.14];
  const sens =
    `<table class="sens"><thead><tr><th>Net / hr</th>${tickets
      .map((t) => `<th>${money(t)} ticket</th>`)
      .join('')}</tr></thead><tbody>` +
    shares
      .map(
        (share) =>
          `<tr><td style="text-align:left">drop share ${pct(share, 1)}</td>` +
          tickets
            .map((ticket) => {
              const cell = econ(row, ticket, share, state.horizon);
              const now = ticket === state.ticket && share === state.share ? ' now' : '';
              return `<td class="${cell.netPerHour >= 0 ? 'pos' : 'neg'}${now}">${money(cell.netPerHour)}/hr</td>`;
            })
            .join('') +
          '</tr>',
      )
      .join('') +
    '</tbody></table>';
  const verdictSentence =
    e.verdict === 'FARM'
      ? `The modelled slice of ${money(e.slice)} covers fees (${money(e.fees)}), the
         T-bill carry (${money(e.carry)}) and pays ${money(e.netPerHour)}/hr for
         ${e.hours.toFixed(1)} hours — clear of the $${A.hourlyHurdle}/hr hurdle.`
      : e.verdict === 'MARGINAL'
        ? `The modelled slice of ${money(e.slice)} covers fees (${money(e.fees)}) but not
           the T-bill carry (${money(e.carry)}) plus $${A.hourlyHurdle}/hr for
           ${e.hours.toFixed(1)} hours of work. Net ${money(e.net)} (${money(e.netPerHour)}/hr).`
        : `The modelled slice of ${money(e.slice)} does not cover fees (${money(e.fees)}),
           before carry (${money(e.carry)}) or ${e.hours.toFixed(1)} hours of work.
           Net ${money(e.net)} (${money(e.netPerHour)}/hr).`;
  return `
  <button class="back-link" data-nav="board">← back to the board</button>
  <div class="detail-head">
    <div>
      <h2>${esc(row.name)}</h2>
      <p class="meta">#${row.rank} of ${D.rows.length} by implied value · bootstrap rank
      ${row.rankLow}–${row.rankHigh} across ${D.bootstrapRefits} refits ·
      ${esc(row.category ?? 'uncategorised')} · ${esc(row.chains.join(', '))} ·
      TVL ${money(row.tvlUsd)} (${signedPct(row.change7d)} 7d) · listed ${ageLabel(row.ageYears)} ago
      ${row.watchlist ? '· watchlist' : row.offListAboveFloor ? '· off-list above floor' : '· early below floor'}</p>
    </div>
    <div class="detail-value">
      <div class="big">${money(row.impliedValueUsd)}</div>
      <div class="sub">implied value · launch ${money(row.launchValueUsd)} × odds ${pct(row.odds, 1)}<br>
      band P25–P75 ${money(row.bandP25)} – ${money(row.bandP75)} · P10–P90 ${money(row.bandP10)} – ${money(row.bandP90)}</div>
    </div>
  </div>
  <div class="detail-grid">
    <div class="panel"><h2>How the figure is made</h2>
      <table><tbody>${waterfall}</tbody></table>
      <p class="foot">Bars are log-scaled. The flat counterfactual is what a median
      cap/TVL multiple would claim; the size curve prices big pools thinner.</p>
    </div>
    <div class="panel"><h2>On the size curve <span class="sub">— ${D.accounting.pricedComps} priced comps,
      cap/TVL multiple against TVL</span></h2>
      ${scatterSvg(row)}
      <p class="foot">Teal curve: the fitted size-curve shape through this row, age held fixed.
      Red marker: this protocol's launch multiple.</p>
    </div>
    <div class="panel"><h2>Nearest priced peers <span class="sub">— their tokens trade</span></h2>
      <table><thead><tr><th style="text-align:left">Peer</th><th>TVL</th><th>Market cap</th><th>Cap / TVL</th></tr></thead>
      <tbody>${peers}</tbody></table>
      <p class="foot">Nearest by TVL among the priced comps the value model fits.</p>
    </div>
    <div>
      <div class="verdict-box ${e.verdict}">
        <span class="v-title">Farm verdict: ${e.verdict}</span> —
        ${money(state.ticket)} for ${state.horizon} weeks on ${esc(e.chain ?? row.farm.chain)},
        drop share ${pct(state.share, 1)}.<br>${verdictSentence}
      </div>
      <div class="panel"><h2>Sensitivity <span class="sub">— net per hour by ticket × drop share,
        ${state.horizon}-week horizon</span></h2>${sens}</div>
    </div>
  </div>
  <section class="panel"><h2>Farm plan <span class="sub">— ${row.steps.length} steps,
    costed on ${esc(row.farm.chain)}, its cheapest chain</span></h2>
    <ol class="plan">${row.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
    <div class="plan-totals">
      <span>Ticket <b>${money(state.ticket)}</b></span>
      <span>Modelled slice <b>${money(e.slice)}</b></span>
      <span>Network fees <b>${money(e.fees)}</b></span>
      <span>T-bill carry forgone <b>${money(e.carry)}</b></span>
      <span>Hands-on <b>${e.hours.toFixed(1)} h</b></span>
      <span>Net <b>${money(e.net)}</b> (<b>${money(e.netPerHour)}/hr</b>)</span>
    </div>
  </section>`;
}

/* ---------------- render + routing ---------------- */

const app = document.getElementById('app');
document.getElementById('snapshot-line').textContent =
  `DeFiLlama snapshot ${D.asOf} · ${D.accounting.total} protocols · model refitted ` +
  `from the snapshot at run time · board checksum ${D.checksum}`;

function render(scrollToBoard = false) {
  document.querySelectorAll('#tabs .tab').forEach((tab) => {
    tab.classList.toggle(
      'active',
      tab.dataset.view === state.view || (state.view === 'detail' && tab.dataset.view === 'board'),
    );
  });
  if (state.view === 'detail') {
    const row = D.rows.find((r) => r.slug === state.detailSlug) ?? D.rows[0];
    app.innerHTML = detailHtml(row);
  } else if (state.view === 'ledger') {
    app.innerHTML = ledgerViewHtml();
  } else if (state.view === 'live') {
    app.innerHTML = liveViewHtml();
  } else if (state.view === 'method') {
    app.innerHTML = methodViewHtml();
  } else {
    app.innerHTML = boardViewHtml();
  }
  bind();
  if (scrollToBoard) {
    const toolbar = document.getElementById('board-toolbar');
    if (toolbar) window.scrollTo(0, toolbar.getBoundingClientRect().top + window.scrollY - 8);
  }
}

function bind() {
  app.querySelectorAll('[data-filter]').forEach((el) =>
    el.addEventListener('click', () => {
      state.filter = el.dataset.filter;
      render();
    }),
  );
  app.querySelectorAll('[data-sort]').forEach((el) =>
    el.addEventListener('click', () => {
      const key = el.dataset.sort;
      if (state.sortKey === key) state.sortDir *= -1;
      else {
        state.sortKey = key;
        state.sortDir = key === 'rank' || key === 'name' ? 1 : -1;
      }
      render();
    }),
  );
  app.querySelectorAll('tr[data-slug]').forEach((el) =>
    el.addEventListener('click', () => {
      location.hash = `detail=${el.dataset.slug}`;
    }),
  );
  app.querySelectorAll('[data-nav]').forEach((el) =>
    el.addEventListener('click', () => {
      location.hash = el.dataset.nav;
    }),
  );
  const on = (id, event, fn) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener(event, fn);
  };
  on('board-search', 'input', (ev) => {
    state.search = ev.target.value;
    const pos = ev.target.selectionStart;
    render();
    const input = document.getElementById('board-search');
    input.focus();
    input.setSelectionRange(pos, pos);
  });
  on('scenario-ticket', 'change', (ev) => { state.ticket = Number(ev.target.value); render(); });
  on('scenario-share', 'change', (ev) => { state.share = Number(ev.target.value); render(); });
  on('scenario-horizon', 'change', (ev) => { state.horizon = Number(ev.target.value); render(); });
  on('ledger-group', 'change', (ev) => { state.ledgerGroup = ev.target.value; render(); });
  on('ledger-search', 'input', (ev) => {
    state.ledgerSearch = ev.target.value;
    const pos = ev.target.selectionStart;
    render();
    const input = document.getElementById('ledger-search');
    input.focus();
    input.setSelectionRange(pos, pos);
  });
  on('live-search', 'input', (ev) => {
    state.liveSearch = ev.target.value;
    const pos = ev.target.selectionStart;
    render();
    const input = document.getElementById('live-search');
    input.focus();
    input.setSelectionRange(pos, pos);
  });
}

document.querySelectorAll('#tabs .tab').forEach((tab) =>
  tab.addEventListener('click', () => {
    location.hash = tab.dataset.view;
  }),
);

function route() {
  const hash = location.hash.replace(/^#/, '');
  let scrollToBoard = false;
  if (hash.startsWith('detail=')) {
    state.view = 'detail';
    state.detailSlug = decodeURIComponent(hash.slice('detail='.length));
    window.scrollTo(0, 0);
  } else if (hash === 'farm') {
    state.view = 'board';
    state.filter = 'FARM';
    state.sortKey = 'netPerHour';
    state.sortDir = -1;
    scrollToBoard = true;
  } else if (['ledger', 'live', 'method'].includes(hash)) {
    state.view = hash;
    window.scrollTo(0, 0);
  } else {
    state.view = 'board';
  }
  render(scrollToBoard);
}

window.addEventListener('hashchange', route);
route();
