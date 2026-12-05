"""Pages driven by automated traffic.

The daily top lists from the pageviews API do not say how many views came from phones,
so a crawler hammering one page can push it into the top 10. The hourly files do split
desktop from mobile, and a busy page that nobody reads on a phone is almost certainly a bot
(people read Wikipedia on phones 40-80% of the time). Every page caught that way in at
least two different hours is remembered here and removed from all tables, past ones included.
"""
import glob
import os

import pandas as pd

from .common import DATA, LANGS, log, read_json, save, write_json

MIN_HOURS = 2


EXCLUDE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "exclude.txt")


def excluded():
    """Pages removed by hand (pipeline/exclude.txt), each with its reason written above it."""
    out = set()
    with open(EXCLUDE, encoding="utf-8") as f:
        for line in f:
            if line.strip() and not line.startswith("#"):
                lang, title = line.rstrip("\n").split("\t", 1)
                for code in (LANGS if lang.strip() == "*" else [lang.strip()]):
                    out.add((code, title.strip()))
    return out


def update(found):
    """found: list of (lang, title) caught in this run's hours. Returns the set of bot pages."""
    counts = read_json("bots.json", {})
    for lang, title in found:
        counts.setdefault(lang, {})
        counts[lang][title] = counts[lang].get(title, 0) + 1
    if found:
        write_json("bots.json", counts)
    return {(l, t) for l, d in counts.items() for t, n in d.items() if n >= MIN_HOURS} | excluded()


def clean_daily(bots):
    """Remove bot pages from the stored daily files (and rank the rest again)."""
    if not bots:
        return 0
    removed = 0
    for f in sorted(glob.glob(os.path.join(DATA, "daily", "*.parquet"))):
        df = pd.read_parquet(f)
        bad = [(l, t) in bots for l, t in zip(df["lang"], df["title"])]
        if not any(bad):
            continue
        removed += sum(bad)
        df = df[[not b for b in bad]].copy()
        df["date"] = pd.to_datetime(df["date"])
        df = df.sort_values(["lang", "date", "views"], ascending=[True, True, False])
        df["rank"] = (df.groupby(["lang", "date"]).cumcount() + 1).astype("int16")
        save(df, os.path.relpath(f, DATA))
    if removed:
        log(f"bots: removed {removed} daily rows of {len(bots)} automated pages")
    return removed
