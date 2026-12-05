"""Run the whole pipeline against a fake Wikimedia (no internet needed).

    PULSE_DATA=/tmp/pulse_test python -m tests.fake_run

The fake data has weekly rhythms, steady pages, sudden spikes and junk titles
(Main Page, Special:Search...), so every step has something real to do.
"""
import datetime as dt
import gzip
import re
import zlib
from urllib.parse import unquote

import numpy as np

from pipeline import adult, common, daily, forecast, hourly, namespaces, run, titles

LANGS = list(common.LANGS)
PAGES = 1400


def level(lang, page, day):
    """Typical daily views of a page, with a weekly wave and a few spikes."""
    seed = zlib.crc32(f"{lang}{page}".encode())
    base = 2_000_000 / (page + 3) ** 1.05 * (1 + LANGS.index(lang)) ** -0.6
    week = 1 + 0.15 * np.sin(2 * np.pi * (day.toordinal() % 7) / 7 + seed % 7)
    spike = 1.0
    if page % 97 == 5 and (day.toordinal() + seed) % 41 == 0:
        spike = 12.0                         # sudden news
    if page in (300, 301) and day.toordinal() % 29 == 0:
        spike = 25.0                         # same story in every language
    return base * week * spike


class Resp:
    def __init__(self, data=None, raw=None):
        self._data, self.raw = data, raw

    def json(self):
        return self._data

    def iter_content(self, n):
        yield self.raw


def fake_get(url, params=None, stream=False, tries=4):
    if "api.php" in url:
        lang = url.split("//")[1].split(".")[0]
        if params.get("meta") == "siteinfo":
            return Resp({"query": {"general": {"mainpage": "Main Page"},
                                   "namespaces": {"-1": {"id": -1, "name": "Special", "canonical": "Special"},
                                                  "0": {"id": 0, "name": ""},
                                                  "6": {"id": 6, "name": "File", "canonical": "File"}},
                                   "namespacealiases": [{"id": 6, "alias": "Image"}]}})
        ts = params["titles"].split("|")
        if params.get("prop") == "categories":
            return Resp({"query": {"pages": [{"title": t, "categories": [{"title": "Category:American pornographic film actresses"}] if t.endswith(" 12") else []}
                                             for t in ts]}})
        return Resp({"query": {"pages": [{"title": t, "langlinks": [{"lang": "en", "title": "Page " + t.split()[-1]}]}
                                         for t in ts if not t.endswith("7")]}})
    m = re.search(r"/top/(\w+)\.wikipedia/all-access/(\d+)/(\d+)/(\d+)", url)
    if m:
        lang, day = m.group(1), dt.date(*map(int, m.groups()[1:]))
        if day >= common.today_utc():
            return None
        arts = [{"article": f"Topic_{p}", "views": int(level(lang, p, day))} for p in range(PAGES)]
        arts += [{"article": "Main_Page", "views": 9_000_000}, {"article": "Special:Search", "views": 800_000},
                 {"article": "Bot_target", "views": 700_000}]          # a crawler, only visible as such hourly
        arts.sort(key=lambda a: -a["views"])
        for i, a in enumerate(arts[:1000]):
            a["rank"] = i + 1
        return Resp({"items": [{"articles": arts[:1000]}]})
    m = re.search(r"pageviews-(\d{8})-(\d{2})0000\.gz", url)
    if m:
        hour = dt.datetime.strptime(m.group(1) + m.group(2), "%Y%m%d%H")
        if hour > dt.datetime.now(dt.timezone.utc).replace(tzinfo=None) - dt.timedelta(hours=2):
            return None
        lines = []
        for lang in LANGS:
            for p in range(900):
                v = level(lang, p, hour.date()) / 24 * (3 if p == 40 and hour.hour == (hour.day % 24) else 1)
                lines.append(f"{lang} Topic_{p} {int(v * 0.4)} 0")
                lines.append(f"{lang}.m Topic_{p} {int(v * 0.6)} 0")
            lines.append(f"{lang} Main_Page 50000 0")
            lines.append(f"{lang}.d some_word 999999 0")            # wiktionary: must be ignored
            lines.append(f"{lang} Bot_target 30000 0")              # desktop only: automated traffic
        lines.append('en Weird"Quote 5 0')
        lines.append("en Caf%C3%A9 30000 0")
        return Resp(raw=gzip.compress("\n".join(lines).encode()))
    m = re.search(r"/per-article/(\w+)\.wikipedia/all-access/user/([^/]+)/daily/(\d{8})00/(\d{8})00", url)
    if m:
        lang, title = m.group(1), unquote(m.group(2))
        p = int(title.split("_")[-1])
        start, end = (dt.datetime.strptime(x, "%Y%m%d").date() for x in m.groups()[2:])
        days = [start + dt.timedelta(days=i) for i in range((end - start).days + 1)]
        rng = np.random.default_rng(p)
        return Resp({"items": [{"timestamp": f"{d:%Y%m%d}00", "views": int(level(lang, p, d) * rng.lognormal(0, 0.08))}
                               for d in days]})
    raise AssertionError("unexpected url " + url)


for mod in (adult, common, daily, forecast, hourly, namespaces, titles):
    mod.get = fake_get

if __name__ == "__main__":
    run.main()
