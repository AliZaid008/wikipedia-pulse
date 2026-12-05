"""One pipeline run: python -m pipeline.run

Each step is independent: if one fails (a Wikimedia server is down, say), the others still
run and the site keeps the last good data for that part.
"""
import datetime as dt
import glob
import os
import time
import traceback

import pandas as pd

from . import adult, bots, daily, forecast, hourly, namespaces, spikes, titles
from .common import DATA, LANGS, log, read_json, save, save_log, write_json


def step(name, fn, *args):
    t0 = time.time()
    try:
        out = fn(*args)
        log(f"[{name}] ok in {time.time() - t0:.0f}s")
        return out
    except Exception:
        log(f"[{name}] FAILED\n{traceback.format_exc()}")
        return None


def write_pulse(h, r):
    """A few kilobytes for the first screen, so it draws before the database has loaded:
    views per hour for each language and the strongest risers right now."""
    tot = h.groupby(["lang", "hour"])["views"].sum().unstack(0).sort_index()
    out = {"hours": [str(t) for t in tot.index], "lines": {}, "risers": {}}
    for lang in LANGS:
        if lang in tot:
            out["lines"][lang] = [None if pd.isna(v) else int(v) for v in tot[lang]]
            top = r[r["lang"] == lang].nlargest(3, "score")
            out["risers"][lang] = [{"title": t, "en": e if isinstance(e, str) else None, "ratio": float(x), "views": int(v)}
                                   for t, e, x, v in zip(top["title"], top["en_title"], top["ratio"], top["views"])]
    write_json("pulse.json", out)


def main():
    os.makedirs(DATA, exist_ok=True)
    meta = read_json("meta.json", {})
    ns = step("namespaces", namespaces.load)
    if ns is None:
        save_log()
        raise SystemExit(1)
    ns = namespaces.prepare(ns)

    known_bots = bots.update([])
    step("daily", daily.update, ns)
    h = step("hourly", hourly.update, ns, known_bots)
    known_bots = bots.update(hourly.flagged())
    step("bots", bots.clean_daily, known_bots)
    if h is not None and len(h) and known_bots:
        h = h[[(l, t) not in known_bots for l, t in zip(h["lang"], h["title"])]]
    d = daily.load(days=90)
    if h is None:
        h = pd.read_parquet(os.path.join(DATA, "hourly.parquet")) if os.path.exists(os.path.join(DATA, "hourly.parquet")) else pd.DataFrame()

    # English titles for what the site shows: recent top pages and this hour's pages
    if len(d):
        recent = d[(d["date"] > d["date"].max() - pd.Timedelta(days=14)) & (d["rank"] <= 300)][["lang", "title"]]
        hour_titles = h[["lang", "title"]] if len(h) else recent.iloc[:0]
        names = step("titles", titles.update, pd.concat([recent, hour_titles]))
    else:
        names = None
    if names is None:
        names = pd.read_parquet(titles.FILE) if os.path.exists(titles.FILE) else pd.DataFrame(columns=["lang", "title", "en_title"])

    # adult pages (porn performers, creators, sites) are dropped like bot pages
    if len(d):
        # every page in the stored year, not only recent ones; answers are cached, so after
        # the first run only new titles are looked up
        whole = daily.load()[["lang", "title"]].drop_duplicates()
        found = step("adult", adult.update, pd.concat([whole, hour_titles]), names)
        if found and not found <= known_bots:
            known_bots = known_bots | found
            step("bots", bots.clean_daily, known_bots)
            if len(h):
                h = h[[(l, t) not in known_bots for l, t in zip(h["lang"], h["title"])]]
                save(h, "hourly.parquet")
            d = daily.load(days=90)
            # the forecast tables only refresh once a day, so drop removed pages from them now
            for name in ("forecast.parquet", "series.parquet"):
                f = os.path.join(DATA, name)
                if os.path.exists(f):
                    t = pd.read_parquet(f)
                    keep = [(l, x) not in known_bots for l, x in zip(t["lang"], t["title"])]
                    if not all(keep):
                        save(t[keep], name)

    if len(d):
        s = step("spikes", spikes.daily, daily.load(days=spikes.DAYS + 10))
        if s is not None:
            s = titles.english(s, names)
            save(s, "spikes.parquet")
            st = spikes.stories(s)
            save(st, "stories.parquet")
            log(f"spikes: {len(s)} spikes, {len(st)} stories in 2+ languages")
    if len(h):
        r = step("rising", spikes.rising, h)
        if r is not None and len(r):
            r = titles.english(r, names)
            save(r, "rising.parquet")
            step("pulse", write_pulse, h, r)

    # the forecast only changes when a new day arrives
    newest_day = str(d["date"].max().date()) if len(d) else None
    if newest_day and meta.get("forecast_day") != newest_day:
        picks = forecast.choose(d)
        series = step("series", forecast.update_series, picks)
        if series is not None and len(series):
            got = step("forecast", forecast.run, series)
            if got is not None and got[1]:
                meta["model"] = got[1]
                meta["forecast_day"] = newest_day

    files = sorted(os.path.relpath(f, DATA).replace(os.sep, "/") for f in glob.glob(os.path.join(DATA, "**", "*.parquet"), recursive=True))
    meta.update({
        "updated": dt.datetime.now(dt.timezone.utc).replace(tzinfo=None).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "langs": {k: {"en": v[0], "native": v[1]} for k, v in LANGS.items()},
        "latest_day": newest_day,
        "first_day": str(daily.load()["date"].min().date()) if len(d) else None,
        "latest_hour": str(pd.Timestamp(h["hour"].max())) if len(h) else None,
        "files": files,
        "sizes_mb": round(sum(os.path.getsize(os.path.join(DATA, f)) for f in files) / 1e6, 1),
    })
    write_json("meta.json", meta)
    save_log()


if __name__ == "__main__":
    main()
