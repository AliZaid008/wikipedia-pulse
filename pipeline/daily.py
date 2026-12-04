"""Daily top 1000 articles per language, from the Wikimedia pageviews API.

One Parquet file per month (data/daily/2026-11.parquet). Only months that got new days
are rewritten, so a normal run touches one small file.
"""
import datetime as dt
import glob
import os
from concurrent.futures import ThreadPoolExecutor

import pandas as pd

from .common import BACKFILL_DAYS, DATA, LANGS, REST, get, log, path, today_utc
from .namespaces import is_article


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


def update(ns):
    have = stored_days()
    last = today_utc() - dt.timedelta(days=1)          # yesterday is the newest day that can exist
    first = last - dt.timedelta(days=BACKFILL_DAYS - 1)
    jobs = [(lang, first + dt.timedelta(days=i)) for lang in LANGS
            for i in range(BACKFILL_DAYS) if first + dt.timedelta(days=i) not in have[lang]]
    if not jobs:
        log("daily: up to date")
        return []
    log(f"daily: fetching {len(jobs)} language-days")
    rows, missing = [], 0
    with ThreadPoolExecutor(max_workers=6) as pool:
        for got in pool.map(lambda j: _fetch_day(*j), jobs):
            if got is None:
                missing += 1
            else:
                rows.extend(r for r in got if is_article(r[1], r[3], ns))
    if missing:
        log(f"daily: {missing} language-days not published yet")
    if not rows:
        return []
    new = pd.DataFrame(rows, columns=["date", "lang", "rank", "title", "views"])
    new["date"] = pd.to_datetime(new["date"])
    # ranks again after removing non-articles
    new = new.sort_values(["lang", "date", "views"], ascending=[True, True, False])
    new["rank"] = new.groupby(["lang", "date"]).cumcount() + 1
    touched = []
    for month, part in new.groupby(new["date"].dt.strftime("%Y-%m")):
        f = path("daily", f"{month}.parquet")
        if os.path.exists(f):
            part = pd.concat([pd.read_parquet(f), part]).drop_duplicates(["date", "lang", "title"], keep="last")
        part = part.sort_values(["lang", "date", "rank"])
        part = part.astype({"rank": "int16", "views": "int32"})
        part.to_parquet(f, index=False, row_group_size=50_000, compression="zstd")
        touched.append(month)
    # forget months older than the backfill window
    for f in glob.glob(os.path.join(DATA, "daily", "*.parquet")):
        if os.path.basename(f)[:7] < f"{first:%Y-%m}":
            os.remove(f)
    log(f"daily: +{len(new)} rows in {', '.join(touched)}")
    return touched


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
