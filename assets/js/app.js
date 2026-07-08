/* NeuroTrends — neuroscience literature dashboard
   Reads data/publications.json (built by scripts/fetch_pubmed.py) and renders
   interactive charts with Chart.js. No build step; works on GitHub Pages. */
(function () {
  "use strict";

  const ALL = "__ALL__";
  const PALETTE = ["#7c6cff", "#22d3ee", "#f472b6", "#34d399", "#fbbf24",
    "#60a5fa", "#f87171", "#a78bfa", "#2dd4bf", "#fb923c", "#e879f9", "#4ade80"];

  const state = { data: null, journal: ALL, category: "keywords" };
  const charts = {};

  // ---- helpers ------------------------------------------------------------
  const $ = (sel) => document.querySelector(sel);
  const fmt = (n) => n.toLocaleString("en-US");

  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }
  function themeColors() {
    return {
      text: cssVar("--text") || "#e8ecf7",
      muted: cssVar("--muted") || "#97a1c4",
      grid: (cssVar("--border") || "rgba(255,255,255,0.09)"),
    };
  }

  function sumValues(obj) {
    return Object.values(obj).reduce((a, b) => a + b, 0);
  }

  // Total publications per year for the current journal selection.
  function volumeSeries() {
    const { data, journal } = state;
    return data.years.map((y) => {
      if (journal === ALL) {
        return data.journals.reduce((acc, j) => acc + (data.totals[j][String(y)] || 0), 0);
      }
      return data.totals[journal][String(y)] || 0;
    });
  }

  // Term counts for a category under the current journal selection.
  function termCounts(category) {
    const { data, journal } = state;
    const cat = data.termsByJournal[category];
    const out = data.categories[category].map((label) => {
      const perJournal = cat[label];
      const value = journal === ALL ? sumValues(perJournal) : (perJournal[journal] || 0);
      return { label, value };
    });
    out.sort((a, b) => b.value - a.value);
    return out;
  }

  // ---- chart builders -----------------------------------------------------
  function baseOptions(extra) {
    const c = themeColors();
    return Object.assign({
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { labels: { color: c.muted, boxWidth: 12, usePointStyle: true, font: { size: 11 } } },
        tooltip: {
          backgroundColor: "rgba(15,21,48,0.95)", borderColor: c.grid, borderWidth: 1,
          titleColor: "#fff", bodyColor: "#dfe4f5", padding: 10, cornerRadius: 8,
        },
      },
      scales: {
        x: { ticks: { color: c.muted, font: { size: 11 } }, grid: { color: c.grid } },
        y: { ticks: { color: c.muted, font: { size: 11 } }, grid: { color: c.grid }, beginAtZero: true },
      },
    }, extra || {});
  }

  function renderVolume() {
    const ctx = $("#volumeChart");
    const series = volumeSeries();
    const label = state.journal === ALL ? "All journals" : state.journal;
    const grad = ctx.getContext("2d").createLinearGradient(0, 0, 0, 300);
    grad.addColorStop(0, "rgba(124,108,255,0.35)");
    grad.addColorStop(1, "rgba(124,108,255,0.0)");

    const cfg = {
      type: "line",
      data: {
        labels: state.data.years,
        datasets: [{
          label, data: series, borderColor: "#7c6cff", backgroundColor: grad,
          fill: true, tension: 0.35, borderWidth: 2.5, pointRadius: 3,
          pointBackgroundColor: "#7c6cff", pointHoverRadius: 6,
        }],
      },
      options: baseOptions(),
    };
    upsert("volume", ctx, cfg);
    $("#volumeSub").textContent = `Indexed articles per year · ${label}`;
  }

  function renderJournals() {
    const ctx = $("#journalChart");
    const { data } = state;
    const rows = data.journals.map((j) => ({ j, total: sumValues(data.totals[j]) }))
      .sort((a, b) => b.total - a.total);
    const colors = rows.map((r) =>
      state.journal !== ALL && r.j === state.journal ? "#22d3ee" : "#7c6cff");
    const cfg = {
      type: "bar",
      data: {
        labels: rows.map((r) => r.j),
        datasets: [{ label: "Articles", data: rows.map((r) => r.total), backgroundColor: colors, borderRadius: 6 }],
      },
      options: baseOptions({
        indexAxis: "y",
        plugins: { legend: { display: false }, tooltip: baseOptions().plugins.tooltip },
        onClick: (_e, els) => {
          if (!els.length) return;
          const clicked = rows[els[0].index].j;
          state.journal = state.journal === clicked ? ALL : clicked;
          $("#journalSelect").value = state.journal;
          renderAll();
        },
      }),
    };
    upsert("journals", ctx, cfg);
  }

  function renderTerms() {
    const ctx = $("#termChart");
    const rows = termCounts(state.category);
    const cfg = {
      type: "bar",
      data: {
        labels: rows.map((r) => r.label),
        datasets: [{
          label: "Mentions", data: rows.map((r) => r.value),
          backgroundColor: rows.map((_, i) => PALETTE[i % PALETTE.length]), borderRadius: 6,
        }],
      },
      options: baseOptions({
        indexAxis: "y",
        plugins: { legend: { display: false }, tooltip: baseOptions().plugins.tooltip },
      }),
    };
    upsert("terms", ctx, cfg);
    const jlabel = state.journal === ALL ? "all journals" : state.journal;
    $("#categorySub").textContent =
      `${state.data.categoryLabels[state.category]} — Title/Abstract mentions in ${jlabel}`;
  }

  function renderShare() {
    const ctx = $("#shareChart");
    const rows = termCounts(state.category).slice(0, 8);
    const cfg = {
      type: "doughnut",
      data: {
        labels: rows.map((r) => r.label),
        datasets: [{
          data: rows.map((r) => r.value),
          backgroundColor: rows.map((_, i) => PALETTE[i % PALETTE.length]),
          borderColor: cssVar("--card-solid") || "#141b38", borderWidth: 2,
        }],
      },
      options: baseOptions({
        cutout: "58%",
        scales: {},
        plugins: {
          legend: { position: "right", labels: { color: themeColors().muted, boxWidth: 10, usePointStyle: true, font: { size: 10 } } },
          tooltip: baseOptions().plugins.tooltip,
        },
      }),
    };
    upsert("share", ctx, cfg);
  }

  function renderTrends() {
    const ctx = $("#trendChart");
    const { data, category } = state;
    const trends = data.termTrends[category];
    // Show the terms with the highest total volume for a readable chart.
    const ranked = Object.keys(trends)
      .map((k) => ({ k, total: sumValues(trends[k]) }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 6);
    const datasets = ranked.map((r, i) => ({
      label: r.k,
      data: data.years.map((y) => trends[r.k][String(y)] || 0),
      borderColor: PALETTE[i % PALETTE.length],
      backgroundColor: PALETTE[i % PALETTE.length],
      tension: 0.32, borderWidth: 2, pointRadius: 2, pointHoverRadius: 5, fill: false,
    }));
    const cfg = {
      type: "line",
      data: { labels: data.years, datasets },
      options: baseOptions(),
    };
    upsert("trends", ctx, cfg);
    $("#trendSub").textContent =
      `${data.categoryLabels[category]} — mentions per year across all ${data.journals.length} tracked journals`;
  }

  function upsert(key, ctx, cfg) {
    if (charts[key]) charts[key].destroy();
    charts[key] = new Chart(ctx, cfg);
  }

  // ---- stat cards ---------------------------------------------------------
  function renderStats() {
    const { data, journal } = state;
    const series = volumeSeries();
    const total = series.reduce((a, b) => a + b, 0);
    const peakIdx = series.indexOf(Math.max(...series));
    const peakYear = data.years[peakIdx];

    // most active journal (only meaningful for ALL; else show selected)
    let topJournal, topJournalVal;
    if (journal === ALL) {
      const ranked = data.journals.map((j) => ({ j, t: sumValues(data.totals[j]) }))
        .sort((a, b) => b.t - a.t)[0];
      topJournal = ranked.j; topJournalVal = ranked.t;
    } else {
      topJournal = journal; topJournalVal = total;
    }

    const topKeyword = termCounts("keywords")[0];
    const topDisease = termCounts("diseases")[0];

    const cards = [
      { cls: "", label: "Articles indexed", value: fmt(total), foot: `${data.years[0]}–${data.years[data.years.length - 1]}` },
      { cls: "a2", label: journal === ALL ? "Most active journal" : "Journal", value: topJournal, valueSm: true, foot: `${fmt(topJournalVal)} articles` },
      { cls: "a3", label: "Top keyword", value: topKeyword.label, valueSm: true, foot: `${fmt(topKeyword.value)} mentions` },
      { cls: "a4", label: "Top disease focus", value: topDisease.label, valueSm: true, foot: `${fmt(topDisease.value)} mentions` },
    ];
    $("#statCards").innerHTML = cards.map((c) => `
      <div class="stat ${c.cls}">
        <div class="label">${c.label}</div>
        <div class="value ${c.valueSm ? "sm" : ""}">${c.value}</div>
        <div class="foot">${c.foot}</div>
      </div>`).join("");
  }

  // ---- orchestration ------------------------------------------------------
  function renderAll() {
    renderStats();
    renderVolume();
    renderJournals();
    renderTerms();
    renderShare();
    renderTrends();
  }

  function buildControls() {
    const { data } = state;
    const sel = $("#journalSelect");
    data.journals.slice().sort().forEach((j) => {
      const opt = document.createElement("option");
      opt.value = j; opt.textContent = j; sel.appendChild(opt);
    });
    sel.addEventListener("change", () => { state.journal = sel.value; renderAll(); });

    const tabs = $("#categoryTabs");
    Object.keys(data.categories).forEach((cat, i) => {
      const b = document.createElement("button");
      b.className = "tab" + (i === 0 ? " active" : "");
      b.textContent = data.categoryLabels[cat];
      b.setAttribute("role", "tab");
      b.addEventListener("click", () => {
        state.category = cat;
        tabs.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
        b.classList.add("active");
        renderTerms(); renderShare(); renderTrends(); renderStats();
      });
      tabs.appendChild(b);
    });

    $("#periodLabel").textContent = `${data.years[0]}–${data.years[data.years.length - 1]}`;
    const genDate = data.meta.generated ? data.meta.generated.slice(0, 10) : "—";
    $("#sourceNote").innerHTML = `Source: <strong>${data.meta.source}</strong><br>Updated ${genDate} · ${fmt(data.meta.requests || 0)} PubMed queries`;
  }

  function setupTheme() {
    const saved = localStorage.getItem("neurotrends-theme");
    if (saved) document.documentElement.setAttribute("data-theme", saved);
    $("#themeToggle").addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
      if (cur === "light") document.documentElement.setAttribute("data-theme", "light");
      else document.documentElement.removeAttribute("data-theme");
      localStorage.setItem("neurotrends-theme", cur);
      if (state.data) renderAll();
    });
  }

  function showError(msg) {
    $("#app").innerHTML = `<div class="app-msg"><h2>Couldn't load data</h2><p>${msg}</p>
      <p class="muted">Run <code>python3 scripts/fetch_pubmed.py --email you@example.com</code> to generate <code>data/publications.json</code>.</p></div>`;
  }

  function boot() {
    setupTheme();
    fetch("data/publications.json", { cache: "no-cache" })
      .then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then((data) => {
        state.data = data;
        state.category = Object.keys(data.categories)[0];
        document.getElementById("app").setAttribute("aria-busy", "false");
        buildControls();
        renderAll();
      })
      .catch((err) => showError(err.message));
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
