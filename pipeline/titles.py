"""English names for non-English articles, using Wikipedia's interlanguage links.

"معركة_القادسية" on Arabic Wikipedia links to "Battle_of_al-Qadisiyyah" on English
Wikipedia. Knowing that lets the site translate titles and notice when several languages
read about the same thing on the same day. Results are cached in data/titles.parquet,
so each title is looked up once.
"""
import os

import pandas as pd

from .common import DATA, get, log, path

FILE = os.path.join(DATA, "titles.parquet")
BATCH = 50          # titles per API call (the API limit)


def _lookup(lang, titles):
    out = {}
    r = get(f"https://{lang}.wikipedia.org/w/api.php", params={
        "action": "query", "prop": "langlinks", "lllang": "en", "lllimit": "max", "redirects": "1",
        "titles": "|".join(t.replace("_", " ") for t in titles), "format": "json", "formatversion": "2"})
    q = r.json().get("query", {}) if r is not None else {}
    # the API may rename titles (normalised spelling, redirects): follow the chain back
    back = {}
    for step in q.get("normalized", []) + q.get("redirects", []):
        back[step["to"]] = back.get(step["from"], step["from"])
    for page in q.get("pages", []):
        links = page.get("langlinks") or []
        if not links:
            continue
        en = links[0]["title"].replace(" ", "_")
        original = back.get(page["title"], page["title"])
        out[original.replace(" ", "_")] = en
    return out


def update(wanted):
    """wanted: DataFrame with lang, title. Looks up the ones we have not seen."""
    old = pd.read_parquet(FILE) if os.path.exists(FILE) else pd.DataFrame(columns=["lang", "title", "en_title"])
    seen = set(zip(old["lang"], old["title"]))
    todo = wanted[(wanted["lang"] != "en")].drop_duplicates()
    todo = todo[[(l, t) not in seen for l, t in zip(todo["lang"], todo["title"])]]
    rows = []
    for lang, group in todo.groupby("lang"):
        titles = list(group["title"])
        for i in range(0, len(titles), BATCH):
            chunk = titles[i:i + BATCH]
            try:
                found = _lookup(lang, chunk)
            except Exception as exc:          # a failed batch is retried next run
                log(f"titles {lang}: {exc}")
                continue
            rows += [(lang, t, found.get(t)) for t in chunk]
    if rows:
        new = pd.DataFrame(rows, columns=["lang", "title", "en_title"])
        old = pd.concat([old, new], ignore_index=True).drop_duplicates(["lang", "title"], keep="last")
        old.to_parquet(path("titles.parquet"), index=False, compression="zstd")
        log(f"titles: looked up {len(rows)}, {new['en_title'].notna().sum()} have an English page")
    return old


def english(df, titles):
    """Add an en_title column (English articles map to themselves)."""
    m = df.merge(titles, on=["lang", "title"], how="left")
    m.loc[m["lang"] == "en", "en_title"] = m.loc[m["lang"] == "en", "title"]
    return m
