"""Daily top 1000 articles per language, from the Wikimedia pageviews API.

One Parquet file per month (data/daily/2026-11.parquet). Only months that got new days
are rewritten, so a normal run touches one small file.
"""
import datetime as dt
import glob
import os
import time
from concurrent.futures import ThreadPoolExecutor

import pandas as pd

from .common import BACKFILL_DAYS, DATA, LANGS, REST, get, log, path, save, today_utc
from .namespaces import is_article

WORKERS = 2          # Wikimedia rate-limits busy clients, so we stay gentle
CHUNK = 120          # language-days fetched between saves
BUDGET = float(os.environ.get("PULSE_DAILY_BUDGET", 1800))   # seconds per run


def _fetch_day(lang, day):
    url = f"{REST}/top/{lang}.wikipedia/all-access/{day:%Y/%m/%d}"
    r = get(url)
    if r is None:
        return None
    arts = r.json()["items"][0]["articles"]
    return [(day, lang, a["rank"], a["article"], a["views"]) for a in arts]


def stored_days():
    """{lang: set of dates already stored}"""
    days = {lang: set() for lang in LANGS}
    files = sorted(glob.glob(os.path.join(DATA, "daily", "*.parquet")))
    if files:
        df = pd.concat([pd.read_parquet(f, columns=["date", "lang"]).drop_duplicates() for f in files])
        for lang, date in zip(df["lang"], df["date"]):
            if lang in days:
                days[lang].add(pd.Timestamp(date).date())
    return days


def _write(rows):
    """Add rows to the monthly files they belong to."""
    new = pd.DataFrame(rows, columns=["date", "lang", "rank", "title", "views"])
    new["date"] = pd.to_datetime(new["date"])
    # rank again after removing non-articles
    new = new.sort_values(["lang", "date", "views"], ascending=[True, True, False])
    new["rank"] = new.groupby(["lang", "date"]).cumcount() + 1
    for month, part in new.groupby(new["date"].dt.strftime("%Y-%m")):
        f = path("daily", f"{month}.parquet")
        if os.path.exists(f):
            old = pd.read_parquet(f)
            old["date"] = pd.to_datetime(old["date"])
            part = pd.concat([old, part]).drop_duplicates(["date", "lang", "title"], keep="last")
        part = part.sort_values(["lang", "date", "rank"]).astype({"rank": "int16", "views": "int32"})
        save(part, os.path.relpath(f, DATA))
    return len(new)


def _safe_fetch(job):
    try:
        return job, _fetch_day(*job)
    except Exception as exc:              # rate limited or server trouble: try again next run
        return job, exc


def update(ns):
    have = stored_days()
    last = today_utc() - dt.timedelta(days=1)          # yesterday is the newest day that can exist
    first = last - dt.timedelta(days=BACKFILL_DAYS - 1)
    # newest days first, so the site has recent data even while the year is still filling in
    jobs = [(lang, last - dt.timedelta(days=i)) for i in range(BACKFILL_DAYS) for lang in LANGS
            if last - dt.timedelta(days=i) not in have[lang]]
    if not jobs:
        log("daily: up to date")
        return 0
    log(f"daily: {len(jobs)} language-days to fetch")
    started, added, failed, missing = time.time(), 0, 0, 0
    for i in range(0, len(jobs), CHUNK):
        if time.time() - started > BUDGET:
            log(f"daily: time budget used, {len(jobs) - i} language-days left for the next run")
            break
        rows = []
        with ThreadPoolExecutor(max_workers=WORKERS) as pool:
            for (lang, _), got in pool.map(_safe_fetch, jobs[i:i + CHUNK]):
                if isinstance(got, Exception):
                    failed += 1
                elif got is None:
                    missing += 1
                else:
                    rows.extend(r for r in got if is_article(lang, r[3], ns))
        if rows:
            added += _write(rows)
    for f in glob.glob(os.path.join(DATA, "daily", "*.parquet")):    # older than the window
        if os.path.basename(f)[:7] < f"{first:%Y-%m}":
            os.remove(f)
    log(f"daily: +{added} rows, {missing} not published yet, {failed} failed (retried next run)")
    return added


def load(days=None):
    files = sorted(glob.glob(os.path.join(DATA, "daily", "*.parquet")))
    if days:
        cutoff = today_utc() - dt.timedelta(days=days + 1)
        files = [f for f in files if os.path.basename(f)[:7] >= f"{cutoff:%Y-%m}"]
    if not files:
        return pd.DataFrame(columns=["date", "lang", "rank", "title", "views"])
    df = pd.concat([pd.read_parquet(f) for f in files], ignore_index=True)
    df["date"] = pd.to_datetime(df["date"])
    if days:
        df = df[df["date"] >= pd.Timestamp(cutoff)]
    return df
