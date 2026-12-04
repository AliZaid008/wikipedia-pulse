"""Finding sudden jumps in attention.

The daily data only lists each language's top 1000 pages, so a page that is missing on
a day had fewer views than that day's number 1000. We fill those gaps with the number 1000's
views. That over-estimates the page's normal level, so every ratio we report is a
lower bound: "at least 6x its usual views" is a safe claim, never an exaggeration.

A spike: today's views divided by the median of the previous 7 days is at least
SPIKE_RATIO, and the page is in that day's top SPIKE_MAX_RANK.
"""
import numpy as np
import pandas as pd

SPIKE_RATIO = 3.0
SPIKE_MAX_RANK = 500
DAYS = 60                 # spikes are worked out for the last 60 days
PER_DAY = 30              # strongest spikes kept per language per day


def _filled(df):
    """Rows: title, columns: date, value: views, gaps filled with that day's floor."""
    wide = df.pivot_table(index="title", columns="date", values="views", aggfunc="sum")
    floor = df.groupby("date")["views"].min()
    return wide.fillna(floor), wide.notna()


def daily(daily_df):
    out = []
    last = daily_df["date"].max()
    for lang, d in daily_df[daily_df["date"] > last - pd.Timedelta(days=DAYS + 8)].groupby("lang"):
        wide, present = _filled(d)
        dates = list(wide.columns)
        ranks = d.set_index(["title", "date"])["rank"]
        for i, day in enumerate(dates):
            if i < 7 or day <= last - pd.Timedelta(days=DAYS):
                continue
            base = wide[dates[i - 7:i]].median(axis=1)
            today = wide[day].where(present[day])
            ratio = (today / base).dropna()
            ratio = ratio[ratio >= SPIKE_RATIO]
            if ratio.empty:
                continue
            rows = pd.DataFrame({"title": ratio.index, "ratio": ratio.values,
                                 "views": today[ratio.index].values, "baseline": base[ratio.index].values})
            rows["rank"] = [ranks.get((t, day), 9999) for t in rows["title"]]
            rows = rows[rows["rank"] <= SPIKE_MAX_RANK]
            # new for the week: not in the top list on any of the previous 7 days
            rows["new"] = ~present.loc[rows["title"], dates[i - 7:i]].any(axis=1).values
            rows["score"] = np.log2(rows["ratio"]) * np.log10(rows["views"])
            rows = rows.nlargest(PER_DAY, "score")
            rows.insert(0, "lang", lang)
            rows.insert(0, "date", day)
            out.append(rows)
    if not out:
        return pd.DataFrame(columns=["date", "lang", "title", "ratio", "views", "baseline", "rank", "new", "score"])
    s = pd.concat(out, ignore_index=True)
    s["ratio"] = s["ratio"].round(2)
    s["baseline"] = s["baseline"].round().astype("int32")
    s["score"] = s["score"].round(3)
    return s.astype({"views": "int32", "rank": "int16"})


def stories(spikes_en):
    """The same English article spiking in two or more languages on the same day."""
    s = spikes_en.dropna(subset=["en_title"])
    g = s.groupby(["date", "en_title"]).agg(
        langs=("lang", lambda x: ",".join(sorted(set(x)))), n_langs=("lang", "nunique"),
        views=("views", "sum"), score=("score", "sum")).reset_index()
    g = g[g["n_langs"] >= 2].sort_values(["date", "score"], ascending=[True, False])
    return g.astype({"n_langs": "int8", "views": "int32"})


def rising(hourly_df, hours=24, keep=40):
    """Pages climbing fastest in the newest hour compared with the previous `hours` hours."""
    if not len(hourly_df):
        return pd.DataFrame()
    out = []
    for lang, d in hourly_df.groupby("lang"):
        wide, present = _filled(d.rename(columns={"hour": "date"}))
        cols = list(wide.columns)
        if len(cols) < 6:
            continue
        now, before = cols[-1], cols[-1 - min(hours, len(cols) - 1):-1]
        base = wide[before].mean(axis=1)
        cur = wide[now].where(present[now]).dropna()
        r = pd.DataFrame({"title": cur.index, "views": cur.values, "baseline": base[cur.index].values})
        r["ratio"] = r["views"] / r["baseline"]
        r["score"] = np.log2(r["ratio"].clip(lower=1e-3)) * np.log10(r["views"])
        r = r.nlargest(keep, "score")
        spark = wide.loc[r["title"], cols[-25:]].where(present.loc[r["title"], cols[-25:]])
        r["spark"] = [",".join("" if np.isnan(v) else str(int(v)) for v in row) for row in spark.values]
        r.insert(0, "lang", lang)
        r.insert(0, "hour", now)
        out.append(r)
    if not out:
        return pd.DataFrame()
    r = pd.concat(out, ignore_index=True)
    r["ratio"] = r["ratio"].round(2)
    r["baseline"] = r["baseline"].round().astype("int32")
    r["score"] = r["score"].round(3)
    return r.astype({"views": "int32"})
