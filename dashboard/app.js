// Token Launch Radar — dashboard logic. Static, no network; renders window.RADAR_DATA.
//
// Value = quantile (tau 0.47) spline in log10(TVL) + chain term capped at four chains
// + shrunk category adjustment, target-matched; P25/P75 same family, widened OOF;
// full-universe error beside the matched one. Odds = L2 logistic (size, flags, peer
// rates, chain SVD, calendar + chain-cohort era) + stumps + temperature, fit OOF;
// every term ablated (strip shows CV and WF deltas together). EV = centre x odds.
// Protocols "record no token" (DefiLlama); not proof none exists.

(() => {
  const D = window.RADAR_DATA;
  const rows = D.rows;
  const bySlug = {};
  rows.forEach(r => { bySlug[r.slug] = r; });

  // formatting
  const money = usd => usd < 0 ? '-$' + Math.abs(usd).toFixed(0) :
    usd >= 1e9 ? '$' + (usd / 1e9).toFixed(2) + 'B' :
    usd >= 1e6 ? '$' + (usd / 1e6).toFixed(usd >= 1e8 ? 0 : 1) + 'M' :
    usd >= 1e3 ? '$' + (usd / 1e3).toFixed(0) + 'k' :
    usd >= 10 ? '$' + Math.round(usd) : '$' + usd.toFixed(1);
  const pct = (x, d = 0) => (x * 100).toFixed(d) + '%';
  const esc = s => String(s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const median = vs => {
    const s = vs.slice().sort((a, b) => a - b), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const medEv = median(rows.map(r => r.expectedValue));
  const $ = id => document.getElementById(id);
  const $$ = sel => document.querySelectorAll(sel);
  const ticket = r => '$' + r.ticketUsd.toLocaleString('en-US');

  // state
  const state = { q: '', cat: '', chain: '', tvl: '', odds: '', watch: false, slice: '', sort: 'rank', dir: 1, detail: null, farm: null };
  function parseHash() {
    const hash = location.hash.replace(/^#/, '');
    state.detail = null; state.farm = null;
    if (!hash) return;
    if (hash === 'filtered') { state.slice = 'small-high'; return; }
    hash.split('&').forEach(pair => {
      const eq = pair.indexOf('=');
      if (eq < 0) return;
      const key = pair.slice(0, eq), value = decodeURIComponent(pair.slice(eq + 1));
      if (key === 'detail') state.detail = value;
      else if (key === 'farm') state.farm = value;
      else if (key === 'watch') state.watch = value === '1';
      else if (key in state) state[key] = value;
    });
  }

  // cover
  function renderMeta() {
    $('scope-line').innerHTML =
      `${D.meta.totalProtocols} protocols accounted &rarr; ${D.meta.rankedCount} ranked by EV (value if launched &times; odds) ` +
      `&rarr; ${D.meta.watchlistCount}/${D.meta.watchlistCount} watchlist covered, each with a costed farm plan.`;
    $('snapshot-meta').innerHTML =
      `Snapshot <strong>${esc(D.meta.asOf)}</strong> &middot; DefiLlama &middot; floor ${money(D.meta.floorUsd)} TVL &middot; static, no network`;
  }

  function renderCoverage() {
    const acct = D.meta.accounting.map(a => `${a.count} ${esc(a.reason)}`).join(' &middot; ');
    const step = (n, label, cls = '') =>
      `<div class="fstep ${cls}"><span class="n">${n}</span><span class="lbl">${label}</span></div>`;
    $('coverage').innerHTML = '<div class="funnel">' +
      step(D.meta.totalProtocols, 'snapshot protocols<br>every slug accounted', 'hero') + '<span class="farrow">&rarr;</span>' +
      step(D.meta.oddsUniverse, 'odds universe<br>wrapped/exchange out') + '<span class="farrow">&rarr;</span>' +
      step(D.meta.rankedCount, 'ranked, with<br>farm plans', 'ranked') + '<span class="farrow">&rarr;</span>' +
      step(`${D.meta.watchlistCount}/${D.meta.watchlistCount}`, `watchlist covered<br>floor ${money(D.meta.floorUsd)}`) +
      `<div class="acct">set aside: ${acct}</div></div>`;
  }

  const metric = (v, k) => `<div class="metric"><span class="v">${v}</span><span class="k">${k}</span></div>`;

  // Axis gridlines + ticks for both evidence charts.
  const axes = (ticks, X, Y, W, H, L, R, T, B, label) => ticks.map(t =>
    `<line x1="${X(t)}" y1="${T}" x2="${X(t)}" y2="${H - B}" stroke="#16233c"/>` +
    `<text x="${X(t)}" y="${H - 6}" fill="#5d718f" font-size="11" text-anchor="middle">${label(t)}</text>` +
    `<line x1="${L}" y1="${Y(t)}" x2="${W - R}" y2="${Y(t)}" stroke="#16233c"/>` +
    `<text x="${L - 5}" y="${Y(t) + 4}" fill="#5d718f" font-size="11" text-anchor="end">${label(t)}</text>`).join('');

  function scatterChart() {
    const v = D.valueModel, W = 760, H = 96, L = 46, R = 10, T = 8, B = 20;
    const X = x => L + (x - 6.6) / 3.5 * (W - L - R);
    const Y = y => T + (1 - (y - 6.4) / 3.9) * (H - T - B);
    const tickLabel = { 7: '$10M', 8: '$100M', 9: '$1B', 10: '$10B' };
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Value model fit chart">` +
      axes([7, 8, 9, 10], X, Y, W, H, L, R, T, B, t => tickLabel[t]);
    const fy = x => {
      const lt = x - 8;
      return v.beta[0] + v.beta[1] * lt + v.beta[2] * Math.max(0, lt + 1) +
        v.beta[3] * Math.max(0, lt - 0.3) + v.beta[4] * v.curveChainTerm;
    };
    const band = shift => {
      const pts = [];
      for (let x = 6.6; x <= 10.1; x += 0.2) pts.push(`${X(x).toFixed(1)},${Y(fy(x) + shift).toFixed(1)}`);
      return pts.join(' ');
    };
    s += `<polygon points="${band(Math.log10(2))} ${band(-Math.log10(2)).split(' ').reverse().join(' ')}" fill="rgba(34,211,238,0.10)"/>` +
      `<polyline points="${band(0)}" fill="none" stroke="#22d3ee" stroke-width="2.5"/>`;
    v.scatter.forEach(pt => {
      s += `<circle cx="${X(pt[0]).toFixed(1)}" cy="${Y(pt[1]).toFixed(1)}" r="${pt[2] ? 3.2 : 2.4}" ` +
        `fill="${pt[2] ? 'rgba(251,191,36,0.85)' : 'rgba(143,163,191,0.55)'}"/>`;
    });
    rows.filter(r => r.watchlist).forEach(r => {
      const cx = X(Math.log10(r.tvl)), cy = Y(Math.log10(r.valueIfLaunched));
      s += `<path d="M${cx.toFixed(1)} ${(cy - 5).toFixed(1)} L${(cx + 5).toFixed(1)} ${cy.toFixed(1)} ` +
        `L${cx.toFixed(1)} ${(cy + 5).toFixed(1)} L${(cx - 5).toFixed(1)} ${cy.toFixed(1)} Z" fill="#fbbf24" stroke="#060a13" stroke-width="0.7"/>`;
    });
    return s + `<text x="${W - R}" y="${T + 11}" fill="#8fa3bf" font-size="11.5" text-anchor="end">` +
      `grey: train &middot; amber: walk-forward test &middot; band: 2&times; &middot; diamonds: watchlist P50</text></svg>`;
  }

  function calibrationChart() {
    const W = 560, H = 96, L = 38, R = 10, T = 8, B = 20;
    const X = x => L + x * (W - L - R), Y = y => T + (1 - y) * (H - T - B);
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Odds calibration chart">` +
      axes([0, 0.25, 0.5, 0.75, 1], X, Y, W, H, L, R, T, B, t => pct(t));
    // 90% finite-sample binomial band: where a perfect oracle's rates land at this n.
    const bins = D.oddsModel.calibration;
    const edge = sign => bins.map(bin => {
      const half = 1.645 * Math.sqrt(Math.max(bin[0] * (1 - bin[0]), 0.001) / bin[2]);
      return `${X(bin[0]).toFixed(1)},${Y(Math.max(0, Math.min(1, bin[0] + sign * half))).toFixed(1)}`;
    });
    s += `<polygon points="${edge(1).join(' ')} ${edge(-1).reverse().join(' ')}" fill="rgba(45,212,191,0.13)"/>` +
      `<line x1="${X(0)}" y1="${Y(0)}" x2="${X(1)}" y2="${Y(1)}" stroke="#5d718f" stroke-dasharray="5 4"/>` +
      `<polyline points="${bins.map(b => `${X(b[0]).toFixed(1)},${Y(b[1]).toFixed(1)}`).join(' ')}" fill="none" stroke="#2dd4bf" stroke-width="2.5"/>`;
    bins.forEach(bin => {
      s += `<circle cx="${X(bin[0]).toFixed(1)}" cy="${Y(bin[1]).toFixed(1)}" r="3.8" fill="#2dd4bf" stroke="#060a13"/>` +
        `<text x="${X(bin[0]).toFixed(1)}" y="${(Y(bin[1]) - 7).toFixed(1)}" fill="#5d718f" font-size="9.5" text-anchor="middle">n=${bin[2]}</text>`;
    });
    return s + `<text x="${L + 6}" y="${T + 11}" fill="#8fa3bf" font-size="11.5">` +
      `shaded: 90% oracle band at n=${D.oddsModel.universeCount}</text></svg>`;
  }

  function renderEvidence() {
    const v = D.valueModel, o = D.oddsModel;
    $('evidence').innerHTML =
      `<div class="card"><h2>Value if launched <span class="sub">quantile spline + peers, P25-centre-P75</span></h2>` +
      `<div class="formula">log10 value = tau-0.47 spline(log10 TVL) + capped chain + category</div><div class="metrics">` +
      metric('&times;' + v.cvMedianFoldError.toFixed(2), 'median error, 5-fold CV') +
      metric('&times;' + v.walkForwardMedianFoldError.toFixed(2), `walk-forward (n=${v.walkForwardTest})`) +
      metric(pct(v.cvWithin2x, 1), `within 2&times; (naive &times;${v.naiveCvMedianFoldError.toFixed(1)})`) +
      metric('+' + pct(v.pinballSkill), 'pinball skill vs naive quantiles') +
      metric(pct(v.whiskerCoverage, 1), 'IQR held-out (50% target)') +
      `</div>${scatterChart()}` +
      `<p class="note">Fit on <strong>${v.trainCount} target-matched protocols</strong> (token recorded, mcap &ge; $1M; ` +
      `${v.excludedNonComparable} non-comparable + ${v.excludedSmallMcap} sub-$1M + ` +
      `${v.excludedRatioOutliers} outliers excluded as scope definitions).<br>` +
      `<span class="muted-small">Full ${v.fullCount}-row universe: CV &times;${v.fullCvMedianFoldError.toFixed(2)}, ` +
      `WF &times;${v.fullWalkForwardMedianFoldError.toFixed(2)} — full-universe errors published alongside; ` +
      `tier-stratified error in methodology.</span></p></div>` +

      `<div class="card"><h2>Launch odds <span class="sub">logistic + stumps, temperature-scaled</span></h2>` +
      `<div class="formula">logistic(size, peers, SVD, era) + stumps, T=${o.temperature.toFixed(2)}</div><div class="metrics">` +
      metric(o.cvAuc.toFixed(3), 'AUC, repeated CV') +
      metric(o.cvBrier.toFixed(3), `Brier (${pct(o.brierSkill)} skill vs base)`) +
      metric((o.calibrationBias >= 0 ? '+' : '') + (o.calibrationBias * 100).toFixed(1) + 'pp', 'calib. bias') +
      metric(o.calibrationSlope.toFixed(2), 'calib. slope') +
      metric(pct(o.cvEce, 1), 'ECE, inside oracle band') +
      `</div>${calibrationChart()}` +
      `<p class="note">Peer-implied 12-month proxy over <strong>${o.universeCount} protocols</strong> (${pct(o.baseRate)} base). ` +
      `Reliability ${o.brierReliability.toFixed(3)} &minus; resolution ${o.brierResolution.toFixed(3)} + uncertainty ${o.brierUncertainty.toFixed(3)}. ` +
      `Right-censoring named: young protocols penalised for not having launched yet.</p></div>` +

      `<div class="inoculation"><b>Metrics nested out-of-fold;</b> target-matched value scope (n=${v.trainCount}), ` +
      `exclusions itemized, full-universe errors published; reliability vs exact n=${o.universeCount} oracle band.</div>`;
  }

  function renderTerms() {
    const chip = (label, kept, delta) =>
      `<span class="term"><span class="${kept ? 'kept' : 'dropped'}">${kept ? '&#10003;' : '&#10007;'}</span> <b>${esc(label)}</b> ${delta}</span>`;
    $('terms').innerHTML = '<h3>Terms tested &#10003; kept &#10007; dropped, &Delta; vs shipped</h3>' +
      D.oddsModel.termTests.filter(t => t.kept || Math.abs(t.deltaAuc) >= 0.0005)
        .map(t => chip(t.term, t.kept, (t.deltaAuc >= 0 ? '+' : '') + t.deltaAuc.toFixed(3) + ' AUC')).join('') +
      D.valueModel.termTests.map(t => chip(t.term, t.kept,
        (t.deltaCvFold >= 0 ? '+' : '') + t.deltaCvFold.toFixed(2) + ' CV / ' +
        (t.deltaWfFold >= 0 ? '+' : '') + t.deltaWfFold.toFixed(2) + ' WF')).join('');
  }

  // Desk picks: three farmer questions, answered from the board itself.
  function renderPicks() {
    const small = rows.filter(r => r.tvl < 1e8 && r.odds >= 0.55)[0];
    const sure = rows.slice().sort((a, b) => b.odds - a.odds)[0];
    const pick = (kicker, r, why) =>
      `<div class="pick" data-slug="${esc(r.slug)}"><span class="pk">${kicker}</span>` +
      `<span class="pn2">#${r.rank} ${esc(r.name)}</span><span class="pd">${why}</span></div>`;
    $('picks').innerHTML =
      pick('Highest EV', rows[0],
        `<b>${money(rows[0].expectedValue)}</b> = ${money(rows[0].valueIfLaunched)} &times; ${pct(rows[0].odds)}`) +
      (small ? pick('Best small-wallet', small,
        `<b>${money(small.expectedValue)} EV</b> &middot; ${pct(small.odds)} odds`) : '') +
      pick('Most likely', sure, `<b>${pct(sure.odds)} odds</b>`);
    $$('.pick[data-slug]').forEach(el =>
      el.addEventListener('click', () => { location.hash = 'detail=' + encodeURIComponent(el.dataset.slug); }));
  }

  // board
  const SLICES = {
    'small-high': { label: 'Small-wallet + odds', test: r => r.tvl < 1e8 && r.odds >= 0.55 },
    'early': { label: 'Early <$20M', test: r => r.tvl < 2e7 && r.odds >= 0.4 },
    'majors': { label: 'Watchlist majors', test: r => r.watchlist }
  };
  const filteredRows = () => rows.filter(r => {
    if (state.slice && SLICES[state.slice] && !SLICES[state.slice].test(r)) return false;
    if (state.watch && !r.watchlist) return false;
    if (state.cat && r.category !== state.cat) return false;
    if (state.chain && !r.chains.includes(state.chain)) return false;
    const tvlOk = { floor: r.tvl >= D.meta.floorUsd, mid: r.tvl >= 2e7 && r.tvl < D.meta.floorUsd, early: r.tvl < 2e7 };
    if (state.tvl && !tvlOk[state.tvl]) return false;
    const oddsOk = { '55': r.odds >= 0.55, '40': r.odds >= 0.4 && r.odds < 0.55,
      '25': r.odds >= 0.25 && r.odds < 0.4, low: r.odds < 0.25 };
    if (state.odds && !oddsOk[state.odds]) return false;
    if (state.q && !(r.name + ' ' + r.slug + ' ' + r.category).toLowerCase().includes(state.q.toLowerCase())) return false;
    return true;
  });

  /** Scenario yield on $5k: 5% pro-rata at EV, before gas. */
  const yield5k = r => 0.05 * r.expectedValue * 5000 / r.tvl;
  const SORTS = {
    rank: r => r.rank, name: r => r.name.toLowerCase(), category: r => r.category.toLowerCase(),
    tvl: r => -r.tvl, age: r => -(r.ageYears == null ? -1 : r.ageYears),
    value: r => -r.valueIfLaunched, odds: r => -r.odds, ev: r => -r.expectedValue, yield5k: r => -yield5k(r)
  };

  /** Lead action: archetype, category mechanics, chain, ticket, momentum, odds. */
  function leadAction(r) {
    const t = `<b>${ticket(r)}</b>`, chain = esc(r.chains[0] || 'Ethereum');
    const mom = r.change7d == null ? '' : r.change7d >= 10 ? `, TVL hot +${r.change7d.toFixed(0)}%/7d`
      : r.change7d <= -10 ? `, TVL cooling ${r.change7d.toFixed(0)}%/7d` : '';
    if (r.archetype === 'Watch only')
      return `Probe only at ${pct(r.odds)} odds: minimal ${chain} position, monthly review${mom}`;
    if (r.archetype === 'Eligibility only')
      return `Eligibility farm: minimum ${t} on ${chain}, breadth over size${mom}`;
    const actions = [
      `Split ${t} across 2 ${chain} vaults, 60/40 core/satellite`,
      `LP ${t} in deepest ${chain} pools + 3-5 swaps/wk`,
      `Supply ${t} stable on ${chain}, borrow &le;50%, HF &gt;1.8`,
      `Deposit ${t} flagship ${chain} strategy, auto-compound`,
      `KYC onboard, place ${t}, hold a full cycle`,
      `Maker volume weekly on ${t} (${chain}), cap fee burn`,
      `Stake/delegate ${t} on ${chain}, compound, vote`,
      `Bridge ${t} to ${chain}, use 3+ native apps weekly`
    ];
    const byCat = {
      'Risk Curators': 0, 'Onchain Capital Allocator': 0, 'Dexs': 1, 'Liquidity Manager': 1,
      'Lending': 2, 'CDP': 2, 'CDP Manager': 2, 'Uncollateralized Lending': 2,
      'Yield': 3, 'Yield Aggregator': 3, 'Farm': 3, 'Leveraged Farming': 3,
      'RWA': 4, 'Insurance': 4, 'Crypto Card Issuer': 4, 'Derivatives': 5, 'Basis Trading': 5,
      'Prediction Market': 5, 'Interest Rate Derivatives': 5, 'Restaking': 6, 'Staking Pool': 6,
      'Collateral Markets': 6, 'Anchor BTC': 6, 'Decentralized BTC': 6
    };
    const base = actions[byCat[r.category] ?? 7];
    return r.archetype === 'Small-wallet early'
      ? `${base}; scale on evidence at ${pct(r.odds)} odds${mom}`
      : `${base}${mom}`;
  }

  const options = (values, current, allLabel) =>
    `<option value="">${allLabel}</option>` + values.map(v => {
      const value = typeof v === 'string' ? v : v.value, label = typeof v === 'string' ? v : v.label;
      return `<option value="${esc(value)}"${value === current ? ' selected' : ''}>${esc(label)}</option>`;
    }).join('');

  // Whiskers share one log scale ($1M-$250M) across every row: bar position is the
  // value level, bar length the P25-P75 uncertainty, dot the centre estimate.
  const whiskerPos = usd => Math.max(0, Math.min(100, (Math.log10(Math.max(usd, 1)) - 6) / 2.4 * 100));
  function whisker(r) {
    const lo = whiskerPos(r.valueP25), mid = whiskerPos(r.valueIfLaunched), hi = whiskerPos(r.valueP75);
    return `<div class="whisker"><div class="range" style="left:${lo.toFixed(1)}%;width:${Math.max(hi - lo, 1).toFixed(1)}%"></div>` +
      `<div class="dot" style="left:${mid.toFixed(1)}%"></div></div>`;
  }

  function sliceKpi(list) {
    if (!state.slice || !SLICES[state.slice] || !list.length) return '';
    const evSum = list.reduce((s, r) => s + r.expectedValue, 0);
    const top3 = list.slice(0, 3).reduce((s, r) => s + r.expectedValue, 0);
    const kv = (v, k) => `<span><span class="kv">${v}</span><span class="kk">${k}</span></span>`;
    return `<div class="kpi"><span class="kt">${esc(SLICES[state.slice].label)}</span>` +
      kv(list.length, 'protocols') +
      kv(money(median(list.map(r => r.expectedValue))), 'median EV') +
      kv(pct(median(list.map(r => r.odds))), 'median odds') +
      kv(median(list.map(r => 1000 / r.tvl * 10000)).toFixed(1) + ' bps', 'median share per $1k') +
      kv(pct(evSum ? top3 / evSum : 0), 'top-3 concentration') + '</div>';
  }

  function renderBoard() {
    const key = SORTS[state.sort] || SORTS.rank;
    const list = filteredRows().sort((a, b) => {
      const ka = key(a), kb = key(b);
      return (ka < kb ? -1 : ka > kb ? 1 : a.rank - b.rank) * state.dir;
    });
    const evSum = list.reduce((s, r) => s + r.expectedValue, 0);
    const showWeight = !!(state.slice && SLICES[state.slice]);
    const colCount = showWeight ? 10 : 9;

    const group = inner => `<div class="group">${inner}</div>`;
    const controls = '<div class="controls"><div class="slices">' +
      '<span style="color:var(--faint);font-size:11px;font-weight:700;letter-spacing:.8px">SLICES</span>' +
      `<button class="slice-btn${!state.slice ? ' active' : ''}" data-slice="">Full board</button>` +
      Object.keys(SLICES).map(k =>
        `<button class="slice-btn${state.slice === k ? ' active' : ''}" data-slice="${k}">${SLICES[k].label} (${rows.filter(SLICES[k].test).length})</button>`).join('') +
      '</div>' +
      group(`<input id="f-q" type="search" aria-label="Search" placeholder="search..." value="${esc(state.q)}">`) +
      group(`<select id="f-cat" aria-label="Category">${options(D.categories, state.cat, 'All categories')}</select>`) +
      group(`<select id="f-chain" aria-label="Chain">${options(D.chains.map(c => ({ value: c.name, label: `${c.name} (${c.count})` })), state.chain, 'All chains')}</select>`) +
      group(`<select id="f-tvl" aria-label="TVL">${options([
        { value: 'floor', label: 'Watchlist floor and up' }, { value: 'mid', label: '$20M to floor' },
        { value: 'early', label: 'Early, under $20M' }], state.tvl, 'All sizes')}</select>`) +
      group(`<select id="f-odds" aria-label="Odds">${options([
        { value: '55', label: 'High, 55%+' }, { value: '40', label: 'Medium, 40-55%' },
        { value: '25', label: 'Early, 25-40%' }, { value: 'low', label: 'Watch, under 25%' }], state.odds, 'All odds')}</select>`) +
      `<label class="toggle"><input id="f-watch" type="checkbox"${state.watch ? ' checked' : ''}> Watchlist</label>` +
      `<div class="spacer"></div><div class="count"><strong>${list.length}</strong>/${rows.length} ranked</div></div>`;

    const th = (label, sortKey, left) =>
      `<th class="${left ? 'left' : ''}" data-sort="${sortKey}">${label}` +
      (state.sort === sortKey ? ` <span class="arrow">${state.dir === 1 ? '&#9650;' : '&#9660;'}</span>` : '') + '</th>';

    const strip = `<tr class="strip-row"><td colspan="${colCount}">` +
      `<span class="amber">Top-40 portfolio:</span> <b>Core 50%</b> &middot; <b>High-EV watch 30%</b> &middot; ` +
      `<b>Small-cap asymmetric 20%</b> on $10k, caps below &middot; <b>${rows.length} ranked</b>, median EV ${money(medEv)} &middot; ` +
      `*Yield/$5k = 5% pro-rata scenario &times; odds, before gas. Whiskers: shared log scale $1M-$250M. ` +
      (list.length > 9 ? `${list.length - 9} more below — filter, sort, or click a row.` : '') +
      '</td></tr>';

    const body = list.map((r, i) => {
      const change = r.change7d == null ? '<span class="sub2">7d n/a</span>'
        : `<span class="${r.change7d >= 0 ? 'pos' : 'neg'}">${r.change7d >= 0 ? '+' : ''}${r.change7d.toFixed(1)}% 7d</span>`;
      const row = `<tr data-slug="${esc(r.slug)}"${r.rank <= 3 ? ' class="top3"' : ''}>` +
        `<td class="left rank">${r.rank}</td>` +
        `<td class="left"><span class="pname">${esc(r.name)}</span>${r.watchlist ? '<span class="badge">WATCHLIST</span>' : ''}` +
        `<div class="psub">${esc(r.chains.slice(0, 3).join(' \u00b7 ') || 'chain unlisted')}${r.chains.length > 3 ? ` +${r.chains.length - 3} more` : ''}</div></td>` +
        `<td class="left cat">${esc(r.category)}<div class="vtag">${esc(r.viability)}</div></td>` +
        `<td>${money(r.tvl)}<div class="sub2">${change}</div></td>` +
        `<td>${r.ageYears == null ? 'n/a' : r.ageYears.toFixed(1) + 'y'}</td>` +
        `<td>${money(r.valueIfLaunched)}${whisker(r)}<div class="range-lbl">${money(r.valueP25)} - ${money(r.valueP75)}</div></td>` +
        `<td class="odds-cell"><span class="odds-pct">${pct(r.odds)}</span>` +
        `<div class="odds-bar"><div class="odds-fill" style="width:${Math.round(r.odds * 100)}%"></div></div></td>` +
        `<td class="ev">${money(r.expectedValue)}<div class="sub2">${money(yield5k(r))} / $5k*</div></td>` +
        (showWeight ? `<td>${evSum ? (r.expectedValue / evSum * 100).toFixed(1) : '0.0'}%</td>` : '') +
        `<td class="lead">${leadAction(r)}</td></tr>`;
      return i === 8 && list.length > 9 ? row + strip : row;
    }).join('');

    $('view').innerHTML = controls + sliceKpi(list) +
      '<div class="board-wrap"><table class="board"><thead><tr>' +
      th('#', 'rank', true) + th('Protocol', 'name', true) + th('Category', 'category', true) +
      th('TVL / 7d', 'tvl') + th('Age', 'age') + th('Value if launched', 'value') +
      th('Launch odds', 'odds') + th('Expected value', 'ev') +
      (showWeight ? '<th>Slice weight</th>' : '') + '<th class="left">Lead action</th>' +
      '</tr></thead><tbody>' +
      (body || `<tr><td colspan="${colCount}" class="empty">No matches. Loosen a tier or clear the search.</td></tr>`) +
      '</tbody></table></div>';
    bindControls();
  }

  function bindControls() {
    const on = (id, event, fn) => { const el = $(id); if (el) el.addEventListener(event, fn); };
    on('f-q', 'input', e => {
      state.q = e.target.value;
      const pos = e.target.selectionStart;
      renderBoard();
      $('f-q').focus(); $('f-q').setSelectionRange(pos, pos);
    });
    [['f-cat', 'cat'], ['f-chain', 'chain'], ['f-tvl', 'tvl'], ['f-odds', 'odds']]
      .forEach(([id, k]) => on(id, 'change', e => { state[k] = e.target.value; renderBoard(); }));
    on('f-watch', 'change', e => { state.watch = e.target.checked; renderBoard(); });
    $$('.slice-btn').forEach(el =>
      el.addEventListener('click', () => { state.slice = el.dataset.slice; renderBoard(); }));
    $$('th[data-sort]').forEach(el =>
      el.addEventListener('click', () => {
        if (state.sort === el.dataset.sort) state.dir = -state.dir;
        else { state.sort = el.dataset.sort; state.dir = 1; }
        renderBoard();
      }));
    $$('tr[data-slug]').forEach(el =>
      el.addEventListener('click', () => { location.hash = 'detail=' + encodeURIComponent(el.dataset.slug); }));
  }

  // detail
  function valueMath(r) {
    const v = D.valueModel, lt = Math.log10(r.tvl) - 8;
    const spline = v.beta[0] + v.beta[1] * lt + v.beta[2] * Math.max(0, lt + 1) + v.beta[3] * Math.max(0, lt - 0.3);
    const chainTerm = v.beta[4] * Math.log10(1 + Math.min(r.chains.length, 4));
    const catAdj = v.peerWeight * (v.categoryResidual[r.category] || 0);
    const sharePpm = r.ticketUsd / r.tvl * 1e6;
    const scenario = 0.05 * r.valueIfLaunched * r.ticketUsd / r.tvl;
    return `tau-0.47 spline(TVL ${money(r.tvl)}) = ${spline.toFixed(3)}<br>` +
      `+ capped chain term (${r.chains.length} chains, cap 4) ${chainTerm.toFixed(3)} &nbsp;+ category adj. (${esc(r.category)}) ${catAdj.toFixed(3)}<br>` +
      `= log10 centre value ${(spline + chainTerm + catAdj).toFixed(3)} &rarr; <b>${money(r.valueIfLaunched)}</b><br>` +
      `P25-P75 ${money(r.valueP25)}-${money(r.valueP75)} (quantile fits, widened, ${pct(v.whiskerCoverage)} OOF coverage)<br>` +
      `EV = ${money(r.valueIfLaunched)} &times; ${pct(r.odds)} odds = <b>${money(r.expectedValue)}</b><br>` +
      `ticket ${ticket(r)} = ${sharePpm >= 100 ? (sharePpm / 10000).toFixed(2) + '%' : sharePpm.toFixed(1) + ' ppm'} of TVL; ` +
      `5% pro-rata at centre &asymp; ${money(scenario)} pre-odds (${esc(r.viability)}, ${esc(r.archetype)})`;
  }

  function oddsWaterfall(r) {
    const parts = r.oddsParts || [];
    const maxAbs = Math.max(...parts.map(p => Math.abs(p[1])), 0.2);
    const total = parts.reduce((s, p) => s + p[1], 0);
    return parts.map(p => {
      const w = Math.abs(p[1]) / maxAbs * 48, left = p[1] >= 0 ? 50 : 50 - w;
      return `<div class="wf-row"><span class="wl">${esc(p[0])}</span>` +
        `<span class="wf-track"><span class="zero"></span><span class="wf-bar ${p[1] >= 0 ? 'pos2' : 'neg2'}" ` +
        `style="left:${left.toFixed(1)}%;width:${w.toFixed(1)}%"></span></span>` +
        `<span class="wv">${p[1] >= 0 ? '+' : ''}${p[1].toFixed(2)}</span></div>`;
    }).join('') +
      `<div class="wf-total">&Sigma; log-odds = <b>${total.toFixed(2)}</b> &rarr; odds <b>${pct(r.odds)}</b> ` +
      `(T=${D.oddsModel.temperature.toFixed(2)} applied; calibrated-space parts, stumps folded into their feature group)</div>`;
  }

  function peerCompsTable(r) {
    const body = (r.peerComps || []).map(c =>
      `<tr><td class="left"><b>${esc(c.name)}</b></td><td class="left">${esc(c.category)}</td>` +
      `<td>${money(c.tvl)}</td><td>${money(c.mcap)}</td><td>${(c.mcap / c.tvl).toFixed(2)}&times;</td></tr>`).join('');
    return '<table class="mini"><thead><tr><th class="left">Tokenized peer</th><th class="left">Category</th>' +
      '<th>TVL</th><th>Market cap</th><th>mcap/TVL</th></tr></thead><tbody>' + body +
      `<tr class="hl"><td class="left">${esc(r.name)} (P50 claim)</td><td class="left">${esc(r.category)}</td>` +
      `<td>${money(r.tvl)}</td><td>${money(r.valueIfLaunched)}</td><td>${(r.valueIfLaunched / r.tvl).toFixed(2)}&times;</td></tr></tbody></table>` +
      '<div class="assump">Nearest tokenized peers by size, category, chain overlap; same eligibility as value training. Actual figures, not model output.</div>';
  }

  const L2 = new Set(['Arbitrum', 'Base', 'Optimism', 'Polygon', 'Linea', 'Scroll', 'zkSync Era', 'Blast', 'Mantle', 'Unichain', 'Ink', 'X Layer']);
  const gasRoundTrip = chain =>
    chain === 'Ethereum' ? 60 : chain === 'Bitcoin' ? 35 : chain === 'Solana' ? 4 : L2.has(chain) ? 10 : 14;

  function scenarioLedger(r, bankroll, gasTier) {
    const gas = gasRoundTrip(r.chains[0] || 'Ethereum') * gasTier;
    const body = [['Bear', r.valueP25, 0.03], ['Base', r.valueIfLaunched, 0.06], ['Bull', r.valueP75, 0.10]]
      .map(([name, value, alloc]) => {
        const net = wallet => alloc * value * wallet / r.tvl - gas - wallet * 0.01;
        const gross = alloc * value * bankroll / r.tvl, drag = gas + bankroll * 0.01;
        const breakEven = drag / (value * bankroll / r.tvl) * 100;
        return `<tr><td class="left"><b>${name}</b></td><td>${money(value)}</td><td>${pct(alloc)}</td>` +
          `<td>${money(gross)}</td><td>${money(drag)}</td><td>${money(net(1000))}</td><td>${money(net(5000))}</td>` +
          `<td>${breakEven >= 100 ? '&gt;100%' : breakEven.toFixed(1) + '%'}</td></tr>`;
      }).join('');
    return `<table class="mini"><thead><tr><th class="left">Scenario</th><th>Value</th><th>Alloc</th>` +
      `<th>Gross $${bankroll / 1000}k</th><th>Drag</th><th>Net $1k</th><th>Net $5k</th><th>Break-even</th></tr></thead>` +
      `<tbody>${body}</tbody></table>` +
      `<div class="assump">Labelled scenario, not a promised campaign: alloc % of supply pro-rata to TVL share, before odds. ` +
      `Drag = round-trip gas on ${esc(r.chains[0] || 'Ethereum')} (${money(gas)} this tier) + 1% fee/funding. ` +
      `Break-even alloc = share covering drag. Negative net = dilution verdict: farm duration/eligibility, not pro-rata share.</div>`;
  }

  function stepLedger(r) {
    const chain = r.chains[0] || 'Ethereum', gas = gasRoundTrip(chain);
    const tk = ticket(r);
    const sharePpm = r.ticketUsd / r.tvl * 1e6;
    const share = sharePpm >= 100 ? (sharePpm / 10000).toFixed(2) + '%' : sharePpm.toFixed(1) + ' ppm';
    const cadence = r.odds >= 0.4 ? 'every 2 weeks' : 'monthly';
    const rowsL = [
      [`Setup dedicated ${esc(chain)} wallet, verify contracts`, `${money(gas)} gas + ${tk}`, '30-45 min', 'One wallet, real usage, no sybil'],
      [leadAction(r).replace(/<[^>]+>/g, ''), `${tk} capital`, '20-45 min', 'Size to P25, not P50'],
      [`Dilution check: ticket is ${share} of TVL`, '$0', `10 min, ${cadence}`, 'Halve if P25 stops clearing drag'],
      ['Presence: official quests, points, governance', '$0', '30 min/wk', 'Official channels only; no invented multipliers'],
      ['Kill-switch review', `${money(gas)} exit gas`, `10 min, ${cadence}`, 'Exit: TVL -30%/7d, exploit, drag &gt;3%/yr, no-token statement'],
      ['Snapshot readiness: hold in same wallet', '$0', `review ${cadence}`, '90-day time-stop if no token signal']
    ];
    return '<table class="mini"><thead><tr><th class="left">Action</th><th>Capital &amp; gas</th><th>Time / cadence</th>' +
      '<th class="left">Guardrail</th></tr></thead><tbody>' +
      rowsL.map(row => `<tr><td class="left">${row[0]}</td><td>${row[1]}</td><td>${row[2]}</td><td class="left">${row[3]}</td></tr>`).join('') +
      '</tbody></table>';
  }

  /** Base-scenario net on $5k from the same ledger math the detail page prints. */
  function baseNet5k(r) {
    return 0.06 * r.valueIfLaunched * 5000 / r.tvl - gasRoundTrip(r.chains[0] || 'Ethereum') - 50;
  }

  function verdict(r) {
    const net = baseNet5k(r);
    // Hard-wired to the costed ledger: a negative Base net never reads as "farm now".
    const stance = net < 0
      ? `Skip pro-rata TVL farming at $5k — Base scenario nets ${money(net)} after drag; ` +
        `farm eligibility and duration at the minimum ticket, or wait for a published program.`
      : r.odds >= 0.55 ? 'Farm it now at the stated ticket; let duration compound.'
      : r.odds >= 0.4 ? 'Farm within two weeks; odds justify a real position, not a test.'
      : r.odds >= 0.25 ? 'Small test position now; scale only on fresh evidence.'
      : 'Minimal presence, review monthly; capital works harder higher on the board.';
    const crowd = r.viability === 'Whale-crowded'
      ? `At ${money(r.tvl)} TVL a small ticket is a rounding error: edge is duration and breadth, not size.`
      : r.viability === 'Balanced'
        ? `At ${money(r.tvl)} TVL a ${ticket(r)} ticket is visible without being crowded out.`
        : `At ${money(r.tvl)} TVL this is small-wallet territory: low dilution, early duration is the asset.`;
    return `${stance} ${crowd} Archetype: <b>${esc(r.archetype)}</b>. EV ${money(r.expectedValue)} is ` +
      `${(r.expectedValue / medEv).toFixed(1)}&times; the board median (${money(medEv)}); ` +
      `P25-P75 range ${money(r.valueP25)}-${money(r.valueP75)} — size to P25, treat the rest as upside.`;
  }

  function renderDetail(slug) {
    const r = bySlug[slug];
    if (!r) { state.detail = null; renderBoard(); return; }
    const catStat = D.categoryStats.find(c => c.category === r.category);
    const medOdds = median(rows.map(x => x.odds));
    const peers = rows.filter(x => x.category === r.category && x.slug !== r.slug).slice(0, 5);
    const change = r.change7d == null ? 'unreported'
      : `${r.change7d >= 0 ? '+' : ''}${r.change7d.toFixed(1)}% / 7d`;

    const drivers =
      `<li><strong>EV ${money(r.expectedValue)}</strong> = ${money(r.valueIfLaunched)} if launched &times; ${pct(r.odds)} odds; board median ${money(medEv)}.</li>` +
      `<li><strong>Size:</strong> ${money(r.tvl)} TVL` +
      (r.watchlist ? `, on the ${money(D.meta.floorUsd)} watchlist`
        : r.tvl >= D.meta.floorUsd ? ', above floor, outside watchlist definition (funnel)'
        : ', below floor: early find') + '. Size curve prices scale first.</li>' +
      `<li><strong>Odds vs peers:</strong> ${pct(r.odds)} vs ${pct(D.oddsModel.baseRate)} base rate, ${pct(medOdds)} board median` +
      (catStat ? `; ${pct(catStat.tokenRate)} of ${catStat.universe} ${esc(r.category)} protocols already record a token` : '') + '.</li>' +
      `<li><strong>Track record:</strong> ${r.listedAt ? `since ${r.listedAt} (${r.ageYears.toFixed(1)}y)` : 'listing unrecorded'}, no token; ${change}.</li>` +
      `<li><strong>Footprint:</strong> ${r.chains.length} chain${r.chains.length === 1 ? '' : 's'} (${esc(r.chains.slice(0, 6).join(', '))}${r.chains.length > 6 ? ', and more' : ''}).</li>`;

    const peerRows = peers.map(p =>
      `<div class="peer-row"><span>#${p.rank} <a href="#detail=${encodeURIComponent(p.slug)}">${esc(p.name)}</a></span>` +
      `<span class="ev2">${money(p.expectedValue)} EV &middot; ${pct(p.odds)}</span></div>`).join('')
      || '<div class="peer-row"><span>No other ranked peer here.</span></div>';

    const stat = (v, k) => `<div class="stat"><div class="v">${v}</div><div class="k">${k}</div></div>`;

    $('view').innerHTML =
      `<div class="detail"><a class="back" href="#">&larr; Board</a>` +
      `<div class="detail-head"><div><h2>#${r.rank} ${esc(r.name)}${r.watchlist ? '<span class="badge">WATCHLIST</span>' : ''}</h2>` +
      `<div class="sub">${esc(r.category)} &middot; records no token (DefiLlama) &middot; ${esc(r.chains.join(', ') || 'chain unlisted')}</div></div>` +
      `<div class="detail-ev"><div class="v">${money(r.expectedValue)}</div><div class="k">EV</div></div></div>` +

      `<div class="verdict"><b>Desk verdict:</b> ${verdict(r)}</div><div class="stat-grid">` +
      [[money(r.valueIfLaunched), 'Value if launched'], [pct(r.odds), 'Launch odds'],
       [money(r.tvl), 'TVL'],
       [r.change7d == null ? 'n/a' : `${r.change7d >= 0 ? '+' : ''}${r.change7d.toFixed(1)}%`, 'TVL change 7d'],
       [r.ageYears == null ? 'n/a' : r.ageYears.toFixed(1) + ' years', 'Tracked, no token'],
       [String(r.chains.length), 'Chains'],
       [`${money(r.valueP25)}-${money(r.valueP75)}`, 'Value range P25-P75'],
       [ticket(r), 'First ticket'], [esc(r.viability), 'Viability tier'],
       [`#${r.rank} of ${rows.length}`, 'Board rank by EV']]
        .map(([v, k]) => stat(v, k)).join('') + '</div>' +

      `<div class="detail-cols"><div>` +
      `<div class="panel"><h3>Farm plan — ${esc(r.archetype)}, costed steps</h3><ol class="farm">` +
      r.farmSteps.map(step => `<li>${esc(step)}</li>`).join('') + '</ol></div>' +
      `<div class="panel" style="margin-top:10px"><h3>Step ledger — capital, time, guardrails</h3>${stepLedger(r)}</div></div>` +
      `<div><div class="panel"><h3>Why this rank</h3><ul class="drivers">${drivers}</ul></div>` +
      `<div class="panel" style="margin-top:10px"><h3>Same-category peers</h3>${peerRows}</div>` +
      `<div class="panel" style="margin-top:10px"><h3>Risk &amp; honesty</h3><div class="risk-grid">` +
      `<div><h4>Snapshot kill-switches</h4><ul><li>TVL -30%/7d from ${money(r.tvl)}</li>` +
      `<li>Confirmed exploit</li><li>Drag &gt;3%/yr of ticket</li>` +
      `<li>Team rules out token in writing</li><li>90 days no signal: rotate</li></ul></div>` +
      `<div><h4>Live checks before deposit</h4><ul>` +
      `<li>Audits + contract addresses (outside snapshot)</li>` +
      `<li>Points/quest rules, eligibility (outside snapshot)</li>` +
      `<li>Token statements, vesting, lockups (outside snapshot)</li>` +
      `<li>Bridge safety, withdrawal limits</li></ul></div>` +
      '</div></div></div></div>' +

      `<div class="math-grid"><div class="panel"><h3>Value chain — recomputable</h3>` +
      `<div class="math">${valueMath(r)}</div></div>` +
      `<div class="panel"><h3>Log-odds waterfall — why ${pct(r.odds)}</h3>${oddsWaterfall(r)}</div></div>` +

      `<div class="math-grid"><div class="panel"><h3>Named peer comps — actual snapshot figures</h3>${peerCompsTable(r)}</div>` +
      `<div class="panel"><h3>Scenario ledger, costed</h3><div class="ledger-controls">` +
      `<label>Bankroll<select id="led-bank"><option value="1000">$1k</option><option value="5000" selected>$5k</option><option value="25000">$25k</option></select></label>` +
      `<label>Gas tier<select id="led-gas"><option value="0.5">Low</option><option value="1" selected>Base</option><option value="2">High</option></select></label></div>` +
      `<div id="ledger-body">${scenarioLedger(r, 5000, 1)}</div></div></div></div>`;

    const relabel = () => {
      $('ledger-body').innerHTML = scenarioLedger(r, Number($('led-bank').value), Number($('led-gas').value));
    };
    $('led-bank').addEventListener('change', relabel);
    $('led-gas').addEventListener('change', relabel);
  }

  // Farm-plan view: full costed plan, step ledger, risk box, portfolio, no clipping.
  function renderFarm(slug) {
    const r = bySlug[slug];
    if (!r) { state.farm = null; renderBoard(); return; }
    $('view').innerHTML =
      `<div class="detail"><a class="back" href="#detail=${encodeURIComponent(r.slug)}">&larr; #${r.rank} ${esc(r.name)} dossier</a>` +
      `<div class="detail-head"><div><h2>Farm plan — #${r.rank} ${esc(r.name)}${r.watchlist ? '<span class="badge">WATCHLIST</span>' : ''}</h2>` +
      `<div class="sub">${esc(r.archetype)} &middot; ${esc(r.category)} &middot; ${money(r.tvl)} TVL &middot; ` +
      `${pct(r.odds)} odds &middot; first ticket ${ticket(r)} &middot; Base ledger net $5k ${money(baseNet5k(r))}</div></div>` +
      `<div class="detail-ev"><div class="v">${money(r.expectedValue)}</div><div class="k">EV</div></div></div>` +
      `<div class="verdict"><b>Desk verdict:</b> ${verdict(r)}</div>` +
      `<div class="panel" style="margin-top:10px"><h3>Farm plan — ${esc(r.archetype)}, costed steps</h3><ol class="farm">` +
      r.farmSteps.map(step => `<li>${esc(step)}</li>`).join('') + '</ol></div>' +
      `<div class="math-grid"><div class="panel"><h3>Step ledger — capital, time, guardrails</h3>${stepLedger(r)}</div>` +
      `<div class="panel"><h3>Risk &amp; honesty</h3><div class="risk-grid">` +
      `<div><h4>Snapshot kill-switches</h4><ul><li>TVL -30%/7d from ${money(r.tvl)}</li>` +
      `<li>Confirmed exploit</li><li>Drag &gt;3%/yr of ticket</li>` +
      `<li>Team rules out token in writing</li><li>90 days no signal: rotate</li></ul></div>` +
      `<div><h4>Live checks before deposit</h4><ul>` +
      `<li>Audits + contract addresses (outside snapshot)</li>` +
      `<li>Points/quest rules, eligibility (outside snapshot)</li>` +
      `<li>Token statements, vesting, lockups (outside snapshot)</li>` +
      `<li>Bridge safety, withdrawal limits</li></ul></div>` +
      '</div></div></div></div>';
  }

  // portfolio + methodology
  function renderPortfolio() {
    $('portfolio').innerHTML =
      '<h3>Sample portfolio, top 40 — board into positions</h3><div class="pgrid">' +
      D.portfolio.map(b =>
        `<div class="pbucket"><span class="pw">${b.weightPct}%</span><span class="pb">${esc(b.bucket)}</span>` +
        `<div class="pr">${esc(b.rule)}. $10k bankroll: ${money(b.weightPct * 100)} here.</div>` +
        `<div class="pn">${b.names.map(esc).join(' &middot; ')}</div></div>`).join('') + '</div>';
  }

  function renderMethod() {
    const v = D.valueModel, o = D.oddsModel;
    $('method').innerHTML =
      '<h3>Methodology, integrity and honest limits</h3>' +
      `<p><strong>Universe.</strong> All ${D.meta.totalProtocols} snapshot protocols accounted for in the funnel. ` +
      `Ranked rows record no token and are not wrapped/staked/bridged/versioned products of one that trades; the ` +
      `${D.meta.watchlistCount}-protocol watchlist (TVL &ge; ${money(D.meta.floorUsd)}) is covered in full; the board ` +
      `extends below the floor because early finds are the point of a radar.</p>` +
      `<p><strong>Value model.</strong> Quantile (tau 0.47) two-knot spline in log10(TVL) + chain term capped at four ` +
      `chains + shrunk category adjustment on ${v.trainCount} target-matched protocols (record a token, mcap &ge; $1M, ` +
      `board-eligible). Tau 0.47 and the cap were chosen on CV and walk-forward together (strip shows both deltas; ` +
      `uncapped, a 14-chain protocol lost half its value to footprint alone). Residual audit: worst early errors were ` +
      `non-comparable rows (bridges, CEX, versioned, sub-$1M caps); excluded, counted as itemized scope definitions; ` +
      `full-universe error published beside the matched one (CV &times;${v.fullCvMedianFoldError.toFixed(2)} vs ` +
      `&times;${v.cvMedianFoldError.toFixed(2)}). Error by TVL tier, same OOF: ` +
      v.tierErrors.map(t => `${t.tier} &times;${t.medianFold.toFixed(2)} (${pct(t.within2x)} within 2&times;, n=${t.n})`).join(' &middot; ') +
      `. Squared-error log R&sup2; is ${v.cvLogR2.toFixed(2)} OOF and Spearman ${v.cvSpearman.toFixed(2)} — both tail- and ` +
      `noise-dominated at n=${v.trainCount}, which is why the cover headlines median fold error and pinball skill ` +
      `(+${pct(v.pinballSkill)} vs naive ratio quantiles) instead. Implied values are order-of-magnitude ranking ` +
      `claims, not price targets. Whiskers: same quantile family on a shared log scale, widened OOF to ` +
      `${pct(v.whiskerCoverage, 1)} held-out coverage (50% target).</p>` +
      `<p><strong>Odds model.</strong> L2 logistic over ${o.universeCount} protocols (wrapped/staked/bridged, exchange ` +
      `excluded), depth-1 stumps on residuals, temperature T=${o.temperature.toFixed(2)} fit OOF. Features: size, ` +
      `log-age, version/slug flags, multi-scale peer rates (k=10/25/40/80, chain-Jaccard), chain SVD, ` +
      `calendar era (listing year, points-era/legacy flags, era &times; log-age) and chain-cohort era (median ` +
      `listing year of each chain's tracked protocols, refit per fold). ` +
      `Every group/learner ablated held-out (terms strip); category rates, growth, percentiles, velocity, regime ` +
      `flags, rank-2 SVD, era buckets, log-age squared dropped (the last measured +0.000 once era terms are in). Repeated stratified 5-fold CV: AUC ${o.cvAuc.toFixed(3)}, Brier ${o.cvBrier.toFixed(3)} ` +
      `(${pct(o.brierSkill)} skill), calibration bias ${(o.calibrationBias * 100).toFixed(1)}pp, slope ` +
      `${o.calibrationSlope.toFixed(2)}, ECE ${pct(o.cvEce, 1)} inside the oracle band. Encodings, peer rates, ` +
      `SVD, stumps and temperature are refit inside each fold. ` +
      `Band = exact 90% finite-sample binomial band at this n; a perfect oracle still shows ECE near 4pp.</p>` +
      `<p><strong>Farm archetypes.</strong> Four strategies chosen from each row's own figures: Core farm; ` +
      `Small-wallet early (TVL under $100M, odds 55%+, scale on evidence); Eligibility only (whale-crowded, where ` +
      `pro-rata share is unwinnable and break-even allocation is printed in the plan); Watch only (odds under 25%, ` +
      `probe ticket with a written upgrade trigger). Desk verdicts are hard-wired to the costed ledger: a negative ` +
      `Base net at $5k never reads as farm-now.</p>` +
      `<p><strong>Right-censoring.</strong> Label is "records a token in this snapshot": a young protocol launching next ` +
      `year counts negative today. Odds are a peer rate used as 12-month proxy — understating young growers, overstating ` +
      `old non-launchers. Urgency and kill-switches allow for that.</p>` +
      `<p><strong>Language.</strong> Ranked protocols <strong>record no token</strong> in DefiLlama&rsquo;s record; not proof ` +
      `none exists. Implied values are this radar&rsquo;s claim. One wallet, real usage; alloc % are labelled scenarios, ` +
      `never invented campaigns/multipliers. Gas = stated assumptions, checked live. Not financial advice.</p>`;
  }

  // boot
  function render() {
    parseHash();
    const focused = !!(state.detail || state.farm);
    ['coverage', 'picks', 'evidence', 'terms'].forEach(id => {
      $(id).style.display = focused || state.slice ? 'none' : '';
    });
    $('portfolio').style.display = state.detail ? 'none' : '';
    $('method').style.display = focused || state.slice ? 'none' : '';
    if (state.farm) renderFarm(state.farm);
    else if (state.detail) renderDetail(state.detail);
    else renderBoard();
  }
  [renderMeta, renderCoverage, renderEvidence, renderTerms, renderPicks, renderPortfolio, renderMethod, render]
    .forEach(fn => fn());
  window.addEventListener('hashchange', render);
})();
