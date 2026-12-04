"""Hourly pageviews for every page, from the raw Wikimedia dump files.

Each hour Wikimedia publishes one gzip file with a line per page:
    en.m Barack_Obama 1520 0
(wiki code, title, views, unused). Desktop "en" and mobile "en.m" are added together.
We keep the top pages per language for the last HOURLY_KEEP hours in data/hourly.parquet.
"""
import datetime as dt
import os
import tempfile
from urllib.parse import unquote

import duckdb
import pandas as pd

from .common import DATA, DUMPS, HOURLY_KEEP, HOURLY_MAX_PER_RUN, HOURLY_TOP, LANGS, get, log, save
from .namespaces import is_article

FILE = os.path.join(DATA, "hourly.parquet")
MIN_MOBILE_SHARE = 0.04
_flagged = []          # (lang, title) caught as automated traffic during this run


def _url(hour):
    return f"{DUMPS}/{hour:%Y}/{hour:%Y-%m}/pageviews-{hour:%Y%m%d-%H}0000.gz"


def _download(hour, dest):
    r = get(_url(hour), stream=True)
    if r is None:
        return False
    with open(dest, "wb") as f:
        for chunk in r.iter_content(1 << 20):
            f.write(chunk)
    return True


def _parse(file, hour, ns):
    wikis = [code for lang in LANGS for code in (lang, lang + ".m")]
    con = duckdb.connect()
    df = con.execute(f"""
        WITH raw AS (
            SELECT split_part(wiki, '.', 1) AS lang, title, views, wiki LIKE '%.m' AS mobile
            FROM read_csv(?, delim=' ', header=false, quote='', escape='', ignore_errors=true,
                          null_padding=true, compression='gzip',
                          columns={{'wiki':'VARCHAR','title':'VARCHAR','views':'BIGINT','size':'BIGINT'}})
            WHERE wiki IN ({', '.join("'" + w + "'" for w in wikis)}) AND views IS NOT NULL
        ), summed AS (
            SELECT lang, title, sum(views) AS views, sum(views) FILTER (WHERE mobile) AS mobile_views
            FROM raw GROUP BY lang, title
        )
        SELECT * FROM summed
        QUALIFY row_number() OVER (PARTITION BY lang ORDER BY views DESC) <= {HOURLY_TOP * 2}
    """, [file]).df()
    con.close()
    # some titles arrive percent-encoded (%C3%A9...); the API uses plain text
    df["title"] = [unquote(t) if "%" in t else t for t in df["title"]]
    df = df.groupby(["lang", "title"], as_index=False)[["views", "mobile_views"]].sum()
    df = df[[is_article(l, t, ns) for l, t in zip(df["lang"], df["title"])]]
    # People read Wikipedia on phones 40-80% of the time; crawlers almost never use the mobile
    # site. A busy page with under 4% mobile views is automated traffic.
    share = df["mobile_views"].fillna(0) / df["views"]
    bot = (df["views"] >= 200) & (share < MIN_MOBILE_SHARE)
    _flagged.extend(zip(df.loc[bot, "lang"], df.loc[bot, "title"]))
    df = df[~bot].drop(columns="mobile_views")
    df = df.sort_values(["lang", "views"], ascending=[True, False]).groupby("lang").head(HOURLY_TOP)
    df.insert(0, "hour", pd.Timestamp(hour))
    return df


def flagged():
    return list(_flagged)


def update(ns, bots=frozenset()):
    old = pd.read_parquet(FILE) if os.path.exists(FILE) else pd.DataFrame(columns=["hour", "lang", "title", "views"])
    if len(old):        # filters improve over time: apply today's rules to older hours too
        keep = [is_article(l, t, ns) and (l, t) not in bots for l, t in zip(old["lang"], old["title"])]
        old = old[keep]
    have = set(pd.to_datetime(old["hour"]).dt.to_pydatetime()) if len(old) else set()
    now = dt.datetime.now(dt.timezone.utc).replace(tzinfo=None).replace(minute=0, second=0, microsecond=0)
    # newest first, so a short run still gets the latest hours
    wanted = [now - dt.timedelta(hours=h) for h in range(1, HOURLY_KEEP + 1)]
    todo = [h for h in wanted if h not in have]
    parts, done = [], 0
    with tempfile.TemporaryDirectory() as tmp:
        for hour in todo:
            if done >= HOURLY_MAX_PER_RUN:
                break
            f = os.path.join(tmp, "h.gz")
            if not _download(hour, f):
                continue                      # not published yet (usually the last hour or two)
            parts.append(_parse(f, hour, ns))
            done += 1
            log(f"hourly: {hour:%Y-%m-%d %H}:00 ({os.path.getsize(f) / 1e6:.0f} MB raw)")
            os.remove(f)
    if not parts and len(old):
        log("hourly: nothing new")
    df = pd.concat([old] + parts, ignore_index=True) if parts else old
    if not len(df):
        return df
    df["hour"] = pd.to_datetime(df["hour"])
    df = df[df["hour"] >= pd.Timestamp(wanted[-1])].drop_duplicates(["hour", "lang", "title"], keep="last")
    df = df[[(l, t) not in bots for l, t in zip(df["lang"], df["title"])]]
    df = df.sort_values(["lang", "hour", "views"], ascending=[True, True, False]).astype({"views": "int32"})
    save(df, "hourly.parquet")
    return df
