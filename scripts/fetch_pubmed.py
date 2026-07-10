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

Sections produced:
  * totals          — journal x year publication volume
  * termsByJournal  — keyword/disease/therapeutic/topic counts per journal
  * termTrends      — those terms over time (all tracked journals)
  * geography       — output by country (affiliation field), journal-filterable
  * institutions    — leading research groups: location, volume, field, impact
  * pipeline        — drug-discovery stage classification (in silico ... trials)
  * journalMeta     — approximate Journal Impact Factor per journal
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
# Tracked journals: display name -> PubMed [Journal] query fragment, plus an
# approximate recent Journal Impact Factor (Clarivate JCR, ~2023). Impact
# factors are static, editorial-quality estimates for ranking only — update
# them here as new JCR releases land.
# ---------------------------------------------------------------------------
JOURNALS = [
    # name, [Journal] query, approx impact factor
    ("Nature", "Nature[Journal]", 50.5),
    ("Science", "Science[Journal]", 44.7),
    ("Cell", "Cell[Journal]", 45.5),
    ("Nature Neuroscience", "Nature neuroscience[Journal]", 21.2),
    ("Neuron", "Neuron[Journal]", 16.2),
    ("Nature Medicine", "Nature medicine[Journal]", 58.7),
    ("Cell Reports", "Cell reports[Journal]", 7.5),
    ("PNAS", "pnas[Journal]", 9.4),
    ("The Lancet Neurology", "The Lancet. Neurology[Journal]", 46.5),
    ("Brain", "Brain[Journal]", 10.6),
    ("Journal of Neuroscience", "The Journal of neuroscience[Journal]", 4.4),
    ("Nature Reviews Neuroscience", "Nature reviews. Neuroscience[Journal]", 28.7),
    ("eLife", "eLife[Journal]", 6.4),
    ("Nature Communications", "Nature communications[Journal]", 15.7),
    ("Molecular Psychiatry", "Molecular psychiatry[Journal]", 9.6),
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

# ---------------------------------------------------------------------------
# Geography: country -> (region, affiliation [ad] query). Affiliation strings
# are messy, so a paper may match several countries; treat as indicative.
# ---------------------------------------------------------------------------
COUNTRIES = [
    ("United States", "North America", '("United States"[ad] OR "USA"[ad])'),
    ("China", "Asia", '("China"[ad] OR "P.R. China"[ad])'),
    ("United Kingdom", "Europe",
     '("United Kingdom"[ad] OR "England"[ad] OR "Scotland"[ad] OR "Wales"[ad])'),
    ("Germany", "Europe", '"Germany"[ad]'),
    ("Japan", "Asia", '"Japan"[ad]'),
    ("France", "Europe", '"France"[ad]'),
    ("Canada", "North America", '"Canada"[ad]'),
    ("Italy", "Europe", '"Italy"[ad]'),
    ("Netherlands", "Europe", '("Netherlands"[ad])'),
    ("Switzerland", "Europe", '"Switzerland"[ad]'),
    ("Australia", "Oceania", '"Australia"[ad]'),
    ("Spain", "Europe", '"Spain"[ad]'),
    ("Sweden", "Europe", '"Sweden"[ad]'),
    ("South Korea", "Asia", '("South Korea"[ad] OR "Republic of Korea"[ad])'),
    ("Israel", "Middle East", '"Israel"[ad]'),
    ("Belgium", "Europe", '"Belgium"[ad]'),
    ("Denmark", "Europe", '"Denmark"[ad]'),
    ("Austria", "Europe", '"Austria"[ad]'),
    ("India", "Asia", '"India"[ad]'),
    ("Singapore", "Asia", '"Singapore"[ad]'),
]

# ---------------------------------------------------------------------------
# Leading research groups (institutions): name -> (country, region, [ad] query).
# Queries are chosen to be specific enough to avoid obvious false matches
# (e.g. "University of Cambridge" not bare "Cambridge").
# ---------------------------------------------------------------------------
INSTITUTIONS = [
    ("Harvard University", "United States", "North America", '"Harvard"[ad]'),
    ("Stanford University", "United States", "North America", '"Stanford"[ad]'),
    ("MIT", "United States", "North America",
     '("Massachusetts Institute of Technology"[ad])'),
    ("UC San Francisco", "United States", "North America",
     '("University of California, San Francisco"[ad] OR "UCSF"[ad])'),
    ("Johns Hopkins University", "United States", "North America", '"Johns Hopkins"[ad]'),
    ("Yale University", "United States", "North America", '"Yale University"[ad]'),
    ("Columbia University", "United States", "North America", '"Columbia University"[ad]'),
    ("University of Pennsylvania", "United States", "North America",
     '("University of Pennsylvania"[ad] OR "Perelman School"[ad])'),
    ("NIH", "United States", "North America", '"National Institutes of Health"[ad]'),
    ("Broad Institute", "United States", "North America", '"Broad Institute"[ad]'),
    ("University of Oxford", "United Kingdom", "Europe", '"University of Oxford"[ad]'),
    ("University of Cambridge", "United Kingdom", "Europe", '"University of Cambridge"[ad]'),
    ("University College London", "United Kingdom", "Europe",
     '("University College London"[ad])'),
    ("Karolinska Institute", "Sweden", "Europe", '"Karolinska"[ad]'),
    ("Max Planck Society", "Germany", "Europe", '"Max Planck"[ad]'),
    ("ETH Zurich", "Switzerland", "Europe",
     '("ETH Zurich"[ad] OR "Swiss Federal Institute of Technology"[ad])'),
    ("University of Toronto", "Canada", "North America", '"University of Toronto"[ad]'),
    ("University of Tokyo", "Japan", "Asia", '"University of Tokyo"[ad]'),
    ("Tsinghua University", "China", "Asia", '"Tsinghua"[ad]'),
    ("Peking University", "China", "Asia", '"Peking University"[ad]'),
]

# Field-of-research buckets used to profile each institution. Kept specific and
# comparable in breadth so one generic bucket doesn't dominate every group.
FIELDS = [
    ("Neurodegeneration",
     '("neurodegeneration"[tiab] OR "neurodegenerative"[tiab] OR "Alzheimer"[tiab] OR "Parkinson"[tiab])'),
    ("Psychiatry & mental health",
     '("depression"[tiab] OR "schizophrenia"[tiab] OR "psychiatric"[tiab] OR "bipolar"[tiab] OR "anxiety"[tiab])'),
    ("Neuro-oncology",
     '("glioma"[tiab] OR "glioblastoma"[tiab] OR "brain tumor"[tiab] OR "brain tumour"[tiab])'),
    ("Genomics & omics",
     '("genomics"[tiab] OR "transcriptomic"[tiab] OR "single-cell RNA"[tiab] OR "proteomics"[tiab] OR "epigenomic"[tiab])'),
    ("Circuits & systems",
     '("neural circuit"[tiab] OR "optogenetic"[tiab] OR "electrophysiology"[tiab] OR "connectome"[tiab])'),
    ("Drug discovery & therapeutics",
     '("drug discovery"[tiab] OR "clinical trial"[tiab] OR "therapeutic target"[tiab] '
     'OR "small molecule"[tiab] OR "gene therapy"[tiab] OR "immunotherapy"[tiab])'),
]

# Drug-discovery / research pipeline stages. A paper can span several stages;
# reported as a share of stage-tagged papers.
PIPELINE = [
    ("In silico",
     '("in silico"[tiab] OR "computational model"[tiab] OR "molecular docking"[tiab] '
     'OR "molecular dynamics simulation"[tiab] OR "computational modeling"[tiab])'),
    ("In vitro",
     '("in vitro"[tiab] OR "cell culture"[tiab] OR "cell line"[tiab] OR "organoid"[tiab] '
     'OR "primary neurons"[tiab])'),
    ("Animal models",
     '("in vivo"[tiab] OR "mouse"[tiab] OR "mice"[tiab] OR "rat"[tiab] OR "zebrafish"[tiab] '
     'OR "Drosophila"[tiab] OR "animal model"[tiab] OR "non-human primate"[tiab])'),
    ("Clinical trials",
     '("clinical trial"[Publication Type] OR "randomized controlled trial"[Publication Type] '
     'OR "randomised controlled trial"[tiab] OR "phase II"[tiab] OR "phase III"[tiab])'),
]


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


def ydat(year: int) -> str:
    return f'"{year}"[pdat]'


def period_frag(y0: int, y1: int) -> str:
    return f'("{y0}"[pdat] : "{y1}"[pdat])'


def all_journals_or() -> str:
    return "(" + " OR ".join(jq for _, jq, _ in JOURNALS) + ")"


# ---- section fetchers -----------------------------------------------------
def fetch_totals(client, years):
    print("[1/6] Journal publication volume by year …")
    totals = {}
    for jname, jq, _ in JOURNALS:
        totals[jname] = {str(y): client.count(f"{jq} AND {ydat(y)}") for y in years}
        print(f"    {jname:<28} {sum(totals[jname].values()):>7} papers")
    return totals


def fetch_terms(client, y0, y1):
    print("\n[2/6] Term frequency per journal …")
    period = period_frag(y0, y1)
    out = {}
    for cat, items in TERMS.items():
        out[cat] = {}
        for label, tq in items:
            out[cat][label] = {j: client.count(f"{jq} AND {tq} AND {period}")
                               for j, jq, _ in JOURNALS}
        print(f"    {cat} done")
    return out


def fetch_trends(client, years):
    print("\n[3/6] Term trends over time …")
    allj = all_journals_or()
    out = {}
    for cat, items in TERMS.items():
        out[cat] = {}
        for label, tq in items:
            out[cat][label] = {str(y): client.count(f"{allj} AND {tq} AND {ydat(y)}")
                               for y in years}
        print(f"    {cat} done")
    return out


def fetch_geography(client, y0, y1):
    """Output by country, broken down per journal so the site can filter."""
    print("\n[4/6] Geography (author affiliations) …")
    period = period_frag(y0, y1)
    by_country_journal = {}
    for cname, _region, cq in COUNTRIES:
        by_country_journal[cname] = {
            j: client.count(f"{jq} AND {cq} AND {period}") for j, jq, _ in JOURNALS
        }
        print(f"    {cname:<18} {sum(by_country_journal[cname].values()):>6}")
    return {
        "countries": [c for c, _, _ in COUNTRIES],
        "regions": {c: r for c, r, _ in COUNTRIES},
        "byCountryJournal": by_country_journal,
    }


def fetch_institutions(client, y0, y1, if_by_name):
    """Leading research groups: volume, weighted impact factor, field profile."""
    print("\n[5/6] Leading research groups …")
    period = period_frag(y0, y1)
    out = []
    for name, country, region, iq in INSTITUTIONS:
        # counts per journal -> total + volume-weighted impact factor
        jcounts = {j: client.count(f"{jq} AND {iq} AND {period}") for j, jq, _ in JOURNALS}
        total = sum(jcounts.values())
        weighted_if = (
            round(sum(jcounts[j] * if_by_name[j] for j in jcounts) / total, 1)
            if total else 0.0
        )
        # field profile
        fields = {flabel: client.count(f"{all_journals_or()} AND {iq} AND {fq} AND {period}")
                  for flabel, fq in FIELDS}
        dominant = max(fields, key=fields.get) if total else "—"
        out.append({
            "name": name, "country": country, "region": region,
            "total": total, "impactFactor": weighted_if,
            "fields": fields, "dominantField": dominant,
        })
        print(f"    {name:<26} {total:>5} papers  IF≈{weighted_if}  ({dominant})")
    out.sort(key=lambda r: r["total"], reverse=True)
    return out


def fetch_pipeline(client, years, y0, y1):
    """Drug-discovery stage classification, per journal and over time."""
    print("\n[6/6] Drug-discovery pipeline stages …")
    period = period_frag(y0, y1)
    allj = all_journals_or()
    by_journal, trend = {}, {}
    for slabel, sq in PIPELINE:
        by_journal[slabel] = {j: client.count(f"{jq} AND {sq} AND {period}")
                              for j, jq, _ in JOURNALS}
        trend[slabel] = {str(y): client.count(f"{allj} AND {sq} AND {ydat(y)}") for y in years}
        print(f"    {slabel:<16} {sum(by_journal[slabel].values()):>6}")
    return {
        "stages": [s for s, _ in PIPELINE],
        "byJournal": by_journal,
        "trend": trend,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Fetch PubMed neuroscience trend counts.")
    ap.add_argument("--email", default=os.environ.get("NCBI_EMAIL", "anonymous@example.com"))
    ap.add_argument("--api-key", default=os.environ.get("NCBI_API_KEY"))
    ap.add_argument("--year-start", type=int, default=2015)
    ap.add_argument("--year-end", type=int, default=2024)
    ap.add_argument("--out", default=os.path.join("data", "publications.json"))
    args = ap.parse_args()

    years = list(range(args.year_start, args.year_end + 1))
    y0, y1 = args.year_start, args.year_end
    client = NCBIClient(args.email, args.api_key)
    if_by_name = {n: v for n, _, v in JOURNALS}

    totals = fetch_totals(client, years)
    terms_by_journal = fetch_terms(client, y0, y1)
    term_trends = fetch_trends(client, years)
    geography = fetch_geography(client, y0, y1)
    institutions = fetch_institutions(client, y0, y1, if_by_name)
    pipeline = fetch_pipeline(client, years, y0, y1)

    dataset = {
        "meta": {
            "generated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
            "source": "PubMed / NCBI E-utilities",
            "yearStart": y0, "yearEnd": y1,
            "note": ("Counts are PubMed Title/Abstract or affiliation matches per journal "
                     "per year. A paper may match several terms/countries/stages. Impact "
                     "factors are approximate JCR estimates for ranking only."),
            "requests": client.requests,
        },
        "journals": [n for n, _, _ in JOURNALS],
        "years": years,
        "categoryLabels": {
            "keywords": "Keywords & Methods",
            "diseases": "Diseases & Disorders",
            "therapeutics": "Therapeutics & Interventions",
            "topics": "Research Topics",
        },
        "categories": {cat: [lbl for lbl, _ in items] for cat, items in TERMS.items()},
        # Raw PubMed query fragments so the website can compose identical live
        # searches in the browser (papers browser feature).
        "queries": {
            "journals": {n: jq for n, jq, _ in JOURNALS},
            "terms": {cat: {lbl: tq for lbl, tq in items} for cat, items in TERMS.items()},
            "pipeline": {s: sq for s, sq in PIPELINE},
            "countries": {c: cq for c, _r, cq in COUNTRIES},
            "institutions": {n: iq for n, _c, _r, iq in INSTITUTIONS},
        },
        "journalMeta": {n: {"impactFactor": v} for n, _, v in JOURNALS},
        "totals": totals,
        "termsByJournal": terms_by_journal,
        "termTrends": term_trends,
        "geography": geography,
        "institutions": institutions,
        "pipeline": pipeline,
    }

    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(dataset, fh, indent=2)
    print(f"\nWrote {args.out}  ({client.requests} requests used)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
