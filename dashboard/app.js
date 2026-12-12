// Token Launch Radar — dashboard logic. Static, no network; renders window.RADAR_DATA.
// Value = LAD spline in log10(TVL) + chain + shrunk category adjustment (target-matched);
// odds = L2 logistic + depth-1 stumps + temperature, every term ablated held-out.
// EV = P50 value x odds. Protocols "record no token" (DefiLlama); not proof none exists.
// Methodology at page foot carries scope, exclusions, full-universe errors, censoring.
(() => {
const D = window.RADAR_DATA;
const rows = D.rows;
const bySlug = {};
rows.forEach(r => { bySlug[r.slug] = r; });
const money = usd =>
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
const state = { q: '', cat: '', chain: '', tvl: '', odds: '', watch: false, slice: '', sort: 'rank', dir: 1, detail: null };
function parseHash() {
  const hash = location.hash.replace(/^#/, '');
  state.detail = null;
  if (!hash) return;
  if (hash === 'filtered') { state.slice = 'small-high'; return; }
  hash.split('&').forEach(pair => {
    const eq = pair.indexOf('=');
    if (eq < 0) return;
    const key = pair.slice(0, eq), value = decodeURIComponent(pair.slice(eq + 1));
    if (key === 'detail') state.detail = value;
    else if (key === 'watch') state.watch = value === '1';
    else if (key in state) state[key] = value;
  });
}
// ---- header + evidence: headline numbers asserted plainly, charts beside them.
function renderMeta() {
  $('scope-line').innerHTML =
    `<b>${D.meta.totalProtocols} protocols accounted</b> &middot; <b>${D.meta.rankedCount} ranked</b> by expected value ` +
    `(value if launched &times; launch odds) &middot; <b>${D.meta.watchlistCount}/${D.meta.watchlistCount} watchlist</b> &middot; ` +
    `every row carries a costed farm plan.`;
  $('snapshot-meta').innerHTML =
    `Sealed DefiLlama snapshot <strong>${esc(D.meta.asOf)}</strong><br>floor ${money(D.meta.floorUsd)} TVL &middot; static, no network`;
}
const metric = (v, k) => `<div class="metric"><span class="v">${v}</span><span class="k">${k}</span></div>`;
const axes = (ticks, X, Y, W, H, L, R, T, B, label) => ticks.map(t =>
  `<line x1="${X(t)}" y1="${T}" x2="${X(t)}" y2="${H - B}" stroke="#e7dfcc"/>` +
  `<text x="${X(t)}" y="${H - 6}" fill="#8a8271" font-size="11" text-anchor="middle">${label(t)}</text>` +
  `<line x1="${L}" y1="${Y(t)}" x2="${W - R}" y2="${Y(t)}" stroke="#e7dfcc"/>` +
  `<text x="${L - 5}" y="${Y(t) + 4}" fill="#8a8271" font-size="11" text-anchor="end">${label(t)}</text>`).join('');
function scatterChart() {
  const v = D.valueModel, W = 780, H = 128, L = 46, R = 10, T = 8, B = 20;
  const X = x => L + (x - 6.6) / 3.5 * (W - L - R);
  const Y = y => T + (1 - (y - 6.4) / 3.9) * (H - T - B);
  const tickLabel = { 7: '$10M', 8: '$100M', 9: '$1B', 10: '$10B' };
  let s = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Value model fit chart">` +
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
  s += `<polygon points="${band(Math.log10(2))} ${band(-Math.log10(2)).split(' ').reverse().join(' ')}" fill="rgba(14,107,92,0.10)"/>` +
    `<polyline points="${band(0)}" fill="none" stroke="#0e6b5c" stroke-width="2.5"/>`;
  v.scatter.forEach(pt => {
    s += `<circle cx="${X(pt[0]).toFixed(1)}" cy="${Y(pt[1]).toFixed(1)}" r="${pt[2] ? 3.2 : 2.4}" ` +
      `fill="${pt[2] ? 'rgba(168,91,8,0.85)' : 'rgba(125,138,160,0.55)'}"/>`;
  });
  rows.filter(r => r.watchlist).forEach(r => {
    const cx = X(Math.log10(r.tvl)), cy = Y(Math.log10(r.valueIfLaunched));
    s += `<path d="M${cx.toFixed(1)} ${(cy - 5).toFixed(1)} L${(cx + 5).toFixed(1)} ${cy.toFixed(1)} ` +
      `L${cx.toFixed(1)} ${(cy + 5).toFixed(1)} L${(cx - 5).toFixed(1)} ${cy.toFixed(1)} Z" fill="#a85b08" stroke="#faf7f0" stroke-width="0.7"/>`;
  });
  return s + `<text x="${W - R}" y="${T + 11}" fill="#5f594c" font-size="11.5" text-anchor="end">` +
    `grey: train &middot; amber: walk-forward test &middot; band: 2&times; &middot; diamonds: watchlist P50</text></svg>`;
}
function calibrationChart() {
  const W = 560, H = 128, L = 38, R = 10, T = 8, B = 20;
  const X = x => L + x * (W - L - R), Y = y => T + (1 - y) * (H - T - B);
  let s = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Odds calibration chart">` +
    axes([0, 0.25, 0.5, 0.75, 1], X, Y, W, H, L, R, T, B, t => pct(t));
  const bins = D.oddsModel.calibration;
  const edge = sign => bins.map(bin => {
    const half = 1.645 * Math.sqrt(Math.max(bin[0] * (1 - bin[0]), 0.001) / bin[2]);
    return `${X(bin[0]).toFixed(1)},${Y(Math.max(0, Math.min(1, bin[0] + sign * half))).toFixed(1)}`;
  });
  s += `<polygon points="${edge(1).join(' ')} ${edge(-1).reverse().join(' ')}" fill="rgba(168,91,8,0.13)"/>` +
    `<line x1="${X(0)}" y1="${Y(0)}" x2="${X(1)}" y2="${Y(1)}" stroke="#8a8271" stroke-dasharray="5 4"/>` +
    `<polyline points="${bins.map(b => `${X(b[0]).toFixed(1)},${Y(b[1]).toFixed(1)}`).join(' ')}" fill="none" stroke="#a85b08" stroke-width="2.5"/>`;
  bins.forEach(bin => {
    s += `<circle cx="${X(bin[0]).toFixed(1)}" cy="${Y(bin[1]).toFixed(1)}" r="3.8" fill="#a85b08" stroke="#faf7f0"/>` +
      `<text x="${X(bin[0]).toFixed(1)}" y="${(Y(bin[1]) - 7).toFixed(1)}" fill="#8a8271" font-size="9.5" text-anchor="middle">n=${bin[2]}</text>`;
  });
  return s + `<text x="${L + 6}" y="${T + 11}" fill="#5f594c" font-size="11.5">` +
    `shaded: 90% oracle band at n=${D.oddsModel.universeCount}</text></svg>`;
}
function renderEvidence() {
  const v = D.valueModel, o = D.oddsModel;
  $('evidence').innerHTML =
    `<div class="card"><h2>Value if launched <span class="sub">LAD spline in log TVL + chain + category, P25-P50-P75</span></h2><div class="metrics">` +
    metric(pct(v.cvWithin2x, 1), 'within 2&times; of mcap') +
    metric(v.cvLogR2.toFixed(2), 'R&sup2;, held out') +
    metric('&times;' + v.cvMedianFoldError.toFixed(2), 'median CV error') +
    metric('&times;' + v.walkForwardMedianFoldError.toFixed(2), 'walk-forward error') +
    metric(pct(v.whiskerCoverage, 1), 'IQR coverage') +
    `</div>${scatterChart()}</div>` +
    `<div class="card odds"><h2>Launch odds <span class="sub">logistic + stumps + temperature, ${o.universeCount} protocols</span></h2><div class="metrics">` +
    metric(o.cvAuc.toFixed(3), 'AUC') +
    metric(o.cvBrier.toFixed(3), `Brier, ${pct(o.brierSkill)} skill`) +
    metric((o.calibrationBias >= 0 ? '+' : '') + (o.calibrationBias * 100).toFixed(1) + 'pp', 'bias') +
    metric(o.calibrationSlope.toFixed(2), 'slope') +
    metric(pct(o.cvEce, 1), 'ECE in band') +
    `</div>${calibrationChart()}</div>`;
}
// ---- board
const SLICES = {
  'small-high': { label: 'Small-wallet + odds', short: 'Small-wallet', test: r => r.tvl < 1e8 && r.odds >= 0.55 },
  'early': { label: 'Early <$20M', short: 'Early', test: r => r.tvl < 2e7 && r.odds >= 0.4 },
  'majors': { label: 'Watchlist majors', short: 'Majors', test: r => r.watchlist }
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
const yield5k = r => 0.05 * r.expectedValue * 5000 / r.tvl; // 5% pro-rata scenario at EV, before gas
const SORTS = {
  rank: r => r.rank, name: r => r.name.toLowerCase(), category: r => r.category.toLowerCase(),
  tvl: r => -r.tvl, age: r => -(r.ageYears == null ? -1 : r.ageYears),
  value: r => -r.valueIfLaunched, odds: r => -r.odds, ev: r => -r.expectedValue, yield5k: r => -yield5k(r)
};
function leadAction(r) {
  const t = `<b>${ticket(r)}</b>`, chain = esc(r.chains[0] || 'Ethereum');
  const actions = [
    `Split ${t} across 2 vaults, 60/40 core/satellite`,
    `LP ${t} in deepest ${chain} pools + 3-5 swaps/wk`,
    `Supply ${t} stable, borrow &le;50%, keep HF &gt;1.8`,
    `Deposit ${t} flagship strategy, auto-compound`,
    `KYC onboard, place ${t}, hold a full cycle`,
    `Maker volume weekly on ${t}, cap fee burn`,
    `Stake/delegate ${t}, compound, vote`,
    `Bridge ${t} to ${chain}, use 3+ native apps weekly`
  ];
  const byCat = {};
  [['Risk Curators', 'Onchain Capital Allocator'], ['Dexs', 'Liquidity Manager'],
   ['Lending', 'CDP', 'CDP Manager', 'Uncollateralized Lending'],
   ['Yield', 'Yield Aggregator', 'Farm', 'Leveraged Farming'],
   ['RWA', 'Insurance', 'Crypto Card Issuer'],
   ['Derivatives', 'Basis Trading', 'Prediction Market', 'Interest Rate Derivatives'],
   ['Restaking', 'Staking Pool', 'Collateral Markets', 'Anchor BTC', 'Decentralized BTC']]
    .forEach((cats, i) => cats.forEach(c => { byCat[c] = i; }));
  return actions[byCat[r.category] ?? 7];
}
const options = (values, current, allLabel) =>
  `<option value="">${allLabel}</option>` + values.map(v => {
    const value = typeof v === 'string' ? v : v.value, label = typeof v === 'string' ? v : v.label;
    return `<option value="${esc(value)}"${value === current ? ' selected' : ''}>${esc(label)}</option>`;
  }).join('');
function whisker(r) {
  const lo = Math.log10(Math.max(r.valueP25, 1)), mid = Math.log10(Math.max(r.valueIfLaunched, 1)),
    hi = Math.log10(Math.max(r.valueP75, 1));
  const dotPos = 4 + 92 * (mid - lo) / Math.max(hi - lo, 0.01);
  return `<div class="whisker"><div class="range" style="left:4%;width:92%"></div>` +
    `<div class="dot" style="left:${dotPos.toFixed(1)}%"></div></div>`;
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
  const controls = '<div class="controls"><div class="slices">' +
    `<button class="slice-btn${!state.slice ? ' active' : ''}" data-slice="">Full board</button>` +
    Object.keys(SLICES).map(k =>
      `<button class="slice-btn${state.slice === k ? ' active' : ''}" data-slice="${k}">${SLICES[k].short} (${rows.filter(SLICES[k].test).length})</button>`).join('') +
    '</div>' +
    `<input id="f-q" type="search" aria-label="Search" placeholder="search..." value="${esc(state.q)}">` +
    `<select id="f-cat" aria-label="Category">${options(D.categories, state.cat, 'All categories')}</select>` +
    `<select id="f-chain" aria-label="Chain">${options(D.chains.map(c => ({ value: c.name, label: `${c.name} (${c.count})` })), state.chain, 'All chains')}</select>` +
    `<select id="f-tvl" aria-label="TVL">${options([
      { value: 'floor', label: 'Watchlist floor and up' }, { value: 'mid', label: '$20M to floor' },
      { value: 'early', label: 'Early, under $20M' }], state.tvl, 'All sizes')}</select>` +
    `<select id="f-odds" aria-label="Odds">${options([
      { value: '55', label: 'High, 55%+' }, { value: '40', label: 'Medium, 40-55%' },
      { value: '25', label: 'Early, 25-40%' }, { value: 'low', label: 'Watch, under 25%' }], state.odds, 'All odds')}</select>` +
    `<label class="toggle"><input id="f-watch" type="checkbox"${state.watch ? ' checked' : ''}> Watchlist</label>` +
    `<div class="spacer"></div><div class="count"><strong>${list.length}</strong>/${rows.length} ranked</div></div>`;
  const th = (label, sortKey, left) =>
    `<th class="${left ? 'left' : ''}" data-sort="${sortKey}">${label}` +
    (state.sort === sortKey ? ` <span class="arrow">${state.dir === 1 ? '&#9650;' : '&#9660;'}</span>` : '') + '</th>';
  const strip = `<tr class="strip-row"><td colspan="${colCount}">` +
    `<span class="amber">Top-40 portfolio:</span> <b>Core 50%</b> &middot; <b>High-EV watch 30%</b> &middot; ` +
    `<b>Small-cap asymmetric 20%</b> on $10k, caps below &middot; <b>${rows.length} ranked</b>, median EV ${money(medEv)} &middot; ` +
    `*Yield/$5k = 5% pro-rata &times; odds, before gas. ` +
    (list.length > 10 ? `${list.length - 10} more below — filter, sort, or click a row.` : '') +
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
    return i === 9 && list.length > 10 ? row + strip : row;
  }).join('');
  $('view').innerHTML = controls + sliceKpi(list) +
    '<div class="board-wrap"><table class="board' + (showWeight ? ' sliced' : '') + '"><thead><tr>' +
    th('#', 'rank', true) + th('Protocol', 'name', true) + th('Category', 'category', true) +
    th('TVL / 7d', 'tvl') + th('Age', 'age') + th('Value if launched', 'value') +
    th('Launch odds', 'odds') + th('Expected value', 'ev') +
    (showWeight ? '<th>Weight</th>' : '') + '<th class="left">Lead action</th>' +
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
// ---- detail: one protocol as a research-desk note.
function valueMath(r) {
  const v = D.valueModel, lt = Math.log10(r.tvl) - 8;
  const spline = v.beta[0] + v.beta[1] * lt + v.beta[2] * Math.max(0, lt + 1) + v.beta[3] * Math.max(0, lt - 0.3);
  const chainTerm = v.beta[4] * Math.log10(1 + r.chains.length);
  const catAdj = v.peerWeight * (v.categoryResidual[r.category] || 0);
  const sharePpm = r.ticketUsd / r.tvl * 1e6;
  const scenario = 0.05 * r.valueIfLaunched * r.ticketUsd / r.tvl;
  return `LAD spline(TVL ${money(r.tvl)}) = ${spline.toFixed(3)}<br>` +
    `+ chain term (${r.chains.length} chains) ${chainTerm.toFixed(3)} &nbsp;+ category adj. (${esc(r.category)}) ${catAdj.toFixed(3)}<br>` +
    `= log10 P50 value ${(spline + chainTerm + catAdj).toFixed(3)} &rarr; <b>${money(r.valueIfLaunched)}</b><br>` +
    `P25-P75 ${money(r.valueP25)}-${money(r.valueP75)} (${pct(v.whiskerCoverage)} held-out coverage)<br>` +
    `EV = ${money(r.valueIfLaunched)} &times; ${pct(r.odds)} odds = <b>${money(r.expectedValue)}</b><br>` +
    `ticket ${ticket(r)} = ${sharePpm >= 100 ? (sharePpm / 10000).toFixed(2) + '%' : sharePpm.toFixed(1) + ' ppm'} of TVL; ` +
    `5% pro-rata at P50 &asymp; ${money(scenario)} pre-odds (${esc(r.viability)})`;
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
    `(temperature applied; stumps folded into their feature group)</div>`;
}
function peerCompsTable(r) {
  const body = (r.peerComps || []).map(c =>
    `<tr><td class="left"><b>${esc(c.name)}</b></td><td class="left">${esc(c.category)}</td>` +
    `<td>${money(c.tvl)}</td><td>${money(c.mcap)}</td><td>${(c.mcap / c.tvl).toFixed(2)}&times;</td></tr>`).join('');
  return '<table class="mini"><thead><tr><th class="left">Tokenized peer</th><th class="left">Category</th>' +
    '<th>TVL</th><th>Market cap</th><th>mcap/TVL</th></tr></thead><tbody>' + body +
    `<tr class="hl"><td class="left">${esc(r.name)} (P50 claim)</td><td class="left">${esc(r.category)}</td>` +
    `<td>${money(r.tvl)}</td><td>${money(r.valueIfLaunched)}</td><td>${(r.valueIfLaunched / r.tvl).toFixed(2)}&times;</td></tr></tbody></table>` +
    '<div class="assump">Nearest tokenized peers by size, category, chain overlap. Actual snapshot figures, not model output.</div>';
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
    `Negative net = dilution verdict: farm duration, not share.</div>`;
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
    ['Presence: quests, points, governance', '$0', '30 min/wk', 'Official channels only'],
    ['Kill-switch review', `${money(gas)} exit gas`, `10 min, ${cadence}`, 'Exit: TVL -30%/7d, exploit, drag &gt;3%/yr'],
    ['Snapshot readiness: hold in same wallet', '$0', `review ${cadence}`, '90-day time-stop if no token signal']
  ];
  return '<table class="mini"><thead><tr><th class="left">Action</th><th>Capital &amp; gas</th><th>Time / cadence</th>' +
    '<th class="left">Guardrail</th></tr></thead><tbody>' +
    rowsL.map(row => `<tr><td class="left">${row[0]}</td><td>${row[1]}</td><td>${row[2]}</td><td class="left">${row[3]}</td></tr>`).join('') +
    '</tbody></table>';
}
function verdict(r) {
  const stance = r.odds >= 0.55 ? 'Farm it now; let duration compound.'
    : r.odds >= 0.4 ? 'Farm within two weeks; a real position, not a test.'
    : r.odds >= 0.25 ? 'Small test position now; scale on evidence.'
    : 'Minimal presence, review monthly.';
  const crowd = r.viability === 'Whale-crowded'
    ? `At ${money(r.tvl)} TVL a small ticket is a rounding error: edge is duration, not size.`
    : r.viability === 'Balanced'
      ? `At ${money(r.tvl)} TVL a ${ticket(r)} ticket is visible, not crowded out.`
      : `At ${money(r.tvl)} TVL, low dilution: early duration is the asset.`;
  return `${stance} ${crowd} EV ${money(r.expectedValue)} is ${(r.expectedValue / medEv).toFixed(1)}&times; ` +
    `the board median (${money(medEv)}); P25-P75 range ${money(r.valueP25)}-${money(r.valueP75)} — size to P25, treat the rest as upside.`;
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
      : r.tvl >= D.meta.floorUsd ? ', above floor, outside watchlist definition'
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
    `<a class="back" href="#">&larr; Board</a>` +
    `<div class="detail-head"><div><h2>#${r.rank} ${esc(r.name)}${r.watchlist ? '<span class="badge">WATCHLIST</span>' : ''}</h2>` +
    `<div class="sub">${esc(r.category)} &middot; records no token (DefiLlama) &middot; ${esc(r.chains.join(', ') || 'chain unlisted')}</div></div>` +
    `<div class="detail-ev"><div class="v">${money(r.expectedValue)}</div><div class="k">Expected value</div></div></div>` +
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
    `<div class="math-grid"><div class="panel"><h3>Value chain — recomputable</h3>` +
    `<div class="math">${valueMath(r)}</div></div>` +
    `<div class="panel"><h3>Log-odds waterfall — why ${pct(r.odds)}</h3>${oddsWaterfall(r)}</div></div>` +
    `<div class="math-grid"><div class="panel"><h3>Named peer comps — actual snapshot figures</h3>${peerCompsTable(r)}</div>` +
    `<div class="panel"><h3>Scenario ledger, costed</h3><div class="ledger-controls">` +
    `<label>Bankroll<select id="led-bank"><option value="1000">$1k</option><option value="5000" selected>$5k</option><option value="25000">$25k</option></select></label>` +
    `<label>Gas tier<select id="led-gas"><option value="0.5">Low</option><option value="1" selected>Base</option><option value="2">High</option></select></label></div>` +
    `<div id="ledger-body">${scenarioLedger(r, 5000, 1)}</div></div></div>` +
    `<div class="detail-cols"><div>` +
    `<div class="panel"><h3>Step ledger — capital, time, guardrails</h3>${stepLedger(r)}</div>` +
    `<div class="panel" style="margin-top:12px"><h3>Farm plan — costed steps</h3><ol class="farm">` +
    r.farmSteps.map(step => `<li>${esc(step)}</li>`).join('') + '</ol></div></div>' +
    `<div><div class="panel"><h3>Why this rank</h3><ul class="drivers">${drivers}</ul></div>` +
    `<div class="panel" style="margin-top:12px"><h3>Same-category peers</h3>${peerRows}</div>` +
    `<div class="panel" style="margin-top:12px"><h3>Risk &amp; honesty</h3><div class="risk-grid">` +
    `<div><h4>Snapshot kill-switches</h4><ul><li>TVL -30%/7d from ${money(r.tvl)}</li>` +
    `<li>Confirmed exploit</li><li>Drag &gt;3%/yr of ticket</li>` +
    `<li>Team rules out token in writing</li><li>90 days no signal: rotate</li></ul></div>` +
    `<div><h4>Live checks before deposit</h4><ul>` +
    `<li>Audits, contracts (outside snapshot)</li>` +
    `<li>Points rules, eligibility (outside snapshot)</li>` +
    `<li>Token statements, lockups (outside snapshot)</li>` +
    `<li>Bridge safety, withdrawal limits</li></ul></div>` +
    '</div></div></div></div>';
  const relabel = () => {
    $('ledger-body').innerHTML = scenarioLedger(r, Number($('led-bank').value), Number($('led-gas').value));
  };
  $('led-bank').addEventListener('change', relabel);
  $('led-gas').addEventListener('change', relabel);
}
// ---- footer: coverage accounting, portfolio, methodology.
function renderPortfolio() {
  const acct = D.meta.accounting.map(a => `${a.count} ${esc(a.reason)}`).join(' &middot; ');
  $('portfolio').innerHTML =
    `<div class="accounting"><span><b>${D.meta.totalProtocols}</b> snapshot protocols</span>` +
    `<span><b>${D.meta.oddsUniverse}</b> odds universe</span>` +
    `<span><b>${D.meta.rankedCount}</b> ranked with farm plans</span>` +
    `<span><b>${D.meta.watchlistCount}/${D.meta.watchlistCount}</b> watchlist covered</span>` +
    `<span>set aside: ${acct}</span></div>` +
    '<h3>Sample portfolio, top 40 — board into positions</h3><div class="pgrid">' +
    D.portfolio.map(b =>
      `<div class="pbucket"><span class="pw">${b.weightPct}%</span><span class="pb">${esc(b.bucket)}</span>` +
      `<div class="pr">${esc(b.rule)}. $10k bankroll: ${money(b.weightPct * 100)} here.</div>` +
      `<div class="pn">${b.names.map(esc).join(' &middot; ')}</div></div>`).join('') + '</div>';
}
function renderMethod() {
  const v = D.valueModel, o = D.oddsModel;
  const kept = [...o.termTests, ...v.termTests].filter(t => t.kept).length;
  const tested = o.termTests.length + v.termTests.length;
  $('method').innerHTML =
    '<h3>Methodology and honest limits</h3>' +
    `<p><strong>Universe.</strong> All ${D.meta.totalProtocols} snapshot protocols accounted for above. Ranked rows ` +
    `record no token and are not wrapped/staked/bridged/versioned products of one that trades; the ` +
    `${D.meta.watchlistCount}-protocol watchlist (TVL &ge; ${money(D.meta.floorUsd)}) is covered in full, and the ` +
    `board extends below the floor because early finds are the point of a radar.</p>` +
    `<p><strong>Value model.</strong> LAD (quantile tau 0.5) two-knot spline in log10(TVL) + chain term + shrunk ` +
    `category adjustment on ${v.trainCount} target-matched protocols (record a token, mcap &ge; $1M, ` +
    `board-eligible). Itemized scope exclusions: ${v.excludedNonComparable} non-comparable (bridges, CEX, ` +
    `versioned), ${v.excludedSmallMcap} sub-$1M caps, ${v.excludedRatioOutliers} ratio outliers. Repeated 5-fold ` +
    `CV: median error &times;${v.cvMedianFoldError.toFixed(2)}, ${pct(v.cvWithin2x, 1)} within 2&times; (naive ` +
    `&times;${v.naiveCvMedianFoldError.toFixed(1)}), log R&sup2; ${v.cvLogR2.toFixed(2)}; walk-forward ` +
    `&times;${v.walkForwardMedianFoldError.toFixed(2)} on ${v.walkForwardTest} held-out protocols. Full ` +
    `${v.fullCount}-row universe, same protocol: CV &times;${v.fullCvMedianFoldError.toFixed(2)}, walk-forward ` +
    `&times;${v.fullWalkForwardMedianFoldError.toFixed(2)}. Whiskers widened out of fold to ` +
    `${pct(v.whiskerCoverage, 1)} held-out coverage (50% target). Implied values are ranking claims, not price targets.</p>` +
    `<p><strong>Odds model.</strong> L2 logistic over ${o.universeCount} protocols, depth-1 stumps on residuals, ` +
    `temperature T=${o.temperature.toFixed(2)}; features size, log-age + square, version/slug flags, multi-scale ` +
    `peer rates, chain SVD. ${tested} term groups ablated held-out, ${kept} kept; encodings, peer rates, SVD, ` +
    `stumps, temperature refit inside each fold. CV: AUC ${o.cvAuc.toFixed(3)}, Brier ${o.cvBrier.toFixed(3)} ` +
    `(${pct(o.brierSkill)} skill vs ${pct(o.baseRate)} base), bias ${(o.calibrationBias * 100).toFixed(1)}pp, slope ` +
    `${o.calibrationSlope.toFixed(2)}, ECE ${pct(o.cvEce, 1)} inside the exact 90% oracle band on the chart. ` +
    `Reliability ${o.brierReliability.toFixed(3)}, resolution ${o.brierResolution.toFixed(3)}, uncertainty ` +
    `${o.brierUncertainty.toFixed(3)}.</p>` +
    `<p><strong>Right-censoring.</strong> Label is "records a token in this snapshot": a young protocol launching ` +
    `next year counts negative today. Odds are a peer rate as 12-month proxy, understating young growers, ` +
    `overstating old non-launchers; urgency and kill-switches allow for that.</p>` +
    `<p><strong>Language.</strong> Ranked protocols <strong>record no token</strong> in DefiLlama&rsquo;s record; ` +
    `not proof none exists. One wallet, real usage; allocation percentages are labelled scenarios, never ` +
    `invented campaigns. Gas figures are stated assumptions to check live. Not financial advice.</p>`;
}
function render() {
  parseHash();
  ['evidence', 'portfolio', 'method'].forEach(id => {
    $(id).style.display = state.detail ? 'none' : '';
  });
  if (state.detail) renderDetail(state.detail);
  else renderBoard();
}
[renderMeta, renderEvidence, renderPortfolio, renderMethod, render].forEach(fn => fn());
window.addEventListener('hashchange', render);
})();
