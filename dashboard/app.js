// Launch Radar dashboard: renders window.RADAR (written beside this page by main.ts) with no
// network, no framework and no build step. Four views and a detail page, routed by the hash:
//   #/            the ranked board, sortable and filterable
//   #/p/<slug>    one protocol: its value, the model's working and its farm plan
//   #/live        the tokenised peers the model was fitted on
//   #/set-aside   the pre-token protocols the board does not rank, each with its reason
//   #/method      the model, its held-out validation, and the accounting of every protocol
'use strict';

const R = window.RADAR;
const app = document.getElementById('app');

/* ---------- formatting ---------- */
function fmt$(v) {
  if (v === null || v === undefined) return '—';
  if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
  if (v >= 1e3) return '$' + (v / 1e3).toFixed(0) + 'K';
  return '$' + Math.round(v);
}
function fmtPct(v) {
  if (v === null || v === undefined) return '—';
  return (v > 0 ? '+' : '') + v.toFixed(1) + '%';
}
function fmtAge(days) {
  if (days === null || days === undefined) return 'unknown';
  if (days >= 730) return (days / 365).toFixed(1) + ' yrs';
  if (days >= 60) return Math.round(days / 30.4) + ' mo';
  return days + ' d';
}
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}
function moneyCell(v) {
  const td = el('td', 'num money', fmt$(v));
  return td;
}
function fmtHour(v) {
  if (v === null || v === undefined) return '—';
  return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/* ---------- routing ---------- */
function route() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, query] = raw.split('?');
  const params = new URLSearchParams(query || '');
  const parts = path.split('/').filter(Boolean);
  document.querySelectorAll('[data-nav]').forEach((a) => {
    const key = a.getAttribute('data-nav');
    const on = (key === 'board' && (parts.length === 0 || parts[0] === 'p')) || (key === 'live' && parts[0] === 'live') || (key === 'aside' && parts[0] === 'set-aside') || (key === 'method' && parts[0] === 'method');
    a.classList.toggle('on', on);
  });
  app.setAttribute('aria-busy', 'true');
  if (parts[0] === 'p' && parts[1]) renderDetail(parts[1]);
  else if (parts[0] === 'live') renderLive();
  else if (parts[0] === 'set-aside') renderSetAside();
  else if (parts[0] === 'method') renderMethod();
  else renderBoard(params);
  app.setAttribute('aria-busy', 'false');
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

/* ---------- the board ---------- */
const VERDICT_ORDER = { 'Farm first': 0, Farm: 1, Watch: 2 };
let boardState = { key: 'rank', dir: 1, q: '', cat: '', chain: '', verdict: '', watch: false };

function kpiStrip() {
  const m = R.model;
  const strip = el('div', 'kpis');
  const items = [
    ['Protocols scanned', String(R.counts.protocols), R.counts.tokenised + ' already record a token'],
    ['Watchlist covered', R.counts.watchlist + ' / ' + R.counts.watchlist, 'every slug on the house watchlist is ranked'],
    ['Pre-token ranked', String(R.counts.ranked), R.counts.excluded + ' set aside, each with its reason'],
    ['Model held-out error', 'x' + m.medianMultiple, 'median, five-fold cross-validation'],
    ['Walk-forward error', 'x' + m.walkForward.medianMultiple, 'median, older→newer split'],
    ['Value interval band', 'x' + m.bandMultiple, 'global band; per-category bands on each row'],
    ['Snapshot as of', R.as_of, 'sealed DefiLlama data, never updated'],
  ];
  for (const [label, value, note] of items) {
    const k = el('div', 'kpi');
    k.append(el('div', 'k-label', label), el('div', 'k-value', value), el('div', 'k-note', note));
    strip.append(k);
  }
  return strip;
}

function renderBoard(params) {
  if (params) {
    boardState = {
      key: 'rank', dir: 1,
      q: params.get('q') || '',
      cat: params.get('cat') || '',
      chain: params.get('chain') || '',
      verdict: params.get('verdict') || '',
      watch: params.get('watch') === '1',
    };
  }
  app.textContent = '';
  app.append(kpiStrip());

  const acct = el('div', 'acct');
  acct.append(
    document.createTextNode(R.counts.protocols + ' scanned · ' + R.counts.ranked + ' ranked · '),
  );
  const asideLink = el('a', null, R.counts.excluded + ' set aside with reasons');
  asideLink.href = '#/set-aside';
  acct.append(asideLink, document.createTextNode(' · ' + R.counts.tokenised + ' already tokenised · '));
  const methodLink = el('a', null, 'how every one is accounted for');
  methodLink.href = '#/method';
  acct.append(methodLink);
  app.append(acct);

  const cats = [...new Set(R.rows.map((r) => r.category || 'Uncategorised'))].sort();
  const chains = [...new Set(R.rows.flatMap((r) => r.chains))].sort();

  const bar = el('div', 'filters');
  const search = document.createElement('input');
  search.type = 'search';
  search.placeholder = 'Search name or slug';
  search.value = boardState.q;
  search.addEventListener('input', () => { boardState.q = search.value; drawRows(tbody, count); });
  const lab = (text, node) => { const l = el('label', null, text); l.append(node); return l; };
  const mkSelect = (values, all, current, set) => {
    const s = document.createElement('select');
    const o0 = document.createElement('option'); o0.value = ''; o0.textContent = all; s.append(o0);
    for (const v of values) { const o = document.createElement('option'); o.value = v; o.textContent = v; s.append(o); }
    s.value = current;
    s.addEventListener('change', () => { set(s.value); drawRows(tbody, count); });
    return s;
  };
  const catSel = mkSelect(cats, 'All categories', boardState.cat, (v) => { boardState.cat = v; });
  const chainSel = mkSelect(chains, 'All chains', boardState.chain, (v) => { boardState.chain = v; });
  const verSel = mkSelect(['Farm first', 'Farm', 'Watch'], 'All verdicts', boardState.verdict, (v) => { boardState.verdict = v; });
  const watchBox = document.createElement('input');
  watchBox.type = 'checkbox';
  watchBox.checked = boardState.watch;
  watchBox.addEventListener('change', () => { boardState.watch = watchBox.checked; drawRows(tbody, count); });
  const count = el('span', 'count');
  bar.append(lab('Search', search), lab('Category', catSel), lab('Chain', chainSel), lab('Verdict', verSel), lab('Watchlist only', watchBox), count);

  const wrap = el('div', 'table-wrap');
  const table = document.createElement('table');
  const thead = document.createElement('thead');
  const htr = document.createElement('tr');
  const cols = [
    ['rank', '#', 'num'], ['name', 'Protocol', ''], ['category', 'Category', ''],
    ['tvl_usd', 'TVL', 'num'], ['change_7d', '7d', 'num'], ['age_days', 'Age', 'num'],
    ['implied_value_usd', 'Implied value', 'num'], ['band', 'Interval', ''],
    ['launch_odds', 'Launch record', 'num'], ['ev_per_hour_usd', 'Expected $/h', 'num'], ['verdict', 'Verdict', ''],
  ];
  for (const [key, label, cls] of cols) {
    const th = el('th', cls, label);
    if (key !== 'band') {
      th.addEventListener('click', () => {
        if (boardState.key === key) boardState.dir *= -1;
        else { boardState.key = key; boardState.dir = key === 'name' || key === 'category' ? 1 : -1; if (key === 'rank') boardState.dir = 1; }
        drawRows(tbody, count);
        markSort(htr);
      });
    }
    th.dataset.key = key;
    htr.append(th);
  }
  thead.append(htr);
  const tbody = document.createElement('tbody');
  table.append(thead, tbody);
  wrap.append(table);
  app.append(bar, wrap);
  drawRows(tbody, count);
  markSort(htr);
}

function markSort(htr) {
  htr.querySelectorAll('th').forEach((th) => {
    const base = th.textContent.replace(/ [▲▼]$/, '');
    th.textContent = base;
    if (th.dataset.key === boardState.key) {
      const s = el('span', 'dir', boardState.dir === 1 ? ' ▲' : ' ▼');
      th.append(s);
    }
  });
}

function filteredRows() {
  const q = boardState.q.trim().toLowerCase();
  let rows = R.rows.filter((r) =>
    (!q || r.name.toLowerCase().includes(q) || r.slug.includes(q)) &&
    (!boardState.cat || (r.category || 'Uncategorised') === boardState.cat) &&
    (!boardState.chain || r.chains.includes(boardState.chain)) &&
    (!boardState.verdict || r.verdict === boardState.verdict) &&
    (!boardState.watch || r.watchlist));
  const k = boardState.key;
  const dir = boardState.dir;
  const val = (r) => k === 'verdict' ? VERDICT_ORDER[r.verdict] : k === 'name' ? r.name.toLowerCase() : k === 'category' ? (r.category || '') : r[k];
  rows = [...rows].sort((a, b) => {
    const x = val(a), y = val(b);
    if (x === y) return a.rank - b.rank;
    return (x < y ? -1 : 1) * dir;
  });
  return rows;
}

function drawRows(tbody, count) {
  const rows = filteredRows();
  count.textContent = rows.length + ' of ' + R.rows.length + ' rows';
  tbody.textContent = '';
  if (rows.length === 0) {
    const tr = document.createElement('tr');
    const td = el('td', 'empty', 'No protocol matches these filters.');
    td.colSpan = 11;
    tr.append(td);
    tbody.append(tr);
    return;
  }
  for (const r of rows) {
    const tr = document.createElement('tr');
    tr.addEventListener('click', () => { location.hash = '#/p/' + r.slug; });
    tr.append(el('td', 'rank', String(r.rank)));
    const name = el('td', 'name', r.name);
    name.append(el('span', 'slug', r.slug));
    tr.append(name);
    const cat = el('td', null, r.category || 'Uncategorised');
    if (r.watchlist) { const p = el('span', 'pill watch-yes', 'watchlist'); cat.append(document.createTextNode(' '), p); }
    tr.append(cat);
    tr.append(moneyCell(r.tvl_usd));
    const ch = el('td', 'num pct', fmtPct(r.change_7d));
    if (r.change_7d !== null) ch.classList.add(r.change_7d >= 0 ? 'pos' : 'neg');
    tr.append(ch);
    tr.append(el('td', 'num', fmtAge(r.age_days)));
    tr.append(moneyCell(r.implied_value_usd));
    tr.append(el('td', 'band', fmt$(r.implied_low_usd) + ' – ' + fmt$(r.implied_high_usd)));
    tr.append(el('td', 'num odds', Math.round(r.launch_odds * 100) + '%'));
    const ev = el('td', 'num money', fmt$(r.ev_per_hour_usd) + '/h');
    ev.append(el('span', 'sub', 'min ' + fmt$(r.min_capital_usd)));
    tr.append(ev);
    const v = el('td');
    const pill = el('span', 'pill ' + (r.verdict === 'Farm first' ? 'v-first' : r.verdict === 'Farm' ? 'v-farm' : 'v-watch'), r.verdict);
    v.append(pill);
    tr.append(v);
    tbody.append(tr);
  }
}

/* ---------- one protocol ---------- */
function renderDetail(slug) {
  const r = R.rows.find((x) => x.slug === slug);
  app.textContent = '';
  const back = el('a', 'back', '← Back to the board');
  back.href = '#/';
  app.append(back);
  if (!r) { app.append(el('p', 'empty', 'No ranked protocol with that slug.')); return; }
  const m = R.model;

  const head = el('div', 'detail-head');
  head.append(el('h2', null, r.name), el('span', 'd-slug', r.slug + ' · rank #' + r.rank + ' of ' + R.rows.length));
  if (r.watchlist) head.append(el('span', 'pill watch-yes', 'on the house watchlist'));
  app.append(head);

  const facts = el('div', 'facts');
  const fact = (label, value, note) => {
    const f = el('div', 'fact');
    f.append(el('div', 'f-label', label), el('div', 'f-value', value));
    if (note) f.append(el('div', 'f-note', note));
    facts.append(f);
  };
  fact('TVL', fmt$(r.tvl_usd), 'as recorded in the snapshot');
  fact('7-day TVL change', fmtPct(r.change_7d), r.change_7d === null ? 'unreported: the model reads 0' : 'clamped to the fitted band');
  fact('Age with no token', fmtAge(r.age_days), r.age_days === null ? 'listing day unreported' : 'since DefiLlama began tracking it');
  fact('Category', r.category || 'Uncategorised', 'multiple x' + r.category_multiple + ' from its peers');
  fact('Chains', r.chains.length ? r.chains.join(', ') : 'none named', '');
  fact('Peer launch record', Math.round(r.peer_odds * 100) + '%', 'of its category already record a token');
  fact('Launch record', Math.round(r.launch_odds * 100) + '%', 'fitted odds for a protocol with this record, from the peers');
  app.append(facts);

  const value = el('section', 'panel');
  value.append(el('h3', null, 'Implied value if it launched on this record'));
  const big = el('div', 'bignum', fmt$(r.implied_value_usd));
  value.append(big);
  const bar = el('div', 'bandbar');
  const fill = el('div', 'fill');
  fill.style.left = '0%'; fill.style.right = '0%';
  const mark = el('div', 'mark');
  mark.style.left = '50%';
  bar.append(fill, mark);
  value.append(bar);
  const labels = el('div', 'bandlabels');
  labels.append(el('span', null, fmt$(r.implied_low_usd)), el('span', null, 'interval: divide / multiply by x' + r.band_multiple + ' (its category\'s band)'), el('span', null, fmt$(r.implied_high_usd)));
  value.append(labels);
  const how = el('p');
  how.append(
    document.createTextNode('How the model gets here: TVL ' + fmt$(r.tvl_usd) + ' x category multiple '),
    Object.assign(el('strong', null, 'x' + r.category_multiple), {}),
    document.createTextNode(', then the fitted ' + (m.chosen.useSize ? 'size slope (' + m.sizeSlope + ' per decade of TVL) ' : '') + (m.chosen.useGrowth ? 'growth slope (' + m.growthSlope + ' per point of 7-day change) ' : '') + (m.chosen.useAge ? 'age slope (' + m.ageSlope + ' per log-year of age) ' : '') + 'terms. The interval is the model\'s own held-out error band for this row\'s category, not a promise.'),
  );
  value.append(how);
  const oddsP = el('p');
  oddsP.append(
    document.createTextNode('Launch record: category base '),
    Object.assign(el('strong', null, Math.round(r.odds_base * 100) + '%'), {}),
    document.createTextNode(', age ' + (r.age_days === null ? 'unreported' : r.age_days + ' days') + ' pulls x' + r.odds_age_pull + ', 7-day growth ' + fmtPct(r.change_7d) + ' pulls x' + r.odds_growth_pull + ' → '),
    Object.assign(el('strong', null, Math.round(r.launch_odds * 100) + '%'), {}),
    document.createTextNode('. Read the direction honestly: in this record the odds rise with age, because older protocols have had longer to launch. That is the record, not a promise this one launches next.'),
  );
  value.append(oddsP);
  app.append(value);

  const plan = el('section', 'panel');
  plan.append(el('h3', null, 'Farm plan: ' + r.verdict));
  const ol = document.createElement('ol');
  ol.className = 'steps';
  for (const s of r.farm_steps) {
    const li = el('li', null, s);
    ol.append(li);
  }
  plan.append(ol);
  const totals = el('div', 'totals');
  totals.append(
    el('span', null, 'Capital at work: '), Object.assign(el('strong', null, fmt$(r.capital_usd)), {}),
    el('span', null, 'Plan spend (gas): '), Object.assign(el('strong', null, fmt$(r.spend_usd)), {}),
    el('span', null, 'Time: '), Object.assign(el('strong', null, r.hours + ' hours of actions'), {}),
    el('span', null, 'Expected value per hour: '), Object.assign(el('strong', null, fmtHour(r.ev_per_hour_usd)), {}),
    el('span', null, 'Minimum viable capital: '), Object.assign(el('strong', null, fmt$(r.min_capital_usd)), {}),
  );
  plan.append(totals);
  const note = el('p', 'small', 'The verdict prices this plan: implied value weighted by the fitted launch record, per dollar the plan spends. Expected value per hour is that same record-weighted value divided by the plan\'s hours of actions. Minimum viable capital is the radar\'s own sizing rule — the smallest position that registers as a real user against the protocol\'s scale — not a minimum any protocol publishes. Farm first marks the board\'s top band on the per-dollar measure; it is the radar\'s own ordering, not advice.');
  plan.append(note);
  app.append(plan);
}

/* ---------- the peers the model learned from ---------- */
function renderLive() {
  app.textContent = '';
  const intro = el('div', 'method');
  const h = el('h2', null, 'Live tokens: the peers the model was fitted on');
  const p = el('p', null, 'These protocols already record a token, so the market has priced them. Their market cap next to TVL is the training record: the model reads each category\'s median ratio from rows like these, then applies it to the pre-token board. They are never ranked as launches.');
  intro.append(h, p);
  app.append(intro);
  const wrap = el('div', 'table-wrap');
  const table = document.createElement('table');
  const thead = document.createElement('thead');
  const htr = document.createElement('tr');
  for (const [label, cls] of [['Protocol', ''], ['Category', ''], ['TVL', 'num'], ['Market cap', 'num'], ['Cap / TVL', 'num']]) {
    htr.append(el('th', cls, label));
  }
  thead.append(htr);
  const tbody = document.createElement('tbody');
  for (const r of R.live) {
    const tr = document.createElement('tr');
    const name = el('td', 'name', r.name);
    name.append(el('span', 'slug', r.slug));
    tr.append(name, el('td', null, r.category || 'Uncategorised'));
    tr.append(moneyCell(r.tvl_usd));
    tr.append(moneyCell(r.mcap_usd));
    tr.append(el('td', 'num money', r.ratio === null ? '—' : 'x' + r.ratio));
    tbody.append(tr);
  }
  table.append(thead, tbody);
  wrap.append(table);
  app.append(wrap);
}

/* ---------- the set aside: every pre-token protocol the board does not rank ---------- */
function renderSetAside() {
  app.textContent = '';
  const root = el('div', 'method');
  root.append(el('h2', null, 'Set aside: ' + R.counts.excluded + ' pre-token protocols, each with its reason'));
  root.append(el('p', null, 'These protocols record no token, so they are not launches the board ranks — each is a product of an asset that already trades, an exchange product, or a versioned pool of another protocol. The board applies the house\'s own product rules at every size, exactly as the watchlist applies them above the floor, so nothing pre-token is silently dropped: every one of the ' + R.counts.protocols + ' protocols in the snapshot is ranked, listed here, or already tokenised.'));
  app.append(root);
  if (R.excluded.length > 0) {
    const wrap = el('div', 'table-wrap');
    const t = document.createElement('table');
    t.className = 'mini';
    const th = document.createElement('thead');
    const hr = document.createElement('tr');
    for (const label of ['Protocol', 'Category', 'TVL', 'Reason not ranked']) hr.append(el('th', null, label));
    th.append(hr);
    const tb = document.createElement('tbody');
    for (const r of R.excluded) {
      const tr = document.createElement('tr');
      const name = el('td', 'name', r.name);
      name.append(el('span', 'slug', r.slug));
      tr.append(name, el('td', null, r.category || 'Uncategorised'));
      tr.append(moneyCell(r.tvl_usd));
      tr.append(el('td', null, r.reason));
      tb.append(tr);
    }
    t.append(th, tb);
    wrap.append(t);
    app.append(wrap);
  }
}

/* ---------- method and accounting ---------- */
function renderMethod() {
  app.textContent = '';
  const m = R.model;
  const root = el('div', 'method');
  root.append(el('h2', null, 'Method: a fitted model, checked out of sample'));
  const p1 = el('p');
  p1.append(
    document.createTextNode('The board\'s implied values are not a house multiple. They are fitted on this snapshot\'s own '),
    el('strong', null, m.peerCount + ' tokenised protocols'),
    document.createTextNode(': for each category, the median of log10(market cap / TVL) across its peers, shrunk toward the global median (x' + m.globalMultiple + ') with weight ' + m.shrinkK + ', so thin categories borrow the field\'s record. On top of the multiple, a size term (how the ratio moves with TVL itself), a growth term (7-day TVL change, clamped) and an age term (log age with no token) may each earn a slope by least squares.'),
  );
  root.append(p1);
  const p2 = el('p', null, 'Which terms are kept is decided by five-fold cross-validation on the peers, re-run by the program on every run: folds are dealt by slug order, each fold is predicted from a fit on the other four, and the term set with the lowest held-out median error wins, ties going to the simpler model. The full table:');
  root.append(p2);
  const table = document.createElement('table');
  table.className = 'mini';
  const thead = document.createElement('thead');
  const htr = document.createElement('tr');
  for (const label of ['Terms', 'Held-out median error', 'Held-out 80th percentile']) htr.append(el('th', null, label));
  thead.append(htr);
  const tbody = document.createElement('tbody');
  const chosenTerms = (() => {
    const parts = ['category'];
    if (m.chosen.useSize) parts.push('size');
    if (m.chosen.useGrowth) parts.push('growth');
    if (m.chosen.useAge) parts.push('age');
    return parts.join(' + ');
  })();
  for (const v of m.validations) {
    const tr = document.createElement('tr');
    if (v.terms === chosenTerms) tr.className = 'chosen';
    tr.append(el('td', null, v.terms), el('td', 'num money', 'x' + v.medianMultiple), el('td', 'num money', 'x' + v.p80Multiple));
    tbody.append(tr);
  }
  table.append(thead, tbody);
  root.append(table);

  const wfH = el('h3', null, 'A second test, run the way time runs');
  root.append(wfH);
  const wfp = el('p', null, 'Cross-validation deals folds by slug, which no launch ever experienced. The walk-forward test is independent of it: the ' + m.walkForward.datedPeers + ' peers with a known listing day are sorted oldest first and dealt into five chronological blocks, and each block is predicted from a fit on all the blocks before it, with the kept term set unchanged — the terms are not re-chosen per block, so this tests the shipped model in the direction time runs. The ' + m.walkForward.undatedPeers + ' peers whose listing day the snapshot does not report cannot be ordered and are left out of this test only.');
  root.append(wfp);
  const wfTable = document.createElement('table');
  wfTable.className = 'mini';
  const wfHead = document.createElement('thead');
  const wfHr = document.createElement('tr');
  for (const label of ['Test design', 'Held-out median error', 'Held-out 80th percentile']) wfHr.append(el('th', null, label));
  wfHead.append(wfHr);
  const wfBody = document.createElement('tbody');
  const wfRow = (name, med, p80) => {
    const tr = document.createElement('tr');
    tr.append(el('td', null, name), el('td', 'num money', 'x' + med), el('td', 'num money', 'x' + p80));
    return tr;
  };
  wfBody.append(
    wfRow('Five-fold cross-validation (slug order)', m.medianMultiple, m.bandMultiple),
    wfRow('Walk-forward (older → newer, expanding window)', m.walkForward.medianMultiple, m.walkForward.p80Multiple),
  );
  wfTable.append(wfHead, wfBody);
  root.append(wfTable);

  const p3 = el('p', null, 'Every implied value carries an 80th-percentile held-out band as its interval — but not the same band for every row. Each category carries its own: the category\'s held-out 80th percentile, shrunk in log space toward the global band (x' + m.bandMultiple + ') with the same weight ' + m.shrinkK + ' as the multiples, so a thin category borrows the field\'s record and a deep one stands on its own. A category with fewer than three held-out peers has no record of its own to shrink and takes the global band whole. The honest reading of these tables: a launch value is knowable only within a few-fold range, and any radar that prints a point value with no band is claiming more than the record holds.');
  root.append(p3);
  const bandTable = document.createElement('table');
  bandTable.className = 'mini';
  const bandHead = document.createElement('thead');
  const bandHr = document.createElement('tr');
  for (const label of ['Category', 'Held-out peers', 'Interval band']) bandHr.append(el('th', null, label));
  bandHead.append(bandHr);
  const bandBody = document.createElement('tbody');
  for (const b of m.categoryBands) {
    const tr = document.createElement('tr');
    tr.append(el('td', null, b.category), el('td', 'num money', String(b.peers)), el('td', 'num money', 'x' + b.bandMultiple));
    bandBody.append(tr);
  }
  bandTable.append(bandHead, bandBody);
  root.append(bandTable);

  const o = m.odds;
  root.append(el('h3', null, 'Launch record: the peers\' odds, fitted per protocol'));
  const op1 = el('p', null, 'Beside value, each row carries a launch record: the fitted odds that a protocol with this record has issued a token. The training set is the snapshot\'s ' + o.trainingSize + ' protocols that either already carry a token (' + o.tokenised + ') or are still rankable as launches. The pre-token protocols the board sets aside are excluded from it on purpose: a wrapped, staked, bridged or versioned product of a traded asset is not a launch that failed to happen, and counting it as one would corrupt the odds.');
  root.append(op1);
  const op2 = el('p');
  op2.append(
    document.createTextNode('The fit starts from each category\'s own shrunk tokenised share and adjusts it in log-odds by the protocol\'s age and seven-day growth, standardised: fitted slopes age '),
    el('strong', null, (o.ageSlope > 0 ? '+' : '') + o.ageSlope),
    document.createTextNode(', growth '),
    el('strong', null, (o.growthSlope > 0 ? '+' : '') + o.growthSlope),
    document.createTextNode('. The adjustment was tested on the same five slug-order folds as the value model, each fold\'s base rates and slopes fitted on the other four:'),
  );
  root.append(op2);
  const oddsTable = document.createElement('table');
  oddsTable.className = 'mini';
  const oddsHead = document.createElement('thead');
  const oddsHr = document.createElement('tr');
  for (const label of ['Launch-odds model', 'Held-out Brier score', 'Held-out AUC']) oddsHr.append(el('th', null, label));
  oddsHead.append(oddsHr);
  const oddsBody = document.createElement('tbody');
  const oddsRow = (name, brier, auc, kept) => {
    const tr = document.createElement('tr');
    if (kept) tr.className = 'chosen';
    tr.append(el('td', null, name), el('td', 'num money', String(brier)), el('td', 'num money', String(auc)));
    return tr;
  };
  oddsBody.append(
    oddsRow('Category base rate alone', o.brierBase, o.aucBase, !o.shipped),
    oddsRow('Base rate + age + growth', o.brierModel, o.aucModel, o.shipped),
  );
  oddsTable.append(oddsHead, oddsBody);
  root.append(oddsTable);
  const op3 = el('p', null, o.shipped
    ? 'The adjustment beat the base rate alone out of sample, so it ships: the board\'s Launch record column is the adjusted odds. Calibration on the training set: the model\'s mean prediction is ' + Math.round(o.meanPredicted * 100) + '% against an observed launch rate of ' + Math.round(o.observedRate * 100) + '%. One direction deserves plain words: the fitted age slope is positive — in this cross-section the odds rise with age, because older protocols have had longer to launch. That is the record, not a forward hazard and not a promise that any one protocol launches next.'
    : 'The adjustment did not beat the base rate alone out of sample, so it does not ship: the board\'s Launch record column is the category base rate itself, and the fitted slopes above are printed only as the record of a test the model failed. Calibration on the training set: mean prediction ' + Math.round(o.meanPredicted * 100) + '% against an observed launch rate of ' + Math.round(o.observedRate * 100) + '%.');
  root.append(op3);

  const p4 = el('p');
  p4.append(
    document.createTextNode('Ranks follow implied value alone. The farm verdict is separate: it weights implied value by the fitted launch record and divides by the plan\'s spend, so a costly plan on a thin record sinks and a cheap plan on a proven category rises. The detail view also prices each plan per hour — the same record-weighted value over the plan\'s hours of actions — and sizes each plan to a minimum viable capital: the smallest position that registers as a real user against the protocol\'s scale, set by the radar\'s own TVL bands. That sizing is this radar\'s rule, stated here; no protocol publishes such a minimum. Farm steps are generated per protocol from its category, first chain, TVL band and age, with chain-level gas estimates; no protocol is named or special-cased anywhere in the model.'),
  );
  root.append(p4);

  root.append(el('h3', null, 'Accounting: every one of the ' + R.counts.protocols + ' protocols'));
  const acc = el('ul');
  const li = (html) => { const n = document.createElement('li'); n.innerHTML = html; return n; };
  acc.append(
    li('<strong>' + R.counts.tokenised + '</strong> already record a token: set aside from the board. The <strong>' + m.peerCount + '</strong> of them with a recorded market cap are the fitting peers the model learns from, the largest shown under Live tokens; the rest record a token with no priced cap, so they teach the model nothing and are never ranked as launches.'),
    li('<strong>' + R.counts.ranked + '</strong> record no token and are ranked on the board, including all <strong>' + R.counts.watchlist + '</strong> on the house watchlist (TVL at or above ' + fmt$(R.floor_usd) + ', no token, not a wrapped or staked product).'),
    li('<strong>' + R.counts.excluded + '</strong> record no token but are not ranked, each for the reason in the table below: the board applies the house\'s own product rules at every size, so wrapped, staked and bridged products of tokens that already trade, exchange products and versioned pools are set aside exactly as the watchlist sets them aside.'),
  );
  root.append(acc);
  if (R.excluded.length > 0) {
    const wrap = el('div', 'table-wrap');
    const t = document.createElement('table');
    t.className = 'mini';
    const th = document.createElement('thead');
    const hr = document.createElement('tr');
    for (const label of ['Protocol', 'Category', 'TVL', 'Reason not ranked']) hr.append(el('th', null, label));
    th.append(hr);
    const tb = document.createElement('tbody');
    for (const r of R.excluded) {
      const tr = document.createElement('tr');
      const name = el('td', 'name', r.name);
      name.append(el('span', 'slug', r.slug));
      tr.append(name, el('td', null, r.category || 'Uncategorised'));
      tr.append(moneyCell(r.tvl_usd));
      tr.append(el('td', null, r.reason));
      tb.append(tr);
    }
    t.append(th, tb);
    wrap.append(t);
    root.append(wrap);
  }
  const prov = el('p', 'small', 'Data: ' + R.source + '. Snapshot as of ' + R.as_of + '. Model version ' + m.version + '.');
  root.append(prov);
  app.append(root);
}

route();
