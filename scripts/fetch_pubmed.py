#!/usr/bin/env python3
"""
Fetch neuroscience literature-trend data from PubMed (NCBI E-utilities) and
write a JSON dataset consumed by the static website in this repo.

The script only requests *counts* (retmax=0) from esearch, so it never
downloads article bodies. It stays polite to NCBI:
  - <= 3 requests / second without an API key (10/s with one)
  - identifies itself via `tool` and `email` params
  - retries with backoff on transient failures / HTTP 429

Usage:
    python3 scripts/fetch_pubmed.py --email you@example.com
    python3 scripts/fetch_pubmed.py --email you@example.com --api-key KEY \
        --year-start 2015 --year-end 2024 --out data/publications.json

Re-run any time to refresh the data the site displays.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from urllib.error import HTTPError, URLError

ESEARCH = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi"

# ---------------------------------------------------------------------------
# Tracked journals: display name -> PubMed [Journal] query fragment.
# 15 of the most reputable general-biology / neuroscience venues.
# ---------------------------------------------------------------------------
JOURNALS = [
    ("Nature", "Nature[Journal]"),
    ("Science", "Science[Journal]"),
    ("Cell", "Cell[Journal]"),
    ("Nature Neuroscience", "Nature neuroscience[Journal]"),
    ("Neuron", "Neuron[Journal]"),
    ("Nature Medicine", "Nature medicine[Journal]"),
    ("Cell Reports", "Cell reports[Journal]"),
    ("PNAS", "pnas[Journal]"),
    ("The Lancet Neurology", "The Lancet. Neurology[Journal]"),
    ("Brain", "Brain[Journal]"),
    ("Journal of Neuroscience", "The Journal of neuroscience[Journal]"),
    ("Nature Reviews Neuroscience", "Nature reviews. Neuroscience[Journal]"),
    ("eLife", "eLife[Journal]"),
    ("Nature Communications", "Nature communications[Journal]"),
    ("Molecular Psychiatry", "Molecular psychiatry[Journal]"),
]

# ---------------------------------------------------------------------------
# Tracked terms per category: display label -> Title/Abstract query fragment.
# ---------------------------------------------------------------------------
TERMS = {
    "keywords": [
        ("Optogenetics", '("optogenetics"[tiab] OR "optogenetic"[tiab])'),
        ("Single-cell sequencing",
         '("single-cell RNA"[tiab] OR "scRNA-seq"[tiab] OR "single cell sequencing"[tiab])'),
        ("Connectomics", '("connectome"[tiab] OR "connectomics"[tiab])'),
        ("Synaptic plasticity", '"synaptic plasticity"[tiab]'),
        ("Neuroinflammation", '("neuroinflammation"[tiab] OR "neuroinflammatory"[tiab])'),
        ("CRISPR", '"CRISPR"[tiab]'),
        ("Organoids", '("organoid"[tiab] OR "organoids"[tiab])'),
        ("Machine learning", '("machine learning"[tiab] OR "deep learning"[tiab])'),
        ("Functional MRI",
         '("fMRI"[tiab] OR "functional MRI"[tiab] OR "functional magnetic resonance"[tiab])'),
        ("Gut-brain axis", '("gut-brain"[tiab] OR "gut microbiome"[tiab])'),
        ("Biomarkers", '("biomarker"[tiab] OR "biomarkers"[tiab])'),
        ("Neural circuits", '("neural circuit"[tiab] OR "neural circuits"[tiab])'),
    ],
    "diseases": [
        ("Alzheimer's disease", '"Alzheimer"[tiab]'),
        ("Parkinson's disease", '"Parkinson"[tiab]'),
        ("Epilepsy", '("epilepsy"[tiab] OR "seizure"[tiab])'),
        ("Multiple sclerosis", '"multiple sclerosis"[tiab]'),
        ("Depression", '("major depressive"[tiab] OR "depression"[tiab])'),
        ("Schizophrenia", '"schizophrenia"[tiab]'),
        ("Autism", '("autism"[tiab] OR "autistic"[tiab])'),
        ("Stroke", '"stroke"[tiab]'),
        ("Glioma / Glioblastoma", '("glioblastoma"[tiab] OR "glioma"[tiab])'),
        ("ALS", '"amyotrophic lateral sclerosis"[tiab]'),
    ],
    "therapeutics": [
        ("Gene therapy", '"gene therapy"[tiab]'),
        ("Deep brain stimulation", '"deep brain stimulation"[tiab]'),
        ("Monoclonal antibody", '("monoclonal antibody"[tiab] OR "monoclonal antibodies"[tiab])'),
        ("Psychedelics", '("psychedelic"[tiab] OR "psilocybin"[tiab] OR "ketamine"[tiab])'),
        ("Stem cell therapy", '("stem cell therapy"[tiab] OR "stem cells"[tiab])'),
        ("Small molecule", '"small molecule"[tiab]'),
        ("RNA therapeutics",
         '("antisense oligonucleotide"[tiab] OR "RNA therapeutic"[tiab] OR "siRNA"[tiab])'),
        ("Immunotherapy", '"immunotherapy"[tiab]'),
        ("Vaccine", '("vaccine"[tiab] OR "vaccination"[tiab])'),
    ],
    "topics": [
        ("Neurodegeneration", '("neurodegeneration"[tiab] OR "neurodegenerative"[tiab])'),
        ("Neurodevelopment", '("neurodevelopment"[tiab] OR "neurodevelopmental"[tiab])'),
        ("Cognition & behavior",
         '("cognition"[tiab] OR "behaviour"[tiab] OR "behavior"[tiab] OR "memory"[tiab])'),
        ("Sensory systems", '("auditory"[tiab] OR "visual cortex"[tiab] OR "sensory"[tiab])'),
        ("Molecular neuroscience", '("gene expression"[tiab] OR "transcriptomics"[tiab])'),
        ("Brain-computer interface",
         '("brain-computer interface"[tiab] OR "neural prosthesis"[tiab])'),
    ],
}


class NCBIClient:
    def __init__(self, email: str, api_key: str | None, verbose: bool = True):
        self.email = email
        self.api_key = api_key
        self.verbose = verbose
        # Rate limit: 10/s with key, 3/s without. Leave a margin.
        self.delay = 0.11 if api_key else 0.34
        self.requests = 0

    def count(self, term: str) -> int:
        params = {
            "db": "pubmed",
            "term": term,
            "retmode": "json",
            "retmax": "0",
            "tool": "neuro-lit-trends",
            "email": self.email,
        }
        if self.api_key:
            params["api_key"] = self.api_key
        url = ESEARCH + "?" + urllib.parse.urlencode(params)

        backoff = 1.0
        for attempt in range(6):
            try:
                time.sleep(self.delay)
                req = urllib.request.Request(url, headers={"User-Agent": "neuro-lit-trends/1.0"})
                with urllib.request.urlopen(req, timeout=30) as resp:
                    data = json.load(resp)
                self.requests += 1
                return int(data["esearchresult"]["count"])
            except (HTTPError, URLError, KeyError, ValueError, TimeoutError) as exc:
                if self.verbose:
                    print(f"    retry ({attempt+1}/6) after error: {exc}", file=sys.stderr)
                time.sleep(backoff)
                backoff = min(backoff * 2, 20)
        raise RuntimeError(f"giving up on query: {term}")


def year_range_fragment(year: int) -> str:
    return f'"{year}"[pdat]'


def main() -> int:
    ap = argparse.ArgumentParser(description="Fetch PubMed neuroscience trend counts.")
    ap.add_argument("--email", default=os.environ.get("NCBI_EMAIL", "anonymous@example.com"),
                    help="Contact email sent to NCBI (etiquette).")
    ap.add_argument("--api-key", default=os.environ.get("NCBI_API_KEY"),
                    help="Optional NCBI API key (raises rate limit to 10/s).")
    ap.add_argument("--year-start", type=int, default=2015)
    ap.add_argument("--year-end", type=int, default=2024)
    ap.add_argument("--out", default=os.path.join("data", "publications.json"))
    args = ap.parse_args()

    years = list(range(args.year_start, args.year_end + 1))
    client = NCBIClient(args.email, args.api_key)

    total_reqs = (
        len(JOURNALS) * len(years)                                   # journal totals
        + len(JOURNALS) * sum(len(v) for v in TERMS.values())        # term x journal
        + len(years) * sum(len(v) for v in TERMS.values())           # term trends
    )
    print(f"Planned esearch requests: ~{total_reqs} "
          f"(≈{total_reqs * client.delay / 60:.1f} min at current rate)\n")

    # --- 1. Journal x year publication totals ------------------------------
    totals: dict[str, dict[str, int]] = {}
    print("[1/3] Journal publication volume by year …")
    for jname, jq in JOURNALS:
        totals[jname] = {}
        for y in years:
            c = client.count(f"{jq} AND {year_range_fragment(y)}")
            totals[jname][str(y)] = c
        print(f"    {jname:<28} {sum(totals[jname].values()):>7} papers "
              f"({args.year_start}-{args.year_end})")

    all_journals_or = "(" + " OR ".join(jq for _, jq in JOURNALS) + ")"

    # --- 2. Term totals per journal (whole period) -------------------------
    terms_by_journal: dict[str, dict[str, dict[str, int]]] = {}
    period = f'("{args.year_start}"[pdat] : "{args.year_end}"[pdat])'
    print("\n[2/3] Term frequency per journal …")
    for cat, items in TERMS.items():
        terms_by_journal[cat] = {}
        for label, tq in items:
            terms_by_journal[cat][label] = {}
            for jname, jq in JOURNALS:
                c = client.count(f"{jq} AND {tq} AND {period}")
                terms_by_journal[cat][label][jname] = c
            tot = sum(terms_by_journal[cat][label].values())
            print(f"    {cat:<12} {label:<26} {tot:>6}")

    # --- 3. Term trends over time (across all tracked journals) ------------
    term_trends: dict[str, dict[str, dict[str, int]]] = {}
    print("\n[3/3] Term trends over time (all tracked journals) …")
    for cat, items in TERMS.items():
        term_trends[cat] = {}
        for label, tq in items:
            term_trends[cat][label] = {}
            for y in years:
                c = client.count(f"{all_journals_or} AND {tq} AND {year_range_fragment(y)}")
                term_trends[cat][label][str(y)] = c
        print(f"    {cat} done")

    dataset = {
        "meta": {
            "generated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
            "source": "PubMed / NCBI E-utilities",
            "yearStart": args.year_start,
            "yearEnd": args.year_end,
            "note": ("Counts are PubMed Title/Abstract matches per journal per year. "
                     "A paper may match several terms. Recent years may still be "
                     "accruing indexed records."),
            "requests": client.requests,
        },
        "journals": [n for n, _ in JOURNALS],
        "years": years,
        "categoryLabels": {
            "keywords": "Keywords & Methods",
            "diseases": "Diseases & Disorders",
            "therapeutics": "Therapeutics & Interventions",
            "topics": "Research Topics",
        },
        "categories": {cat: [lbl for lbl, _ in items] for cat, items in TERMS.items()},
        "totals": totals,
        "termsByJournal": terms_by_journal,
        "termTrends": term_trends,
    }

    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(dataset, fh, indent=2)
    print(f"\nWrote {args.out}  ({client.requests} requests used)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
