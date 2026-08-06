/* NeuroTrends — neuroscience literature dashboard
   Reads data/publications.json (built by scripts/fetch_pubmed.py) and renders
   interactive charts with Chart.js. No build step; works on GitHub Pages. */
(function () {
  "use strict";

  const ALL = "__ALL__";
  const PALETTE = ["#7c6cff", "#22d3ee", "#f472b6", "#34d399", "#fbbf24",
    "#60a5fa", "#f87171", "#a78bfa", "#2dd4bf", "#fb923c", "#e879f9", "#4ade80"];
  const REGION_COLORS = {
    "North America": "#7c6cff",
    "Europe": "#22d3ee",
    "Asia": "#f472b6",
    "Oceania": "#34d399",
    "Middle East": "#fbbf24",
    "South America": "#fb923c",
    "Africa": "#f87171",
  };
  const regionColor = (r) => REGION_COLORS[r] || "#94a3b8";

  const state = {
    data: null, journal: ALL, category: "keywords",
    journalSort: "output", groupsView: "geo", instSort: "total",
  };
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

  function impactOf(journal) {
    return (state.data.journalMeta && state.data.journalMeta[journal])
      ? state.data.journalMeta[journal].impactFactor : 0;
  }

  function renderJournals() {
    const ctx = $("#journalChart");
    const { data } = state;
    const rows = data.journals.map((j) => ({ j, total: sumValues(data.totals[j]), impact: impactOf(j) }));
    rows.sort((a, b) => state.journalSort === "impact" ? b.impact - a.impact : b.total - a.total);
    const colors = rows.map((r) =>
      state.journal !== ALL && r.j === state.journal ? "#22d3ee" : "#7c6cff");
    const tt = baseOptions().plugins.tooltip;
    const cfg = {
      type: "bar",
      data: {
        labels: rows.map((r) => r.j),
        datasets: [{ label: "Articles", data: rows.map((r) => r.total), backgroundColor: colors, borderRadius: 6 }],
      },
      options: baseOptions({
        indexAxis: "y",
        plugins: {
          legend: { display: false },
          tooltip: Object.assign({}, tt, {
            callbacks: {
              afterLabel: (c) => `Impact factor ≈ ${rows[c.dataIndex].impact}`,
            },
          }),
        },
        onClick: (_e, els) => {
          if (!els.length) return;
          const clicked = rows[els[0].index].j;
          state.journal = state.journal === clicked ? ALL : clicked;
          $("#journalSelect").value = state.journal;
          renderAll();
          schedulePaperSearch();
        },
      }),
    };
    upsert("journals", ctx, cfg);
  }

  function renderImpact() {
    const ctx = $("#impactChart");
    const { data } = state;
    const points = data.journals.map((j, i) => {
      const total = sumValues(data.totals[j]);
      return {
        x: total, y: impactOf(j), r: 6 + Math.sqrt(total) / 22,
        label: j, color: PALETTE[i % PALETTE.length],
        selected: state.journal === j,
      };
    });
    const tt = baseOptions().plugins.tooltip;
    const cfg = {
      type: "bubble",
      data: {
        datasets: [{
          data: points,
          backgroundColor: points.map((p) => p.selected ? "#22d3ee" : p.color + "cc"),
          borderColor: points.map((p) => p.selected ? "#22d3ee" : p.color),
          borderWidth: points.map((p) => p.selected ? 3 : 1),
        }],
      },
      options: baseOptions({
        plugins: {
          legend: { display: false },
          tooltip: Object.assign({}, tt, {
            callbacks: {
              label: (c) => {
                const p = c.raw;
                return `${p.label}: ${fmt(p.x)} articles · IF ≈ ${p.y}`;
              },
            },
          }),
        },
        scales: {
          x: {
            title: { display: true, text: "Total articles (2015–2024)", color: themeColors().muted },
            ticks: { color: themeColors().muted, font: { size: 11 } }, grid: { color: themeColors().grid }, beginAtZero: true,
          },
          y: {
            title: { display: true, text: "Impact factor (approx.)", color: themeColors().muted },
            ticks: { color: themeColors().muted, font: { size: 11 } }, grid: { color: themeColors().grid }, beginAtZero: true,
          },
        },
      }),
    };
    upsert("impact", ctx, cfg);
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
        onClick: (_e, els) => {
          if (!els.length) return;
          drillToPapers(state.category, rows[els[0].index].label);
        },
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

  // ---- geography & institutions ------------------------------------------
  function countryValue(country) {
    const cj = state.data.geography.byCountryJournal[country];
    return state.journal === ALL ? sumValues(cj) : (cj[state.journal] || 0);
  }

  function renderGeography() {
    const ctx = $("#geoChart");
    const { data } = state;
    const geo = data.geography;
    const rows = geo.countries.map((c) => ({ c, region: geo.regions[c], value: countryValue(c) }))
      .filter((r) => r.value > 0)
      .sort((a, b) => b.value - a.value);
    const tt = baseOptions().plugins.tooltip;
    const cfg = {
      type: "bar",
      data: {
        labels: rows.map((r) => r.c),
        datasets: [{
          label: "Articles", data: rows.map((r) => r.value),
          backgroundColor: rows.map((r) => regionColor(r.region)), borderRadius: 6,
        }],
      },
      options: baseOptions({
        indexAxis: "y",
        plugins: {
          legend: { display: false },
          tooltip: Object.assign({}, tt, {
            callbacks: { afterLabel: (c) => rows[c.dataIndex].region },
          }),
        },
      }),
    };
    upsert("geo", ctx, cfg);

    const jlabel = state.journal === ALL ? "all 15 journals" : state.journal;
    $("#groupsSub").textContent =
      `Author affiliations across ${jlabel} — contributions by country and institution`;

    // region legend (shared markup for both views)
    const present = [...new Set(rows.map((r) => r.region))];
    const legendHtml = present.map((r) =>
      `<span><i class="dot" style="background:${regionColor(r)}"></i>${r}</span>`).join("");
    $("#regionLegend").innerHTML = legendHtml;
    $("#regionLegend2").innerHTML = legendHtml;
  }

  function renderInstitutions() {
    const { data } = state;
    const rows = data.institutions.slice().sort((a, b) =>
      state.instSort === "impactFactor" ? b.impactFactor - a.impactFactor : b.total - a.total);
    const body = rows.map((r, i) => `
      <tr>
        <td class="rank">${i + 1}</td>
        <td class="inst-name">${r.name}</td>
        <td><span class="loc"><i class="dot" style="background:${regionColor(r.region)}"></i>${r.country}</span></td>
        <td class="num">${fmt(r.total)}</td>
        <td class="num"><span class="if-badge">${r.impactFactor}</span></td>
        <td><span class="field-tag">${r.dominantField}</span></td>
      </tr>`).join("");
    $("#instTable").querySelector("tbody").innerHTML = body;
  }

  function renderPipeline() {
    const { data, journal } = state;
    const pipe = data.pipeline;
    const shares = pipe.stages.map((s) => {
      const bj = pipe.byJournal[s];
      return journal === ALL ? sumValues(bj) : (bj[journal] || 0);
    });
    const stageColors = ["#a78bfa", "#22d3ee", "#fbbf24", "#f472b6"];
    const tt = baseOptions().plugins.tooltip;

    upsert("pipeline", $("#pipelineChart"), {
      type: "doughnut",
      data: {
        labels: pipe.stages,
        datasets: [{
          data: shares, backgroundColor: stageColors,
          borderColor: cssVar("--card-solid") || "#141b38", borderWidth: 2,
        }],
      },
      options: baseOptions({
        cutout: "56%", scales: {},
        plugins: {
          legend: { position: "right", labels: { color: themeColors().muted, boxWidth: 12, usePointStyle: true, font: { size: 11 } } },
          tooltip: Object.assign({}, tt, {
            callbacks: {
              label: (c) => {
                const total = shares.reduce((a, b) => a + b, 0) || 1;
                return `${c.label}: ${fmt(c.raw)} (${Math.round(c.raw / total * 100)}%)`;
              },
            },
          }),
        },
      }),
    });

    // stage trends over time (all journals)
    const datasets = pipe.stages.map((s, i) => ({
      label: s,
      data: data.years.map((y) => pipe.trend[s][String(y)] || 0),
      borderColor: stageColors[i], backgroundColor: stageColors[i],
      tension: 0.32, borderWidth: 2, pointRadius: 2, pointHoverRadius: 5, fill: false,
    }));
    upsert("pipelineTrend", $("#pipelineTrendChart"), {
      type: "line",
      data: { labels: data.years, datasets },
      options: baseOptions(),
    });

    const jlabel = journal === ALL ? "all tracked journals" : journal;
    $("#pipelineSub").textContent =
      `Stage of the discovery path across ${jlabel} · trend line shows all 15 journals over time`;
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
    renderImpact();
    renderTerms();
    renderShare();
    renderTrends();
    renderGeography();
    renderInstitutions();
    renderPipeline();
  }

  function buildControls() {
    const { data } = state;
    const sel = $("#journalSelect");
    data.journals.slice().sort().forEach((j) => {
      const opt = document.createElement("option");
      opt.value = j; opt.textContent = j; sel.appendChild(opt);
    });
    sel.addEventListener("change", () => { state.journal = sel.value; renderAll(); schedulePaperSearch(); });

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

    // segmented toggles
    segGroup("#journalSort", "sort", (v) => { state.journalSort = v; renderJournals(); });
    segGroup("#instSort", "sort", (v) => { state.instSort = v; renderInstitutions(); });
    segGroup("#groupsView", "view", (v) => {
      state.groupsView = v;
      $("#geoView").hidden = v !== "geo";
      $("#instView").hidden = v !== "inst";
      if (v === "geo") renderGeography(); else renderInstitutions();
    });

    $("#periodLabel").textContent = `${data.years[0]}–${data.years[data.years.length - 1]}`;
    const genDate = data.meta.generated ? data.meta.generated.slice(0, 10) : "—";
    $("#sourceNote").innerHTML = `Source: <strong>${data.meta.source}</strong><br>Updated ${genDate} · ${fmt(data.meta.requests || 0)} PubMed queries`;
  }

  // ---- live papers browser (PubMed E-utilities from the browser) ----------
  const EUTILS = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils";
  let paperAbort = null;
  let paperDebounce = null;

  function allJournalsQuery() {
    const jq = state.data.queries.journals;
    return "(" + Object.values(jq).join(" OR ") + ")";
  }

  function composePaperQuery() {
    const { data, journal } = state;
    const parts = [journal === ALL ? allJournalsQuery() : data.queries.journals[journal]];
    const termVal = $("#paperTerm").value;   // "category|label"
    if (termVal) {
      const [cat, label] = termVal.split("|");
      if (data.queries.terms[cat] && data.queries.terms[cat][label]) {
        parts.push(data.queries.terms[cat][label]);
      }
    }
    const stageVal = $("#paperStage").value;  // stage label
    if (stageVal && data.queries.pipeline[stageVal]) parts.push(data.queries.pipeline[stageVal]);
    const countryVal = $("#paperCountry").value;
    if (countryVal && data.queries.countries[countryVal]) parts.push(data.queries.countries[countryVal]);
    const instVal = $("#paperInstitution").value;
    if (instVal && data.queries.institutions[instVal]) parts.push(data.queries.institutions[instVal]);
    const y0 = data.years[0], y1 = data.years[data.years.length - 1];
    parts.push(`("${y0}"[pdat] : "${y1}"[pdat])`);
    return parts.join(" AND ");
  }

  function schedulePaperSearch() {
    clearTimeout(paperDebounce);
    paperDebounce = setTimeout(runPaperSearch, 250);
  }

  // Shared PubMed fetch → render pipeline used by both the browser and the assistant.
  async function executeSearch(query, sort, statusEl, resultsEl, signal) {
    statusEl.innerHTML = `<span class="spinner sm"></span> Searching PubMed…`;
    resultsEl.innerHTML = "";
    const s = sort === "relevance" ? "relevance" : "date";
    const esUrl = `${EUTILS}/esearch.fcgi?db=pubmed&retmode=json&retmax=20&sort=${s}`
      + `&term=${encodeURIComponent(query)}&tool=neuro-lit-trends&email=anonymous@example.com`;
    const es = await fetch(esUrl, { signal }).then((r) => r.json());
    const ids = (es.esearchresult && es.esearchresult.idlist) || [];
    const total = es.esearchresult ? Number(es.esearchresult.count) : 0;
    if (!ids.length) {
      statusEl.textContent = "No papers matched.";
      return 0;
    }
    const efUrl = `${EUTILS}/efetch.fcgi?db=pubmed&retmode=xml&id=${ids.join(",")}`
      + `&tool=neuro-lit-trends&email=anonymous@example.com`;
    const xml = await fetch(efUrl, { signal }).then((r) => r.text());
    const papers = parseArticles(xml);
    statusEl.innerHTML = `<strong>${fmt(total)}</strong> papers match — showing the ${papers.length} most ${s === "date" ? "recent" : "relevant"}.`;
    renderPaperCards(papers, resultsEl);
    return total;
  }

  async function runPaperSearch() {
    const jlabel = state.journal === ALL ? "all 15 journals" : state.journal;
    const termTxt = $("#paperTerm").selectedOptions[0].textContent;
    const stageTxt = $("#paperStage").value ? ` · ${$("#paperStage").value}` : "";
    const locBits = [$("#paperCountry").value, $("#paperInstitution").value].filter(Boolean);
    const locTxt = locBits.length ? ` · ${locBits.join(" · ")}` : "";
    $("#paperScope").innerHTML = `Showing <strong>${jlabel}</strong> · ${termTxt}${stageTxt}${locTxt}`;

    if (paperAbort) paperAbort.abort();
    paperAbort = new AbortController();
    try {
      await executeSearch(composePaperQuery(), $("#paperSort").value,
        $("#paperStatus"), $("#paperResults"), paperAbort.signal);
    } catch (err) {
      if (err.name === "AbortError") return;
      $("#paperStatus").innerHTML = `Couldn't reach PubMed (${err.message}). Please retry in a moment.`;
    }
  }

  function textOf(node) { return node ? (node.textContent || "").trim() : ""; }

  function parseArticles(xmlText) {
    const doc = new DOMParser().parseFromString(xmlText, "application/xml");
    const out = [];
    doc.querySelectorAll("PubmedArticle").forEach((art) => {
      const pmid = textOf(art.querySelector("MedlineCitation > PMID"));
      const title = textOf(art.querySelector("Article > ArticleTitle")) || "(untitled)";
      const journal = textOf(art.querySelector("Journal > Title"))
        || textOf(art.querySelector("Journal ISOAbbreviation"));
      const y = textOf(art.querySelector("Article JournalIssue PubDate Year"))
        || textOf(art.querySelector("Article JournalIssue PubDate MedlineDate"));
      const m = textOf(art.querySelector("Article JournalIssue PubDate Month"));
      // DOI scoped to the article's own id list (not references)
      let doi = "";
      art.querySelectorAll("PubmedData > ArticleIdList > ArticleId").forEach((a) => {
        if (a.getAttribute("IdType") === "doi") doi = textOf(a);
      });

      const authorNodes = [...art.querySelectorAll("Article > AuthorList > Author")]
        .filter((a) => a.querySelector("LastName"));
      const authors = authorNodes.map((a) => {
        const last = textOf(a.querySelector("LastName"));
        const init = textOf(a.querySelector("Initials"));
        const affs = [...a.querySelectorAll("AffiliationInfo > Affiliation")].map(textOf);
        const affText = affs.join(" ");
        const emails = (affText.match(/[\w.+-]+@[\w-]+\.[A-Za-z][\w.-]*[A-Za-z]/g) || [])
          .map((e) => e.replace(/[.,;]+$/, ""));
        return { name: `${last} ${init}`.trim(), aff: affs[0] || "", email: emails[0] || "" };
      });

      const first = authors[0];
      const senior = authors[authors.length - 1];
      const corresponding = authors.filter((a) => a.email);
      out.push({ pmid, title, journal, year: y, month: m, doi, first, senior, corresponding, count: authors.length });
    });
    return out;
  }

  function renderPaperCards(papers, resultsEl) {
    const results = resultsEl || $("#paperResults");
    results.innerHTML = papers.map((p) => {
      const url = `https://pubmed.ncbi.nlm.nih.gov/${p.pmid}/`;
      const date = [p.month, p.year].filter(Boolean).join(" ");
      const authorLine = p.count > 1
        ? `${p.first ? p.first.name : ""} … <strong>${p.senior ? p.senior.name : ""}</strong>`
        : `<strong>${p.senior ? p.senior.name : ""}</strong>`;
      const piAff = p.senior && p.senior.aff ? `<div class="paper-aff">${p.senior.aff}</div>` : "";
      // dedupe corresponding emails
      const seen = new Set();
      const contacts = p.corresponding.filter((c) => !seen.has(c.email) && seen.add(c.email))
        .map((c) => `<a class="contact" href="mailto:${c.email}" title="Email as published on the paper">✉ ${c.name} &lt;${c.email}&gt;</a>`)
        .join("");
      const doiLink = p.doi ? ` · <a href="https://doi.org/${p.doi}" target="_blank" rel="noopener">DOI</a>` : "";
      return `
        <article class="paper">
          <a class="paper-title" href="${url}" target="_blank" rel="noopener">${p.title}</a>
          <div class="paper-meta"><span class="paper-journal">${p.journal || ""}</span>${date ? " · " + date : ""}
            · <a href="${url}" target="_blank" rel="noopener">PubMed</a>${doiLink}</div>
          <div class="paper-authors"><span class="pi-label">Lab / senior author:</span> ${authorLine} <span class="acount">(${p.count} author${p.count === 1 ? "" : "s"})</span></div>
          ${piAff}
          ${contacts ? `<div class="paper-contacts">${contacts}</div>`
            : `<div class="paper-contacts muted">No correspondence email published on this record.</div>`}
        </article>`;
    }).join("");
  }

  function drillToPapers(category, label) {
    const termSel = $("#paperTerm");
    termSel.value = `${category}|${label}`;
    if (termSel.value !== `${category}|${label}`) termSel.value = "";  // fallback
    $("#papersSection").scrollIntoView({ behavior: "smooth", block: "start" });
    runPaperSearch();
  }

  function buildPaperControls() {
    const { data } = state;
    const termSel = $("#paperTerm");
    Object.keys(data.categories).forEach((cat) => {
      const og = document.createElement("optgroup");
      og.label = data.categoryLabels[cat];
      data.categories[cat].forEach((label) => {
        const opt = document.createElement("option");
        opt.value = `${cat}|${label}`; opt.textContent = label;
        og.appendChild(opt);
      });
      termSel.appendChild(og);
    });
    const stageSel = $("#paperStage");
    data.pipeline.stages.forEach((s) => {
      const opt = document.createElement("option");
      opt.value = s; opt.textContent = s; stageSel.appendChild(opt);
    });
    const fillSelect = (sel, names) => names.slice().sort().forEach((n) => {
      const opt = document.createElement("option");
      opt.value = n; opt.textContent = n; sel.appendChild(opt);
    });
    fillSelect($("#paperCountry"), Object.keys(data.queries.countries));
    fillSelect($("#paperInstitution"), Object.keys(data.queries.institutions));

    ["#paperTerm", "#paperStage", "#paperCountry", "#paperInstitution", "#paperSort"]
      .forEach((sel) => $(sel).addEventListener("change", schedulePaperSearch));
    $("#paperSearch").addEventListener("click", runPaperSearch);
  }

  // ---- assistant-powered search (bring-your-own Anthropic key) -------------
  const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
  const KEY_STORE = "neurotrends-anthropic-key";
  const MODEL_STORE = "neurotrends-model";
  let assistantAbort = null;

  const getKey = () => localStorage.getItem(KEY_STORE) || "";
  const getModel = () => localStorage.getItem(MODEL_STORE) || "claude-opus-5";

  function assistantSystemPrompt() {
    const d = state.data;
    const cats = Object.entries(d.categories)
      .map(([c, terms]) => `- ${d.categoryLabels[c]}: ${terms.join(", ")}`).join("\n");
    return [
      "You translate a user's natural-language request into a PubMed search over a fixed set of neuroscience journals.",
      "Return ONLY a JSON object matching the provided schema. Do not add prose outside the JSON.",
      "",
      "Compose `pubmedQuery` as a PubMed Title/Abstract boolean expression using [tiab] tags, e.g.",
      '("psilocybin"[tiab] OR "psychedelic"[tiab]) AND "depression"[tiab]. Use OR for synonyms, AND to combine concepts.',
      "Do NOT put journal names, dates, or author affiliations in pubmedQuery — those are separate fields.",
      "If the request implies no specific topic, set pubmedQuery to an empty string.",
      "",
      "Set `journal`, `country`, `institution`, and `stage` ONLY to an exact value from the lists below, or \"\" if not specified.",
      "`sort`: \"date\" for recent/latest requests, otherwise \"relevance\".",
      "`answer`: one or two sentences describing what you searched for.",
      "",
      `Journals: ${d.journals.join(" | ")}`,
      `Countries: ${d.geography.countries.join(" | ")}`,
      `Institutions: ${d.institutions.map((i) => i.name).join(" | ")}`,
      `Pipeline stages: ${d.pipeline.stages.join(" | ")}`,
      "",
      "Available themes (for reference — you may also use other Title/Abstract terms):",
      cats,
    ].join("\n");
  }

  const ASSISTANT_SCHEMA = {
    type: "object",
    properties: {
      answer: { type: "string" },
      pubmedQuery: { type: "string" },
      journal: { type: "string" },
      country: { type: "string" },
      institution: { type: "string" },
      stage: { type: "string" },
      sort: { type: "string", enum: ["date", "relevance"] },
    },
    required: ["answer", "pubmedQuery", "journal", "country", "institution", "stage", "sort"],
    additionalProperties: false,
  };

  // Build a PubMed query from the assistant's structured plan, validating
  // journal/country/institution/stage against the known query fragments.
  function composeAssistantQuery(plan) {
    const { data } = state;
    const parts = [];
    const jq = data.queries.journals[plan.journal];
    parts.push(jq || "(" + Object.values(data.queries.journals).join(" OR ") + ")");
    if (plan.pubmedQuery && plan.pubmedQuery.trim()) parts.push("(" + plan.pubmedQuery.trim() + ")");
    if (plan.stage && data.queries.pipeline[plan.stage]) parts.push(data.queries.pipeline[plan.stage]);
    if (plan.country && data.queries.countries[plan.country]) parts.push(data.queries.countries[plan.country]);
    if (plan.institution && data.queries.institutions[plan.institution]) parts.push(data.queries.institutions[plan.institution]);
    const y0 = data.years[0], y1 = data.years[data.years.length - 1];
    parts.push(`("${y0}"[pdat] : "${y1}"[pdat])`);
    return parts.join(" AND ");
  }

  function toggleKeyPanel(show) {
    const panel = $("#assistantKeyPanel");
    panel.hidden = show === undefined ? !panel.hidden : !show;
  }

  async function askAssistant() {
    const status = $("#assistantStatus");
    const answerEl = $("#assistantAnswer");
    const queryEl = $("#assistantQuery");
    const prompt = $("#assistantPrompt").value.trim();
    if (!prompt) return;
    if (!getKey()) {
      toggleKeyPanel(true);
      $("#assistantKeyStatus").textContent = "Add your Anthropic API key to use the assistant.";
      return;
    }
    answerEl.hidden = true; queryEl.hidden = true; $("#assistantResults").innerHTML = "";
    status.innerHTML = `<span class="spinner sm"></span> Thinking…`;

    if (assistantAbort) assistantAbort.abort();
    assistantAbort = new AbortController();
    const signal = assistantAbort.signal;

    try {
      const res = await fetch(ANTHROPIC_URL, {
        method: "POST", signal,
        headers: {
          "content-type": "application/json",
          "x-api-key": getKey(),
          "anthropic-version": "2023-06-01",
          "anthropic-dangerous-direct-browser-access": "true",
        },
        body: JSON.stringify({
          model: getModel(),
          max_tokens: 1024,
          system: assistantSystemPrompt(),
          messages: [{ role: "user", content: prompt }],
          output_config: { format: { type: "json_schema", schema: ASSISTANT_SCHEMA } },
        }),
      });
      if (!res.ok) {
        const detail = await res.json().catch(() => ({}));
        const msg = (detail.error && detail.error.message) || `HTTP ${res.status}`;
        status.innerHTML = res.status === 401
          ? "Your API key was rejected. Check it under ⚙ API key."
          : `Assistant error: ${msg}`;
        return;
      }
      const data = await res.json();
      const textBlock = (data.content || []).find((b) => b.type === "text");
      const plan = JSON.parse(textBlock.text);

      answerEl.textContent = plan.answer || "Here's what I found:";
      answerEl.hidden = false;
      const query = composeAssistantQuery(plan);
      queryEl.textContent = "PubMed query: " + query;
      queryEl.hidden = false;
      // reflect the chosen journal in the global filter for consistency
      if (plan.journal && state.data.journals.includes(plan.journal)) {
        state.journal = plan.journal; $("#journalSelect").value = plan.journal; renderAll();
      }
      await executeSearch(query, plan.sort, status, $("#assistantResults"), signal);
    } catch (err) {
      if (err.name === "AbortError") return;
      status.innerHTML = `Something went wrong (${err.message}). Please try again.`;
    }
  }

  function buildAssistant() {
    const modelSel = $("#assistantModel");
    modelSel.value = getModel();
    $("#assistantKey").value = getKey();
    $("#assistantKeyStatus").textContent = getKey() ? "Key saved in this browser." : "No key saved yet.";

    $("#assistantKeyBtn").addEventListener("click", () => toggleKeyPanel());
    $("#assistantKeySave").addEventListener("click", () => {
      const k = $("#assistantKey").value.trim();
      if (k) localStorage.setItem(KEY_STORE, k); else localStorage.removeItem(KEY_STORE);
      localStorage.setItem(MODEL_STORE, modelSel.value);
      $("#assistantKeyStatus").textContent = k ? "Saved. Your key stays in this browser." : "Key cleared.";
      toggleKeyPanel(false);
    });
    $("#assistantKeyClear").addEventListener("click", () => {
      localStorage.removeItem(KEY_STORE); $("#assistantKey").value = "";
      $("#assistantKeyStatus").textContent = "Key cleared.";
    });
    modelSel.addEventListener("change", () => localStorage.setItem(MODEL_STORE, modelSel.value));

    $("#assistantAsk").addEventListener("click", askAssistant);
    $("#assistantPrompt").addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); askAssistant(); }
    });

    const examples = [
      "Recent clinical trials for psilocybin in depression",
      "Single-cell Alzheimer's research from Stanford",
      "Optogenetics circuit papers in Neuron",
      "Gene therapy for Parkinson's from the last decade",
    ];
    $("#assistantExamples").innerHTML = examples.map((e) => `<button class="chip">${e}</button>`).join("");
    $("#assistantExamples").querySelectorAll(".chip").forEach((c) => {
      c.addEventListener("click", () => { $("#assistantPrompt").value = c.textContent; askAssistant(); });
    });
  }

  function segGroup(sel, attr, onChange) {
    const group = $(sel);
    if (!group) return;
    group.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        group.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        onChange(btn.dataset[attr]);
      });
    });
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
        buildPaperControls();
        buildAssistant();
        renderAll();
        runPaperSearch();
      })
      .catch((err) => showError(err.message));
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
