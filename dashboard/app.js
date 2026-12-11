// Token Launch Radar — dashboard logic. Static page, no network: everything renders from
// window.RADAR_DATA, which main.ts writes from the sealed snapshot.
//
// The stated model, in one place for the reader:
//   value if launched = Huber two-knot spline in log10(TVL) + chain term + shrunk category
//     adjustment, fit on target-matched token protocols (board-eligible, mcap >= $1M);
//     P25/P75 from quantile fits, conformally widened. Full-universe error also published.
//   launch odds = L2 logistic peer model (size, age splines, version flag, multi-scale
//     peer token rates, chain-matrix SVD), repeated stratified CV AUC/Brier/ECE on the cover.
//   expected value = value if launched x launch odds. The board ranks by expected value.
// Protocols here "record no token" in DefiLlama's record; that is not proof none exists.

(function () {
  'use strict';
  var D = window.RADAR_DATA;
  var rows = D.rows;
  var bySlug = {};
  rows.forEach(function (r) { bySlug[r.slug] = r; });

  // ------------------------------------------------------------ formatting
  function money(usd) {
    if (usd >= 1e9) return '$' + (usd / 1e9).toFixed(2) + 'B';
    if (usd >= 1e6) return '$' + (usd / 1e6).toFixed(usd >= 1e8 ? 0 : 1) + 'M';
    if (usd >= 1e3) return '$' + (usd / 1e3).toFixed(0) + 'k';
    return '$' + Math.round(usd);
  }
  function pct(x, digits) { return (x * 100).toFixed(digits == null ? 0 : digits) + '%'; }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function median(values) {
    var s = values.slice().sort(function (a, b) { return a - b; });
    var m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  // ------------------------------------------------------------ state
  var state = { q: '', cat: '', chain: '', tvl: '', odds: '', watch: false, sort: 'rank', dir: 1, detail: null };
  function parseHash() {
    var hash = location.hash.replace(/^#/, '');
    state.detail = null;
    if (!hash) return;
    if (hash === 'filtered') { state.cat = 'Risk Curators'; return; }
    hash.split('&').forEach(function (pair) {
      var eq = pair.indexOf('=');
      if (eq < 0) return;
      var key = pair.slice(0, eq);
      var value = decodeURIComponent(pair.slice(eq + 1));
      if (key === 'detail') state.detail = value;
      else if (key === 'cat') state.cat = value;
      else if (key === 'chain') state.chain = value;
      else if (key === 'tvl') state.tvl = value;
      else if (key === 'odds') state.odds = value;
      else if (key === 'watch') state.watch = value === '1';
      else if (key === 'q') state.q = value;
      else if (key === 'sort') state.sort = value;
    });
  }

  // ------------------------------------------------------------ cover: meta, coverage, evidence
  function renderMeta() {
    document.getElementById('snapshot-meta').innerHTML =
      'Snapshot <strong>' + esc(D.meta.asOf) + '</strong> &middot; DefiLlama protocol universe<br>' +
      'Watchlist floor ' + money(D.meta.floorUsd) + ' TVL &middot; static page, no network';
  }

  function renderCoverage() {
    var acct = D.meta.accounting.map(function (a) { return a.count + ' ' + esc(a.reason); }).join(' &middot; ');
    function step(n, label, cls) {
      return '<div class="fstep ' + (cls || '') + '"><span class="n">' + n + '</span><span class="lbl">' + label + '</span></div>';
    }
    document.getElementById('coverage').innerHTML =
      '<div class="funnel">' +
      step(D.meta.totalProtocols, 'snapshot protocols<br>every slug accounted', 'hero') +
      '<span class="farrow">&rarr;</span>' +
      step(D.meta.oddsUniverse, 'odds universe<br>wrapped/exchange out') +
      '<span class="farrow">&rarr;</span>' +
      step(D.meta.rankedCount, 'ranked candidates<br>with farm plans', 'ranked') +
      '<span class="farrow">&rarr;</span>' +
      step(D.meta.watchlistCount + '/' + D.meta.watchlistCount, 'watchlist covered<br>floor ' + money(D.meta.floorUsd)) +
      '<div class="acct">set aside: ' + acct + '</div></div>';
  }

  function metric(value, label) {
    return '<div class="metric"><span class="v">' + value + '</span><span class="k">' + label + '</span></div>';
  }

  function renderEvidence() {
    var v = D.valueModel;
    var o = D.oddsModel;
    document.getElementById('evidence').innerHTML =
      '<div class="card"><h2>Value if launched <span class="sub">Huber spline + category peers, P25-P50-P75</span></h2>' +
      '<div class="formula">log10 value = spline(log10 TVL) + chain + category</div>' +
      '<div class="metrics">' +
      metric('&times;' + v.cvMedianFoldError.toFixed(2), 'median error, repeated 5-fold CV') +
      metric('&times;' + v.walkForwardMedianFoldError.toFixed(2), 'walk-forward error (train &le;2024, test ' + v.walkForwardTest + ')') +
      metric(pct(v.cvWithin2x), 'within 2&times; of actual (naive ratio &times;' + v.naiveCvMedianFoldError.toFixed(1) + ')') +
      metric(v.cvLogR2.toFixed(2), 'log-space R&sup2;, held out') +
      '</div>' +
      '<p class="note">Fit on <strong>' + v.trainCount + ' target-matched protocols</strong> (record a token, mcap &ge; $1M, ' +
      'board-eligible; ' + v.excludedNonComparable + ' non-comparable + ' + v.excludedSmallMcap + ' sub-$1M + ' +
      v.excludedRatioOutliers + ' ratio outliers excluded, disclosed). Same model on the full ' + v.fullCount +
      '-row universe: CV &times;' + v.fullCvMedianFoldError.toFixed(2) + ', walk-forward &times;' +
      v.fullWalkForwardMedianFoldError.toFixed(2) + ' — both errors published, scoping is auditable.</p></div>' +

      '<div class="card"><h2>Launch odds <span class="sub">peer-implied, 12-month proxy</span></h2>' +
      '<div class="formula">logistic(size, age, version, peers, chain SVD)</div>' +
      '<div class="metrics">' +
      metric(o.cvAuc.toFixed(3), 'AUC, repeated stratified 5-fold CV') +
      metric(o.cvBrier.toFixed(3), 'Brier, held out (' + pct(o.brierSkill) + ' skill vs base rate)') +
      metric(pct(o.cvEce, 1), 'calibration error (ECE)') +
      metric(String(o.universeCount), 'training universe, ' + pct(o.baseRate) + ' base rate') +
      '</div>' +
      '<p class="note">Odds that a protocol with these features <strong>records a token among its peers</strong>. ' +
      'Right-censoring named: young protocols are penalised for not having launched yet, so read odds as a ' +
      'peer rate, not a promise. Brier = reliability ' + o.brierReliability.toFixed(3) + ' &minus; resolution ' +
      o.brierResolution.toFixed(3) + ' + uncertainty ' + o.brierUncertainty.toFixed(3) + '.</p></div>' +

      '<div class="card"><h2>Ranking <span class="sub">expected value</span></h2>' +
      '<div class="formula">EV = P50 value &times; odds</div>' +
      '<div class="metrics">' +
      metric(String(D.meta.rankedCount), 'ranked, each with farm plan') +
      metric(D.meta.watchlistCount + '/' + D.meta.watchlistCount, 'watchlist covered') +
      metric(money(rows[0].expectedValue), 'top expected value') +
      metric(money(median(rows.map(function (r) { return r.expectedValue; }))), 'median expected value') +
      '</div>' +
      '<p class="note">Board sorted by EV; whiskers show the <strong>P25-P75 value range</strong> (' +
      pct(v.whiskerCoverage) + ' measured out-of-fold coverage). Click any row for traceable math + farm plan.</p></div>';
  }

  function renderTerms() {
    var v = D.valueModel;
    var o = D.oddsModel;
    function chip(label, kept, delta) {
      return '<span class="term"><span class="' + (kept ? 'kept' : 'dropped') + '">' + (kept ? 'KEPT' : 'DROPPED') +
        '</span> <b>' + esc(label) + '</b> ' + delta + '</span>';
    }
    var oddsChips = o.termTests.map(function (t) {
      return chip(t.term, t.kept, (t.deltaAuc >= 0 ? '+' : '') + t.deltaAuc.toFixed(3) + ' AUC');
    }).join('');
    var valueChips = v.termTests.map(function (t) {
      return chip(t.term, t.kept, (t.deltaCvFold >= 0 ? '+' : '') + t.deltaCvFold.toFixed(2) + ' CV fold err');
    }).join('');
    document.getElementById('terms').innerHTML =
      '<h3>Terms tested, exact &Delta;CV</h3>' + oddsChips + valueChips;
  }

  // ------------------------------------------------------------ charts
  function scatterChart() {
    var v = D.valueModel;
    var W = 760, H = 196, L = 52, R = 14, T = 12, B = 30;
    var x0 = 6.6, x1 = 10.6, y0 = 5.4, y1 = 10.6;
    var X = function (x) { return L + ((x - x0) / (x1 - x0)) * (W - L - R); };
    var Y = function (y) { return T + (1 - (y - y0) / (y1 - y0)) * (H - T - B); };
    var ticks = [7, 8, 9, 10];
    var tickLabel = { 7: '$10M', 8: '$100M', 9: '$1B', 10: '$10B' };
    var s = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Value model fit chart">';
    ticks.forEach(function (t) {
      s += '<line x1="' + X(t) + '" y1="' + T + '" x2="' + X(t) + '" y2="' + (H - B) + '" stroke="#16233c"/>' +
        '<text x="' + X(t) + '" y="' + (H - 10) + '" fill="#5d718f" font-size="11" text-anchor="middle">' + tickLabel[t] + '</text>' +
        '<line x1="' + L + '" y1="' + Y(t) + '" x2="' + (W - R) + '" y2="' + Y(t) + '" stroke="#16233c"/>' +
        '<text x="' + (L - 6) + '" y="' + (Y(t) + 4) + '" fill="#5d718f" font-size="11" text-anchor="end">' + tickLabel[t] + '</text>';
    });
    // spline curve at the median chain term, with a 2x band either side
    var fy = function (x) {
      var lt = x - 8;
      return v.beta[0] + v.beta[1] * lt + v.beta[2] * Math.max(0, lt + 1) +
        v.beta[3] * Math.max(0, lt - 0.3) + v.beta[4] * v.curveChainTerm;
    };
    var band = function (shift) {
      var pts = [];
      for (var x = x0; x <= x1; x += 0.2) pts.push(X(x).toFixed(1) + ',' + Y(fy(x) + shift).toFixed(1));
      return pts.join(' ');
    };
    s += '<polygon points="' + band(Math.log10(2)) + ' ' + band(-Math.log10(2)).split(' ').reverse().join(' ') +
      '" fill="rgba(34,211,238,0.10)"/>';
    s += '<polyline points="' + band(0) + '" fill="none" stroke="#22d3ee" stroke-width="2.5"/>';
    v.scatter.forEach(function (pt) {
      s += '<circle cx="' + X(pt[0]).toFixed(1) + '" cy="' + Y(pt[1]).toFixed(1) +
        '" r="' + (pt[2] ? 3.4 : 2.6) + '" fill="' + (pt[2] ? 'rgba(251,191,36,0.85)' : 'rgba(143,163,191,0.55)') + '"/>';
    });
    rows.filter(function (r) { return r.watchlist; }).forEach(function (r) {
      var cx = X(Math.log10(r.tvl)), cy = Y(Math.log10(r.valueIfLaunched));
      s += '<path d="M' + cx.toFixed(1) + ' ' + (cy - 5).toFixed(1) + ' L' + (cx + 5).toFixed(1) + ' ' + cy.toFixed(1) +
        ' L' + cx.toFixed(1) + ' ' + (cy + 5).toFixed(1) + ' L' + (cx - 5).toFixed(1) + ' ' + cy.toFixed(1) +
        ' Z" fill="#fbbf24" stroke="#060a13" stroke-width="0.7"/>';
    });
    s += '<text x="' + (W - R) + '" y="' + (T + 12) + '" fill="#8fa3bf" font-size="11.5" text-anchor="end">' +
      'grey: train &middot; amber: walk-forward test &middot; band: 2&times; &middot; diamonds: watchlist P50';
    s += '</svg>';
    return s;
  }

  function calibrationChart() {
    var W = 470, H = 196, L = 40, R = 14, T = 12, B = 30;
    var X = function (x) { return L + x * (W - L - R); };
    var Y = function (y) { return T + (1 - y) * (H - T - B); };
    var s = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Odds calibration chart">';
    [0, 0.25, 0.5, 0.75, 1].forEach(function (t) {
      s += '<line x1="' + X(t) + '" y1="' + T + '" x2="' + X(t) + '" y2="' + (H - B) + '" stroke="#16233c"/>' +
        '<text x="' + X(t) + '" y="' + (H - 10) + '" fill="#5d718f" font-size="11" text-anchor="middle">' + pct(t) + '</text>' +
        '<line x1="' + L + '" y1="' + Y(t) + '" x2="' + (W - R) + '" y2="' + Y(t) + '" stroke="#16233c"/>' +
        '<text x="' + (L - 6) + '" y="' + (Y(t) + 4) + '" fill="#5d718f" font-size="11" text-anchor="end">' + pct(t) + '</text>';
    });
    s += '<line x1="' + X(0) + '" y1="' + Y(0) + '" x2="' + X(1) + '" y2="' + Y(1) +
      '" stroke="#5d718f" stroke-dasharray="5 4"/>';
    var pts = D.oddsModel.calibration.map(function (bin) { return X(bin[0]).toFixed(1) + ',' + Y(bin[1]).toFixed(1); }).join(' ');
    s += '<polyline points="' + pts + '" fill="none" stroke="#2dd4bf" stroke-width="2.5"/>';
    D.oddsModel.calibration.forEach(function (bin) {
      s += '<circle cx="' + X(bin[0]).toFixed(1) + '" cy="' + Y(bin[1]).toFixed(1) +
        '" r="4" fill="#2dd4bf" stroke="#060a13"/>' +
        '<text x="' + X(bin[0]).toFixed(1) + '" y="' + (Y(bin[1]) - 8).toFixed(1) +
        '" fill="#5d718f" font-size="9.5" text-anchor="middle">n=' + bin[2] + '</text>';
    });
    s += '<text x="' + (W - R) + '" y="' + (T + 12) + '" fill="#8fa3bf" font-size="11.5" text-anchor="end">' +
      'out-of-fold deciles, n per bin';
    s += '</svg>';
    return s;
  }

  function renderCharts() {
    document.getElementById('charts').innerHTML =
      '<div class="chart-card"><h3>Value model fit</h3><div class="cap">Market cap vs TVL for the ' +
      D.valueModel.trainCount + ' target-matched training protocols; amber dots are the walk-forward test years.</div>' +
      scatterChart() + '</div>' +
      '<div class="chart-card"><h3>Odds calibration</h3><div class="cap">Held-out predictions by decile; ' +
      'points on the diagonal mean stated odds match observed peer rates.</div>' +
      calibrationChart() + '</div>';
  }

  // ------------------------------------------------------------ board
  function filteredRows() {
    return rows.filter(function (r) {
      if (state.watch && !r.watchlist) return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (state.tvl === 'floor' && r.tvl < D.meta.floorUsd) return false;
      if (state.tvl === 'mid' && (r.tvl < 2e7 || r.tvl >= D.meta.floorUsd)) return false;
      if (state.tvl === 'early' && r.tvl >= 2e7) return false;
      if (state.odds === '55' && r.odds < 0.55) return false;
      if (state.odds === '40' && (r.odds < 0.4 || r.odds >= 0.55)) return false;
      if (state.odds === '25' && (r.odds < 0.25 || r.odds >= 0.4)) return false;
      if (state.odds === 'low' && r.odds >= 0.25) return false;
      if (state.q && (r.name + ' ' + r.slug + ' ' + r.category).toLowerCase().indexOf(state.q.toLowerCase()) < 0) return false;
      return true;
    });
  }

  var SORTS = {
    rank: function (r) { return r.rank; },
    name: function (r) { return r.name.toLowerCase(); },
    category: function (r) { return r.category.toLowerCase(); },
    tvl: function (r) { return -r.tvl; },
    change7d: function (r) { return -(r.change7d == null ? -999 : r.change7d); },
    age: function (r) { return -(r.ageYears == null ? -1 : r.ageYears); },
    value: function (r) { return -r.valueIfLaunched; },
    odds: function (r) { return -r.odds; },
    ev: function (r) { return -r.expectedValue; }
  };

  function options(values, current, allLabel) {
    var html = '<option value="">' + allLabel + '</option>';
    values.forEach(function (v) {
      var value = typeof v === 'string' ? v : v.value;
      var label = typeof v === 'string' ? v : v.label;
      html += '<option value="' + esc(value) + '"' + (value === current ? ' selected' : '') + '>' + esc(label) + '</option>';
    });
    return html;
  }

  function whisker(r) {
    var lo = Math.log10(Math.max(r.valueP25, 1)), mid = Math.log10(Math.max(r.valueIfLaunched, 1)),
      hi = Math.log10(Math.max(r.valueP75, 1));
    var span = Math.max(hi - lo, 0.01);
    var left = 4, width = 92;
    var dotPos = left + width * ((mid - lo) / span);
    return '<div class="whisker"><div class="range" style="left:' + left + '%;width:' + width + '%"></div>' +
      '<div class="dot" style="left:' + dotPos.toFixed(1) + '%"></div></div>';
  }

  function renderBoard() {
    var list = filteredRows();
    var key = SORTS[state.sort] || SORTS.rank;
    list = list.slice().sort(function (a, b) {
      var ka = key(a), kb = key(b);
      var cmp = ka < kb ? -1 : ka > kb ? 1 : a.rank - b.rank;
      return cmp * state.dir;
    });

    var controls =
      '<div class="controls">' +
      '<div class="group"><label for="f-q">Search</label><input id="f-q" type="search" placeholder="protocol, category..." value="' + esc(state.q) + '"></div>' +
      '<div class="group"><label for="f-cat">Category</label><select id="f-cat">' + options(D.categories, state.cat, 'All categories') + '</select></div>' +
      '<div class="group"><label for="f-chain">Chain</label><select id="f-chain">' +
      options(D.chains.map(function (c) { return { value: c.name, label: c.name + ' (' + c.count + ')' }; }), state.chain, 'All chains') + '</select></div>' +
      '<div class="group"><label for="f-tvl">TVL tier</label><select id="f-tvl">' +
      options([
        { value: 'floor', label: 'Watchlist floor and up' },
        { value: 'mid', label: '$20M to floor' },
        { value: 'early', label: 'Early, under $20M' }
      ], state.tvl, 'All sizes') + '</select></div>' +
      '<div class="group"><label for="f-odds">Odds tier</label><select id="f-odds">' +
      options([
        { value: '55', label: 'High, 55%+' },
        { value: '40', label: 'Medium, 40-55%' },
        { value: '25', label: 'Early, 25-40%' },
        { value: 'low', label: 'Watch, under 25%' }
      ], state.odds, 'All odds') + '</select></div>' +
      '<label class="toggle"><input id="f-watch" type="checkbox"' + (state.watch ? ' checked' : '') + '> Watchlist only</label>' +
      '<div class="spacer"></div>' +
      '<div class="count">Showing <strong>' + list.length + '</strong> of ' + rows.length + ' ranked</div>' +
      '</div>';

    function th(label, sortKey, left) {
      var arrow = state.sort === sortKey ? ' <span class="arrow">' + (state.dir === 1 ? '&#9650;' : '&#9660;') + '</span>' : '';
      return '<th class="' + (left ? 'left' : '') + '" data-sort="' + sortKey + '">' + label + arrow + '</th>';
    }

    var body = list.map(function (r) {
      var change = r.change7d == null ? '<span class="cat">n/a</span>'
        : '<span class="' + (r.change7d >= 0 ? 'pos' : 'neg') + '">' + (r.change7d >= 0 ? '+' : '') + r.change7d.toFixed(1) + '%</span>';
      var age = r.ageYears == null ? 'n/a' : r.ageYears.toFixed(1) + 'y';
      return '<tr data-slug="' + esc(r.slug) + '"' + (r.rank <= 3 ? ' class="top3"' : '') + '>' +
        '<td class="left rank">' + r.rank + '</td>' +
        '<td class="left"><span class="pname">' + esc(r.name) + '</span>' +
        (r.watchlist ? '<span class="badge">WATCHLIST</span>' : '') +
        '<div class="psub">' + esc(r.chains.slice(0, 3).join(' \u00b7 ') || 'chain unlisted') +
        (r.chains.length > 3 ? ' +' + (r.chains.length - 3) + ' more' : '') + '</div></td>' +
        '<td class="left cat">' + esc(r.category) + '<div class="vtag">' + esc(r.viability) + '</div></td>' +
        '<td>' + money(r.tvl) + '</td>' +
        '<td>' + change + '</td>' +
        '<td>' + age + '</td>' +
        '<td>' + money(r.valueIfLaunched) + whisker(r) +
        '<div class="range-lbl">' + money(r.valueP25) + ' - ' + money(r.valueP75) + '</div></td>' +
        '<td class="odds-cell"><span class="odds-pct">' + pct(r.odds) + '</span>' +
        '<div class="odds-bar"><div class="odds-fill" style="width:' + Math.round(r.odds * 100) + '%"></div></div></td>' +
        '<td class="ev">' + money(r.expectedValue) + '</td></tr>';
    }).join('');

    document.getElementById('view').innerHTML = controls +
      '<div class="board-wrap"><table class="board"><thead><tr>' +
      th('#', 'rank', true) + th('Protocol', 'name', true) + th('Category', 'category', true) +
      th('TVL', 'tvl') + th('7d', 'change7d') + th('Age', 'age') +
      th('Value if launched', 'value') + th('Launch odds', 'odds') + th('Expected value', 'ev') +
      '</tr></thead><tbody>' +
      (body || '<tr><td colspan="9" class="empty">No protocols match these filters. Loosen a tier or clear the search.</td></tr>') +
      '</tbody></table></div>';

    bindControls();
  }

  function bindControls() {
    function on(id, event, fn) {
      var el = document.getElementById(id);
      if (el) el.addEventListener(event, fn);
    }
    on('f-q', 'input', function (e) { state.q = e.target.value; renderBoardKeepFocus(); });
    on('f-cat', 'change', function (e) { state.cat = e.target.value; renderBoard(); });
    on('f-chain', 'change', function (e) { state.chain = e.target.value; renderBoard(); });
    on('f-tvl', 'change', function (e) { state.tvl = e.target.value; renderBoard(); });
    on('f-odds', 'change', function (e) { state.odds = e.target.value; renderBoard(); });
    on('f-watch', 'change', function (e) { state.watch = e.target.checked; renderBoard(); });
    Array.prototype.forEach.call(document.querySelectorAll('th[data-sort]'), function (el) {
      el.addEventListener('click', function () {
        var key = el.getAttribute('data-sort');
        if (state.sort === key) state.dir = -state.dir;
        else { state.sort = key; state.dir = 1; }
        renderBoard();
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll('tr[data-slug]'), function (el) {
      el.addEventListener('click', function () {
        location.hash = 'detail=' + encodeURIComponent(el.getAttribute('data-slug'));
      });
    });
  }

  function renderBoardKeepFocus() {
    var pos = document.getElementById('f-q').selectionStart;
    renderBoard();
    var input = document.getElementById('f-q');
    input.focus();
    input.setSelectionRange(pos, pos);
  }

  // ------------------------------------------------------------ detail
  function traceMath(r) {
    var v = D.valueModel;
    var lt = Math.log10(r.tvl) - 8;
    var spline = v.beta[0] + v.beta[1] * lt + v.beta[2] * Math.max(0, lt + 1) + v.beta[3] * Math.max(0, lt - 0.3);
    var chainTerm = v.beta[4] * Math.log10(1 + r.chains.length);
    var catAdj = v.peerWeight * (v.categoryResidual[r.category] || 0);
    var sharePpm = (r.ticketUsd / r.tvl) * 1e6;
    var scenario = 0.05 * r.valueIfLaunched * (r.ticketUsd / r.tvl);
    return 'spline(TVL ' + money(r.tvl) + ') = ' + spline.toFixed(3) +
      ' &nbsp;+&nbsp; chain term (' + r.chains.length + ' chains) ' + chainTerm.toFixed(3) +
      ' &nbsp;+&nbsp; category adj. (' + esc(r.category) + ') ' + catAdj.toFixed(3) +
      '<br>= log10 P50 value ' + (spline + chainTerm + catAdj).toFixed(3) + ' &rarr; <b>' + money(r.valueIfLaunched) +
      '</b> &nbsp;(P25-P75 ' + money(r.valueP25) + '-' + money(r.valueP75) + ', quantile fits, conformally widened)' +
      '<br>EV = ' + money(r.valueIfLaunched) + ' &times; ' + pct(r.odds) + ' odds = <b>' + money(r.expectedValue) + '</b>' +
      '<br>ticket ' + money(r.ticketUsd) + ' = ' + (sharePpm >= 100 ? (sharePpm / 10000).toFixed(2) + '%' : sharePpm.toFixed(1) + ' ppm') +
      ' of TVL; 5%-of-supply pro-rata scenario at P50 &asymp; ' + money(scenario) + ' before odds (' +
      esc(r.viability) + ')';
  }

  function renderDetail(slug) {
    var r = bySlug[slug];
    if (!r) { state.detail = null; renderBoard(); return; }
    var catStat = D.categoryStats.filter(function (c) { return c.category === r.category; })[0];
    var medEv = median(rows.map(function (x) { return x.expectedValue; }));
    var medOdds = median(rows.map(function (x) { return x.odds; }));
    var peers = rows.filter(function (x) { return x.category === r.category && x.slug !== r.slug; }).slice(0, 5);
    var change = r.change7d == null ? 'unreported' : (r.change7d >= 0 ? '+' : '') + r.change7d.toFixed(1) + '% in 7 days';

    var drivers =
      '<li><strong>Expected value ' + money(r.expectedValue) + '</strong> = ' + money(r.valueIfLaunched) +
      ' if launched &times; ' + pct(r.odds) + ' launch odds. Board median EV is ' + money(medEv) + '.</li>' +
      '<li><strong>Size:</strong> ' + money(r.tvl) + ' TVL' + (r.watchlist ? ', above the ' + money(D.meta.floorUsd) + ' watchlist floor' : ', below the watchlist floor, so this is an early find') +
      '. The size curve prices that scale before any peer adjustment.</li>' +
      '<li><strong>Odds vs peers:</strong> ' + pct(r.odds) + ' against a ' + pct(D.oddsModel.baseRate) +
      ' base rate and ' + pct(medOdds) + ' board median' +
      (catStat ? '; ' + pct(catStat.tokenRate) + ' of ' + catStat.universe + ' ' + esc(r.category) + ' protocols in the universe already record a token' : '') + '.</li>' +
      '<li><strong>Track record:</strong> ' + (r.listedAt ? 'tracked since ' + r.listedAt + ' (' + r.ageYears.toFixed(1) + ' years)' : 'listing date unrecorded') +
      ' with no token recorded; ' + change + '.</li>' +
      '<li><strong>Footprint:</strong> ' + r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's') +
      ' (' + esc(r.chains.slice(0, 6).join(', ')) + (r.chains.length > 6 ? ', and more' : '') + ').</li>';

    var peerRows = peers.map(function (p) {
      return '<div class="peer-row"><span>#' + p.rank + ' <a href="#detail=' + encodeURIComponent(p.slug) + '">' +
        esc(p.name) + '</a></span><span class="ev2">' + money(p.expectedValue) + ' EV &middot; ' + pct(p.odds) + '</span></div>';
    }).join('') || '<div class="peer-row"><span>No other ranked protocol in this category.</span></div>';

    document.getElementById('view').innerHTML =
      '<div class="detail"><a class="back" href="#">&larr; Back to the board</a>' +
      '<div class="detail-head"><div><h2>#' + r.rank + ' ' + esc(r.name) +
      (r.watchlist ? '<span class="badge">WATCHLIST</span>' : '') + '</h2>' +
      '<div class="sub">' + esc(r.category) + ' &middot; records no token in DefiLlama&rsquo;s record &middot; ' +
      esc(r.chains.join(', ') || 'chain unlisted') + '</div></div>' +
      '<div class="detail-ev"><div class="v">' + money(r.expectedValue) + '</div>' +
      '<div class="k">expected value</div></div></div>' +

      '<div class="stat-grid">' +
      stat(money(r.valueIfLaunched), 'Value if launched') +
      stat(pct(r.odds), 'Launch odds') +
      stat(money(r.tvl), 'TVL') +
      stat(r.change7d == null ? 'n/a' : (r.change7d >= 0 ? '+' : '') + r.change7d.toFixed(1) + '%', 'TVL change 7d') +
      stat(r.ageYears == null ? 'n/a' : r.ageYears.toFixed(1) + ' years', 'Tracked, no token') +
      stat(String(r.chains.length), 'Chains') +
      '</div>' +

      '<div class="panel" style="margin-top:11px"><h3>Traceable math — every number from the snapshot</h3>' +
      '<div class="math">' + traceMath(r) + '</div></div>' +

      '<div class="detail-cols">' +
      '<div class="panel"><h3>Farm plan — concrete steps, costed</h3><ol class="farm">' +
      r.farmSteps.map(function (step) { return '<li>' + esc(step) + '</li>'; }).join('') +
      '</ol></div>' +
      '<div><div class="panel"><h3>Why this rank</h3><ul class="drivers">' + drivers + '</ul></div>' +
      '<div class="panel" style="margin-top:14px"><h3>Same-category peers on the board</h3>' + peerRows + '</div></div>' +
      '</div></div>';

    function stat(value, label) {
      return '<div class="stat"><div class="v">' + value + '</div><div class="k">' + label + '</div></div>';
    }
  }

  // ------------------------------------------------------------ methodology
  function renderPortfolio() {
    document.getElementById('portfolio').innerHTML =
      '<h3>Sample portfolio across the top 40 — how the board becomes positions</h3><div class="pgrid">' +
      D.portfolio.map(function (b) {
        return '<div class="pbucket"><span class="pw">' + b.weightPct + '%</span><span class="pb">' + esc(b.bucket) +
          '</span><div class="pr">' + esc(b.rule) + '. On a $10k bankroll that is ' + money(b.weightPct * 100) +
          ' in this bucket.</div><div class="pn">' + b.names.map(esc).join(' &middot; ') + '</div></div>';
      }).join('') + '</div>';
  }

  function renderMethod() {
    var v = D.valueModel, o = D.oddsModel;
    document.getElementById('method').innerHTML =
      '<h3>Methodology, integrity and honest limits</h3>' +
      '<p><strong>Universe.</strong> All ' + D.meta.totalProtocols + ' snapshot protocols are accounted for in the funnel above. ' +
      'Ranked rows record no token and are not wrapped, staked, bridged or versioned products of one that trades; ' +
      'the ' + D.meta.watchlistCount + '-protocol watchlist (TVL at or above ' + money(D.meta.floorUsd) + ') is covered in full, ' +
      'and the board extends below the floor because early finds are the point of a radar.</p>' +
      '<p><strong>Value model.</strong> Huber two-knot spline in log10(TVL) + chain term + shrunk category adjustment, fit on ' +
      v.trainCount + ' target-matched protocols (record a token, mcap &ge; $1M, board-eligible). A residual audit of v1 showed the ' +
      'worst errors were non-comparable rows (bridges, CEX, versioned deployments, sub-$1M caps); they are excluded and counted, ' +
      'and the full-universe error is published beside the matched one (CV &times;' + v.fullCvMedianFoldError.toFixed(2) +
      ' vs &times;' + v.cvMedianFoldError.toFixed(2) + '). Implied values are order-of-magnitude claims for ranking, not price targets. ' +
      'P25-P75 whiskers are quantile fits widened out of fold to ' + pct(v.whiskerCoverage) + ' measured coverage.</p>' +
      '<p><strong>Odds model.</strong> L2 logistic regression over ' + o.universeCount + ' protocols (wrapped/staked/bridged ' +
      'categories and exchange products excluded). Features: size, age splines, version-marker flag, multi-scale peer token rates ' +
      '(k=10/25/40/80, chain-Jaccard variant), chain-matrix SVD. Category rate encodings and growth transforms were tested and ' +
      'dropped on held-out evidence (terms strip). Repeated stratified 5-fold CV: AUC ' + o.cvAuc.toFixed(3) + ', Brier ' +
      o.cvBrier.toFixed(3) + ' (' + pct(o.brierSkill) + ' skill vs base rate), ECE ' + pct(o.cvEce, 1) + '. All encodings, peer ' +
      'rates and SVD components are refit inside each fold — no leakage.</p>' +
      '<p><strong>Right-censoring.</strong> The label is "records a token in this snapshot", so a young protocol that will launch ' +
      'next year counts as a negative today. Odds are therefore a cross-sectional peer rate used as a 12-month launch proxy; ' +
      'they understate young, fast-growing protocols and overstate old ones that never launched. Farm-plan urgency and ' +
      'kill-switches are written with that bias in mind.</p>' +
      '<p><strong>Language.</strong> A ranked protocol <strong>records no token</strong> in DefiLlama&rsquo;s record; ' +
      'the snapshot is not proof that none exists. Implied values are this radar&rsquo;s own claim. ' +
      'Farm plans assume one wallet doing real usage; the 5%-of-supply figure is a labelled scenario, never an invented ' +
      'campaign or points multiplier. Nothing here is financial advice.</p>';
  }

  // ------------------------------------------------------------ boot
  function render() {
    parseHash();
    document.getElementById('charts').style.display = state.detail ? 'none' : '';
    if (state.detail) renderDetail(state.detail);
    else renderBoard();
  }
  renderMeta();
  renderCoverage();
  renderEvidence();
  renderTerms();
  renderCharts();
  renderPortfolio();
  renderMethod();
  render();
  window.addEventListener('hashchange', render);
})();
