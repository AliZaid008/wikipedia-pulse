"""Adult pages: porn performers, adult creators and porn sites.

They are real traffic, but they are not what this site is about. Two sources:
  - adult.txt, a hand-kept list (with the reason for each group of pages), and
  - the English Wikipedia categories of every page that reaches the top lists. A page whose
    English article sits in a category such as "American pornographic film actresses",
    "OnlyFans creators" or "Pornographic websites" is removed in every language.
Each English title is checked once; the answers are cached in data/adult.json.
"""
import os
import re

from .common import LANGS, get, log, read_json, write_json

LIST = os.path.join(os.path.dirname(os.path.abspath(__file__)), "adult.txt")
BATCH = 50
CATEGORY = re.compile(
    r"pornographic (film )?(actors|actresses|performers)|av (idols|actresses)|webcam models|camgirls|"
    r"pornograph\w* (web)?sites|pornography websites|pornographic film studios|pornography companies|"
    r"pornography genres|pornography terminology|sex positions|sexual acts|avn award winners|xbiz award winners",
    re.I)
# categories that mention pornography without the page being porn: crimes and court cases,
# activists and critics, and films, books or shows about the industry
NOT_ADULT = re.compile(
    r"child pornography|convict|offen[cs]e|crime|criminal|abuse|trial|scandal|anti-pornograph|"
    r"activist|critic|feminis|law|films? about|novels?|books?|fiction|songs?|television|documentar",
    re.I)
VERSION = 3          # raise when the rules change, so flagged titles are checked again

def _lines():
    with open(LIST, encoding="utf-8") as f:
        for line in f:
            if line.strip() and not line.startswith("#"):
                yield line.rstrip("\n").split("\t", 1)


def kept():
    """English articles that stay even when a category matches (lines starting with +)."""
    return {t.strip() for lang, t in _lines() if lang.strip() == "+"}


def listed():
    out = set()
    for lang, title in _lines():
        if lang.strip() != "+":
            for code in (LANGS if lang.strip() == "*" else [lang.strip()]):
                out.add((code, title.strip()))
    return out


def _categories(titles):
    """English title -> list of its (visible) category names."""
    cats = {t: [] for t in titles}
    params = {"action": "query", "prop": "categories", "clshow": "!hidden", "cllimit": "max",
              "redirects": "1", "titles": "|".join(t.replace("_", " ") for t in titles),
              "format": "json", "formatversion": "2"}
    while True:
        r = get("https://en.wikipedia.org/w/api.php", params=params)
        data = r.json() if r is not None else {}
        q = data.get("query", {})
        back = {}
        for step in q.get("normalized", []) + q.get("redirects", []):
            back[step["to"]] = back.get(step["from"], step["from"])
        for page in q.get("pages", []):
            key = back.get(page["title"], page["title"]).replace(" ", "_")
            cats.setdefault(key, []).extend(c["title"] for c in page.get("categories", []))
        if "continue" not in data:
            return cats
        params.update(data["continue"])


def known():
    """Every adult (lang, title) found so far, without new lookups."""
    flagged = {t for t, bad in read_json("adult.json", {}).items() if bad is True} - kept()
    return listed(), flagged


def update(pages, names):
    """pages: DataFrame of lang, title to check; names: lang, title, en_title.
    Returns the set of adult (lang, title) pairs among everything we know."""
    cache = read_json("adult.json", {})
    changed = cache.get("_version") != VERSION
    if changed:
        # the rules only ever get narrower, so pages cleared before stay cleared
        cache = {t: v for t, v in cache.items() if v is False}
        cache["_version"] = VERSION
    m = pages.drop_duplicates().merge(names, on=["lang", "title"], how="left")
    m.loc[m["lang"] == "en", "en_title"] = m.loc[m["lang"] == "en", "title"]
    todo = sorted({t for t in m["en_title"].dropna() if t not in cache})
    for i in range(0, len(todo), BATCH):
        chunk = todo[i:i + BATCH]
        try:
            found = _categories(chunk)
        except Exception as exc:               # retried next run
            log(f"adult: {exc}")
            continue
        for t in chunk:
            cache[t] = any(CATEGORY.search(c) and not NOT_ADULT.search(c) for c in found.get(t, []))
    if todo or changed:
        write_json("adult.json", cache)
        log(f"adult: checked {len(todo)} English titles, {sum(cache.get(t, False) for t in todo)} adult")
    bad_en = {t for t, bad in cache.items() if bad is True} - kept()
    hand = listed()
    allnames = names[["lang", "title", "en_title"]]
    by_en = {(l, t) for l, t, e in zip(allnames["lang"], allnames["title"], allnames["en_title"]) if e in bad_en}
    # a performer's name is usually the same in every Latin-script Wikipedia
    by_en |= {(l, t) for l, t in zip(pages["lang"], pages["title"]) if t in bad_en}
    return hand | by_en | {("en", t) for t in bad_en}
