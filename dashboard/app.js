// Token Launch Radar dashboard. Data is embedded by main.ts into data.js
// (window.BOARD) so the page renders from file:// with no network at all.
(function () {
  "use strict";

  var board = window.BOARD || { rows: [], stats: {}, method: "" };
  var rows = board.rows || [];

  var els = {
    statStrip: document.getElementById("statStrip"),
    search: document.getElementById("search"),
    category: document.getElementById("categoryFilter"),
    chain: document.getElementById("chainFilter"),
    tvl: document.getElementById("tvlFilter"),
    sort: document.getElementById("sortSelect"),
    count: document.getElementById("resultCount"),
    body: document.getElementById("boardBody"),
    empty: document.getElementById("emptyState"),
    detail: document.getElementById("detailContent"),
    method: document.getElementById("methodNote"),
  };

  function fmtUsd(n) {
    if (n === null || n === undefined) return "—";
    if (Math.abs(n) >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
    if (Math.abs(n) >= 1e6) return "$" + (n / 1e6).toFixed(1) + "M";
    if (Math.abs(n) >= 1e3) return "$" + (n / 1e3).toFixed(0) + "K";
    return "$" + Math.round(n);
  }

  function esc(s) {
    return String(s === null || s === undefined ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // ---- header stats -------------------------------------------------------
  var stats = board.stats || {};
  var top = rows[0];
  els.statStrip.innerHTML = [
    [String(rows.length), "tokenless protocols ranked"],
    [fmtUsd(stats.totalImpliedFdvUsd || 0), "combined implied FDV"],
    [top ? esc(top.name) : "—", top ? "leads at " + fmtUsd(top.impliedFdvUsd) : "no leader"],
    [String(stats.snapshotSize || 0), "protocols in snapshot"],
  ]
    .map(function (pair) {
      return '<div class="stat"><b>' + pair[0] + "</b><span>" + esc(pair[1]) + "</span></div>";
    })
    .join("");
  els.method.textContent = board.method || "";

  // ---- filter options -----------------------------------------------------
  function fillSelect(select, values, allLabel) {
    select.innerHTML =
      '<option value="">' + esc(allLabel) + "</option>" +
      values
        .map(function (v) {
          return '<option value="' + esc(v) + '">' + esc(v) + "</option>";
        })
        .join("");
  }
  var categories = Array.from(new Set(rows.map(function (r) { return r.category; }))).sort();
  var chains = Array.from(
    new Set(rows.flatMap(function (r) { return r.chains || []; })),
  ).sort();
  fillSelect(els.category, categories, "All categories");
  fillSelect(els.chain, chains, "All chains");

  // ---- board rendering ----------------------------------------------------
  var selectedSlug = rows.length ? rows[0].slug : null;

  function currentRows() {
    var q = els.search.value.trim().toLowerCase();
    var cat = els.category.value;
    var chain = els.chain.value;
    var minTvl = Number(els.tvl.value) || 0;
    var out = rows.filter(function (r) {
      if (cat && r.category !== cat) return false;
      if (chain && (r.chains || []).indexOf(chain) === -1) return false;
      if (r.tvlUsd < minTvl) return false;
      if (q) {
        var hay = (r.name + " " + r.category + " " + (r.chains || []).join(" ")).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
    var key = els.sort.value;
    var by = {
      rank: function (a, b) { return a.rank - b.rank; },
      fdv: function (a, b) { return b.impliedFdvUsd - a.impliedFdvUsd; },
      tvl: function (a, b) { return b.tvlUsd - a.tvlUsd; },
      fees: function (a, b) { return (b.fees30dUsd || 0) - (a.fees30dUsd || 0); },
      airdrop: function (a, b) { return b.impliedAirdropUsd - a.impliedAirdropUsd; },
    }[key];
    return out.sort(by);
  }

  function renderBoard() {
    var list = currentRows();
    els.count.textContent =
      "Showing " + list.length + " of " + rows.length + " protocols" +
      (board.generatedAt ? " · generated " + board.generatedAt.slice(0, 10) : "");
    els.empty.hidden = list.length > 0;
    els.body.innerHTML = list
      .map(function (r) {
        var sub = (r.chains || []).slice(0, 3).join(", ") +
          ((r.chains || []).length > 3 ? " +" + (r.chains.length - 3) : "");
        return (
          '<tr data-slug="' + esc(r.slug) + '"' +
          (r.rank <= 3 ? ' class="top3' + (r.slug === selectedSlug ? " selected" : "") + '"' :
            r.slug === selectedSlug ? ' class="selected"' : "") + ">" +
          '<td class="num rank">' + r.rank + "</td>" +
          '<td><span class="proto-name">' + esc(r.name) + '</span>' +
          (sub ? '<div class="proto-sub">' + esc(sub) + "</div>" : "") + "</td>" +
          '<td><span class="chip">' + esc(r.category) + "</span></td>" +
          '<td class="num">' + fmtUsd(r.tvlUsd) + "</td>" +
          '<td class="num"><strong>' + fmtUsd(r.impliedFdvUsd) + "</strong></td>" +
          '<td class="num">' + fmtUsd(r.impliedAirdropUsd) + "</td>" +
          '<td><div class="scorebar" title="Score ' + r.score + '"><i style="width:' +
          Math.max(2, Math.min(100, r.score)) + '%"></i></div></td>' +
          "</tr>"
        );
      })
      .join("");
    Array.prototype.forEach.call(els.body.querySelectorAll("tr"), function (tr) {
      tr.addEventListener("click", function () {
        selectedSlug = tr.getAttribute("data-slug");
        renderBoard();
        renderDetail();
      });
    });
  }

  // ---- detail panel -------------------------------------------------------
  function renderDetail() {
    var r = rows.find(function (x) { return x.slug === selectedSlug; }) || rows[0];
    if (!r) {
      els.detail.innerHTML = "<p>No protocol selected.</p>";
      return;
    }
    var v = r.valuation || {};
    var cells = [
      [fmtUsd(r.impliedFdvUsd), "implied launch FDV"],
      [fmtUsd(r.impliedAirdropUsd), "airdrop pool est. (8%)"],
      [fmtUsd(r.tvlUsd), "TVL today"],
      [fmtUsd(r.fees30dUsd), "fees, 30d"],
      [String(r.score), "radar score"],
      ['<span class="conf-' + esc(r.confidence) + '">' + esc(r.confidence) + "</span>", "confidence"],
    ];
    els.detail.innerHTML =
      '<p class="eyebrow">#' + r.rank + " · " + esc(r.category) + "</p>" +
      "<h2>" + esc(r.name) + "</h2>" +
      (r.description ? '<p class="detail-meta">' + esc(r.description) + "</p>" : "") +
      '<div class="chain-chips">' +
      (r.chains || []).map(function (c) { return '<span class="chip">' + esc(c) + "</span>"; }).join("") +
      "</div>" +
      '<div class="detail-grid">' +
      cells.map(function (c) {
        return '<div class="cell"><b>' + c[0] + "</b><span>" + esc(c[1]) + "</span></div>";
      }).join("") +
      "</div>" +
      (r.signals && r.signals.length
        ? "<h3>Why it ranks here</h3><ul class=\"signal-list\">" +
          r.signals.map(function (s) { return "<li>" + esc(s) + "</li>"; }).join("") +
          "</ul>"
        : "") +
      "<h3>How the number is built</h3>" +
      '<p class="valuation-note">Base ' + fmtUsd(v.baseUsd) +
      " from a " + v.tvlMultiple + "× TVL multiple" +
      (v.feeMultiple ? " blended with " + v.feeMultiple + "× annualised fees" : " (no fee data in snapshot)") +
      ", × " + v.momentumFactor + " momentum, × " + v.breadthFactor +
      " chain breadth, × " + v.ageFactor + " tokenless-age factor.</p>" +
      "<h3>Farm plan</h3><ol class=\"farm-list\">" +
      (r.farmPlan || []).map(function (s) { return "<li>" + esc(s) + "</li>"; }).join("") +
      "</ol>" +
      (r.url
        ? '<p><a class="official-link" href="' + esc(r.url) + '" target="_blank" rel="noopener noreferrer">Official site ↗</a></p>'
        : "");
  }

  ["input", "change"].forEach(function (evt) {
    els.search.addEventListener(evt, renderBoard);
    els.category.addEventListener(evt, renderBoard);
    els.chain.addEventListener(evt, renderBoard);
    els.tvl.addEventListener(evt, renderBoard);
    els.sort.addEventListener(evt, renderBoard);
  });

  renderBoard();
  renderDetail();
})();
