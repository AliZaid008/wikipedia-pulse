"""Forecasting the next 7 days of views for each language's most-read pages.

Data: the full daily history of each chosen page (per-article API, about 14 months).
Model: one gradient-boosting model for all pages and languages. It looks at the last two
weeks (relative to the page's recent level), the day of the week and how many days ahead,
and predicts the change. Two more models give the 10% and 90% range.

Honest test: the model is trained without the last 28 days, then predicts them, and its
error is compared with two simple rules that are hard to beat:
  naive           tomorrow = today
  seasonal naive  next Monday = last Monday
"""
import datetime as dt
import os
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import quote

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor

from .common import DATA, LANGS, REST, get, log, save, today_utc

SERIES = os.path.join(DATA, "series.parquet")
HISTORY_DAYS = 420
STEADY, TRENDING = 30, 10      # pages per language: steady favourites + this week's risers
H = 7                           # days ahead
LAGS = 14
TEST_DAYS = 28


def choose(daily_df):
    last = daily_df["date"].max()
    month = daily_df[daily_df["date"] > last - pd.Timedelta(days=28)]
    week = daily_df[daily_df["date"] > last - pd.Timedelta(days=7)]
    picks = []
    for lang in LANGS:
        m = month[month["lang"] == lang].groupby("title")["views"].agg(["sum", "count"])
        steady = m[m["count"] >= 24].nlargest(STEADY, "sum").index.tolist()
        w = week[week["lang"] == lang].groupby("title")["views"].agg(["sum", "count"])
        w = w[(w["count"] >= 4) & ~w.index.isin(steady)]
        picks += [(lang, t) for t in steady + w.nlargest(TRENDING, "sum").index.tolist()]
    return picks


def _fetch(lang, title, start, end):
    url = (f"{REST}/per-article/{lang}.wikipedia/all-access/user/{quote(title, safe='')}"
           f"/daily/{start:%Y%m%d}00/{end:%Y%m%d}00")
    r = get(url)
    if r is None:
        return []
    return [(lang, title, pd.Timestamp(i["timestamp"][:8]), i["views"]) for i in r.json().get("items", [])]


def update_series(picks):
    end = today_utc() - dt.timedelta(days=1)
    old = pd.read_parquet(SERIES) if os.path.exists(SERIES) else pd.DataFrame(columns=["lang", "title", "date", "views"])
    old["date"] = pd.to_datetime(old["date"])
    last_seen = old.groupby(["lang", "title"])["date"].max().to_dict()
    jobs = []
    for lang, title in picks:
        seen = last_seen.get((lang, title))
        if seen is None:
            jobs.append((lang, title, end - dt.timedelta(days=HISTORY_DAYS), end))
        elif seen.date() < end:
            jobs.append((lang, title, seen.date() - dt.timedelta(days=2), end))
    rows = []
    if jobs:
        log(f"series: fetching {len(jobs)} pages")
        def safe(job):
            try:
                return _fetch(*job)
            except Exception:            # skipped now, fetched next run
                return None
        failed = 0
        with ThreadPoolExecutor(max_workers=2) as pool:
            for got in pool.map(safe, jobs):
                if got is None:
                    failed += 1
                else:
                    rows += got
        if failed:
            log(f"series: {failed} pages failed, retried next run")
    new = pd.DataFrame(rows, columns=["lang", "title", "date", "views"])
    df = pd.concat([old, new], ignore_index=True).drop_duplicates(["lang", "title", "date"], keep="last")
    keep = set(picks)
    df = df[[(l, t) in keep for l, t in zip(df["lang"], df["title"])]]
    df = df[df["date"] > pd.Timestamp(end - dt.timedelta(days=HISTORY_DAYS))]
    df = df.sort_values(["lang", "title", "date"]).astype({"views": "int32"})
    save(df, "series.parquet")
    return df


# ---------------------------------------------------------------- model
LANG_ID = {l: i for i, l in enumerate(LANGS)}


def _matrix(series):
    """One row per page: log views for every day (missing days = 0 views)."""
    days = pd.date_range(series["date"].min(), series["date"].max())
    wide = series.pivot_table(index=["lang", "title"], columns="date", values="views", aggfunc="sum")
    wide = wide.reindex(columns=days).fillna(0)
    return np.log1p(wide.values), list(wide.index), days


def _features(Y, t, h, langs, days):
    """Features for forecasting day t+h from the window ending at day t, for every page."""
    win = Y[:, t - LAGS + 1:t + 1]
    level = win[:, -7:].mean(axis=1)
    feats = [win - level[:, None], level[:, None],
             (Y[:, max(0, t - 27):t + 1].mean(axis=1) - level)[:, None],
             win[:, -7:].std(axis=1)[:, None],
             np.full((len(Y), 1), h), np.full((len(Y), 1), days[t + h].dayofweek if t + h < len(days)
                                                else (days[-1] + pd.Timedelta(days=t + h - len(days) + 1)).dayofweek),
             langs[:, None]]
    return np.hstack(feats), level


def _samples(Y, origins, langs, days):
    X, y, base = [], [], []
    for t in origins:
        for h in range(1, H + 1):
            if t + h >= Y.shape[1]:
                continue
            f, level = _features(Y, t, h, langs, days)
            X.append(f)
            y.append(Y[:, t + h] - level)
            base.append(np.stack([np.full(len(Y), t), np.full(len(Y), h)], 1))
    return np.vstack(X), np.concatenate(y), np.vstack(base)


def _model(loss="squared_error", q=None):
    kw = dict(max_iter=300, learning_rate=0.05, max_leaf_nodes=31, min_samples_leaf=40, random_state=7)
    if q is not None:
        return HistGradientBoostingRegressor(loss="quantile", quantile=q, **kw)
    return HistGradientBoostingRegressor(**kw)


def smape(actual, pred):
    a, p = np.expm1(actual), np.expm1(pred)
    return float(np.mean(2 * np.abs(p - a) / np.maximum(np.abs(a) + np.abs(p), 1)) * 100)


def run(series):
    Y, index, days = _matrix(series)
    T = Y.shape[1] - 1                                       # last known day
    if T < LAGS + TEST_DAYS + 30:
        log("forecast: not enough history yet")
        return pd.DataFrame(), {}
    langs = np.array([LANG_ID[l] for l, _ in index])
    first = LAGS - 1

    # 1) honest test: train only on targets before the test month, predict the test month
    cut = T - TEST_DAYS
    Xtr, ytr, info_tr = _samples(Y, range(first, cut - 1), langs, days)
    ok = info_tr[:, 0] + info_tr[:, 1] <= cut              # no target inside the test month
    m = _model().fit(Xtr[ok], ytr[ok])
    Xte, yte, info = _samples(Y, range(cut, T), langs, days)
    level = np.concatenate([_features(Y, t, h, langs, days)[1] for t in range(cut, T)
                            for h in range(1, H + 1) if t + h <= T])
    pred = m.predict(Xte) + level
    actual = yte + level
    t_idx, h_idx = info[:, 0].astype(int), info[:, 1].astype(int)
    rows = np.arange(len(Xte)) % len(Y)
    naive = Y[rows, t_idx]
    seasonal = Y[rows, t_idx + h_idx - 7]
    metrics = {"model": smape(actual, pred), "naive": smape(actual, naive),
               "seasonal_naive": smape(actual, seasonal),
               "by_horizon": {int(h): {"model": round(smape(actual[h_idx == h], pred[h_idx == h]), 2),
                                       "naive": round(smape(actual[h_idx == h], naive[h_idx == h]), 2),
                                       "seasonal_naive": round(smape(actual[h_idx == h], seasonal[h_idx == h]), 2)}
                              for h in range(1, H + 1)},
               "pages": len(Y), "test_days": TEST_DAYS, "trained_until": str(days[cut].date())}
    log(f"forecast test (sMAPE %): model {metrics['model']:.1f}, naive {metrics['naive']:.1f}, "
        f"seasonal naive {metrics['seasonal_naive']:.1f}")

    # the 1-day-ahead predictions of the test month, to draw next to what really happened
    one = h_idx == 1
    back = pd.DataFrame({"i": rows[one], "date": [days[t + 1] for t in t_idx[one]],
                         "value": np.expm1(pred[one]).round()})

    # 2) final models on everything, then the real forecast
    Xall, yall, _ = _samples(Y, range(first, T), langs, days)
    mid, lo, hi = _model().fit(Xall, yall), _model(q=0.1).fit(Xall, yall), _model(q=0.9).fit(Xall, yall)
    fut = []
    for h in range(1, H + 1):
        f, level = _features(Y, T, h, langs, days)
        p, a, b = (mid.predict(f) + level, lo.predict(f) + level, hi.predict(f) + level)
        lo_, hi_ = np.minimum(a, p), np.maximum(b, p)
        fut.append(pd.DataFrame({"i": range(len(Y)), "date": days[T] + pd.Timedelta(days=h),
                                 "value": np.expm1(p).round(), "lo": np.expm1(lo_).round(),
                                 "hi": np.expm1(hi_).round()}))
    back["kind"], back["lo"], back["hi"] = "backtest", np.nan, np.nan
    out = pd.concat([back, *[f.assign(kind="forecast") for f in fut]], ignore_index=True)
    out["lang"] = [index[i][0] for i in out["i"]]
    out["title"] = [index[i][1] for i in out["i"]]
    out = out.drop(columns="i")[["lang", "title", "date", "kind", "value", "lo", "hi"]]
    out[["value", "lo", "hi"]] = out[["value", "lo", "hi"]].clip(lower=0)
    save(out, "forecast.parquet")
    return out, {k: (round(v, 2) if isinstance(v, float) else v) for k, v in metrics.items()}
