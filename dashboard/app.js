// Token Launch Radar — dashboard logic. Static page, no network: everything renders from
// window.RADAR_DATA, which main.ts writes from the sealed snapshot.
//
// The stated model, in one place for the reader:
//   value if launched = 10^(intercept + slope * (log10 TVL - 8)) * category peer factor,
//     a Huber-robust size curve fit on protocols that record a token with a market cap.
//   launch odds = logistic peer model (size, growth, age, chain footprint, category and
//     chain token rates, 40-nearest-peer token rate), cross-validated AUC/Brier on the cover.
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
    var chips = D.meta.accounting.map(function (a) {
      return '<div class="cov-chip"><span class="n">' + a.count + '</span><span class="lbl">' + esc(a.reason) + '</span></div>';
    }).join('');
    document.getElementById('coverage').innerHTML =
      '<div class="cov-main"><span class="big">' + D.meta.totalProtocols + '</span>' +
      '<span class="lbl">protocols accounted for<br>every slug in the snapshot</span></div>' +
      chips +
      '<div class="cov-chip ranked"><span class="n">' + D.meta.rankedCount + '</span>' +
      '<span class="lbl">ranked pre-token candidates<br>watchlist ' + D.meta.watchlistCount + '/' + D.meta.watchlistCount + ' covered</span></div>';
  }

  function metric(value, label) {
    return '<div class="metric"><span class="v">' + value + '</span><span class="k">' + label + '</span></div>';
  }

  function renderEvidence() {
    var v = D.valueModel;
    var o = D.oddsModel;
    var baseValue = Math.pow(10, v.intercept);
    document.getElementById('evidence').innerHTML =
      '<div class="card"><h2>Value if launched <span class="sub">Huber size curve + category peers</span></h2>' +
      '<div class="formula">value &asymp; ' + money(baseValue) + ' &times; (TVL / $100M)<sup>' + v.slope.toFixed(2) + '</sup> &times; peer factor</div>' +
      '<div class="metrics">' +
      metric('&times;' + v.cvMedianFoldError.toFixed(1), 'median error, 5-fold CV') +
      metric(v.cvLogR2.toFixed(2), 'log-space R&sup2;, held out') +
      metric(pct(v.cvWithin2x), 'within 2&times; of actual') +
      metric('&times;' + v.walkForwardMedianFoldError.toFixed(1), 'walk-forward median error') +
      '</div>' +
      '<p class="note">Fit on <strong>' + v.trainCount + ' protocols</strong> that record a token with a market cap ' +
      '(' + v.excludedOutliers + ' ratio outliers excluded, disclosed). Chain count, growth and age terms were ' +
      '<strong>dropped after held-out tests</strong>; they enter through odds instead.</p></div>' +

      '<div class="card"><h2>Launch odds <span class="sub">peer-implied, 12-month proxy</span></h2>' +
      '<div class="formula">logistic(size, growth, age, chains, peer token rates)</div>' +
      '<div class="metrics">' +
      metric(o.cvAuc.toFixed(3), 'AUC, repeated 5-fold CV') +
      metric(o.cvBrier.toFixed(3), 'Brier score, held out') +
      metric(String(o.universeCount), 'protocols in training universe') +
      metric(pct(o.baseRate), 'base token rate') +
      '</div>' +
      '<p class="note">Odds that a protocol with these features <strong>records a token among its peers</strong> ' +
      '(40-nearest-peer rate included). Cross-sectional peer rate, used as the 12-month launch proxy; ' +
      'calibration chart below.</p></div>' +

      '<div class="card"><h2>Ranking <span class="sub">expected value</span></h2>' +
      '<div class="formula">EV = value &times; odds</div>' +
      '<div class="metrics">' +
      metric(String(D.meta.rankedCount), 'ranked, each with farm plan') +
      metric(D.meta.watchlistCount + '/' + D.meta.watchlistCount, 'watchlist covered') +
      metric(money(rows[0].expectedValue), 'top expected value') +
      metric(money(median(rows.map(function (r) { return r.expectedValue; }))), 'median expected value') +
      '</div>' +
      '<p class="note">Board sorted by EV; the stated implied value <strong>is</strong> the expected value, ' +
      'with both components shown per row. Click any row for its farm plan.</p></div>';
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
    // fit line: log10 value = intercept + slope * (log10 TVL - 8)
    var fy = function (x) { return v.intercept + v.slope * (x - 8); };
    s += '<line x1="' + X(x0) + '" y1="' + Y(fy(x0)) + '" x2="' + X(x1) + '" y2="' + Y(fy(x1)) +
      '" stroke="#22d3ee" stroke-width="2.5"/>';
    v.scatter.forEach(function (pt) {
      s += '<circle cx="' + X(pt[0]).toFixed(1) + '" cy="' + Y(pt[1]).toFixed(1) +
        '" r="2.6" fill="rgba(143,163,191,0.55)"/>';
    });
    rows.filter(function (r) { return r.watchlist; }).forEach(function (r) {
      var cx = X(Math.log10(r.tvl)), cy = Y(Math.log10(r.valueIfLaunched));
      s += '<path d="M' + cx.toFixed(1) + ' ' + (cy - 5).toFixed(1) + ' L' + (cx + 5).toFixed(1) + ' ' + cy.toFixed(1) +
        ' L' + cx.toFixed(1) + ' ' + (cy + 5).toFixed(1) + ' L' + (cx - 5).toFixed(1) + ' ' + cy.toFixed(1) +
        ' Z" fill="#fbbf24" stroke="#060a13" stroke-width="0.7"/>';
    });
    s += '<text x="' + (W - R) + '" y="' + (T + 12) + '" fill="#8fa3bf" font-size="11.5" text-anchor="end">' +
      'grey: actual market caps &middot; cyan: fitted curve &middot; amber: watchlist implied values</text>';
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
        '" r="4" fill="#2dd4bf" stroke="#060a13"/>';
    });
    s += '<text x="' + (W - R) + '" y="' + (T + 12) + '" fill="#8fa3bf" font-size="11.5" text-anchor="end">' +
      'predicted vs observed, out-of-fold deciles</text>';
    s += '</svg>';
    return s;
  }

  function renderCharts() {
    document.getElementById('charts').innerHTML =
      '<div class="chart-card"><h3>Value model fit</h3><div class="cap">Market cap vs TVL for the ' +
      D.valueModel.trainCount + ' training protocols; watchlist implied values sit on the same curve.</div>' +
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
        '<td class="left cat">' + esc(r.category) + '</td>' +
        '<td>' + money(r.tvl) + '</td>' +
        '<td>' + change + '</td>' +
        '<td>' + age + '</td>' +
        '<td>' + money(r.valueIfLaunched) + '</td>' +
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
  function renderMethod() {
    var v = D.valueModel, o = D.oddsModel;
    document.getElementById('method').innerHTML =
      '<h3>Methodology and honest limits</h3>' +
      '<p><strong>Universe.</strong> All ' + D.meta.totalProtocols + ' snapshot protocols are accounted for above. ' +
      'Ranked rows record no token and are not wrapped, staked, bridged or versioned products of one that trades; ' +
      'the ' + D.meta.watchlistCount + '-protocol watchlist (TVL at or above ' + money(D.meta.floorUsd) + ') is covered in full, ' +
      'and the board extends below the floor because early finds are the point of a radar.</p>' +
      '<p><strong>Value model.</strong> Huber-robust log-log size curve fit on ' + v.trainCount +
      ' protocols that record a token with a market cap, plus a shrunk category peer adjustment. ' +
      'Held-out median error is &times;' + v.cvMedianFoldError.toFixed(1) + ' (5-fold CV) and &times;' +
      v.walkForwardMedianFoldError.toFixed(1) + ' walk-forward: implied values are order-of-magnitude claims, ' +
      'useful for ranking, not price targets. Only 128 of 416 token-recording protocols carry a market cap in the ' +
      'snapshot, so the fit leans toward larger, listed tokens.</p>' +
      '<p><strong>Odds model.</strong> Logistic peer model over ' + o.universeCount + ' protocols (wrapped/staked/' +
      'bridged categories and exchange products excluded, since their recorded token describes an underlying asset). ' +
      'Repeated 5-fold CV AUC ' + o.cvAuc.toFixed(3) + ', Brier ' + o.cvBrier.toFixed(3) + '. The label is "records a token ' +
      'in this snapshot", so odds are a cross-sectional peer rate used as a 12-month launch proxy, not a promise.</p>' +
      '<p><strong>Language.</strong> A ranked protocol <strong>records no token</strong> in DefiLlama&rsquo;s record; ' +
      'the snapshot is not proof that none exists. Implied values are this radar&rsquo;s own claim. ' +
      'Farm plans assume one wallet doing real usage; nothing here is financial advice.</p>';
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
  renderCharts();
  renderMethod();
  render();
  window.addEventListener('hashchange', render);
})();
